const fcaLogin = require("@dongdev/fca-unofficial");
const {
  getThreadInfoSafe,
  getThreadListSafe,
  isCoolingDown,
  installThreadOperationGuard
} = require("./thread-info-guard");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const os = require("os");
const stats = require("./stats");
const { canExecuteCommand } = require("./command-access");
const { createMessageActivity } = require("./message-activity");
const installSendMessageCompat = require("./send-message-compat");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || ROOT);
fs.mkdirSync(DATA_DIR, { recursive: true });

process.on("uncaughtException", (err) => {
  console.log("خطأ:", err?.message || err);
});

process.on("unhandledRejection", (reason) => {
  console.log("خطأ:", reason?.message || reason);
});

function readJsonSafe(filePath, fallback = {}) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
}

const savedConfig = readJsonSafe(path.join(DATA_DIR, "config.json"), {});

const SESSION_ID = String(process.env.FELIX_SESSION_ID || "1").trim();
if (!/^[123]$/.test(SESSION_ID)) {
  throw new Error("رقم الجلسة غير صالح");
}

const SESSION_SUFFIX = SESSION_ID === "1" ? "" : SESSION_ID;
const SESSION_FILE = path.join(DATA_DIR, `appState${SESSION_SUFFIX}.json`);
const COOKIES_BACKUP_FILE = path.join(DATA_DIR, `cookies${SESSION_SUFFIX}.txt`);
const DATA_FILE = path.join(DATA_DIR, `data${SESSION_SUFFIX}.json`);
const STATUS_FILE = path.join(DATA_DIR, `bot-status${SESSION_SUFFIX}.json`);
const CUSTOM_COMMANDS_FILE = path.join(DATA_DIR, `custom-commands${SESSION_SUFFIX}.json`);

const sessionConfig =
  savedConfig.SESSIONS && typeof savedConfig.SESSIONS === "object"
    ? savedConfig.SESSIONS[SESSION_ID] || {}
    : {};

const environmentDevIds = String(process.env.DEV_IDS || "")
  .split(",")
  .map((value) => value.trim())
  .filter((value) => /^[0-9]{5,25}$/.test(value));

function isValidSnowflakeOrId(value) {
  return /^[0-9]{5,25}$/.test(String(value || "").trim());
}

function getSessionDeveloperSettings(sourceConfig = {}) {
  const session =
    sourceConfig.SESSIONS && typeof sourceConfig.SESSIONS === "object"
      ? sourceConfig.SESSIONS[SESSION_ID] || {}
      : {};

  let rawIds = [];

  if (Array.isArray(session.DEV_IDS)) {
    rawIds = session.DEV_IDS;
  } else if (session.DEV_ID) {
    rawIds = [session.DEV_ID];
  } else if (SESSION_ID === "1") {
    rawIds = [
      ...(Array.isArray(sourceConfig.DEV_IDS) ? sourceConfig.DEV_IDS : []),
      sourceConfig.DEV_ID,
      process.env.DEV_ID,
      ...environmentDevIds
    ];
  }

  const normalizedIds = [];
  const seenIds = new Set();

  for (const item of rawIds) {
    const cleaned = String(item || "").trim();
    if (!isValidSnowflakeOrId(cleaned)) {
      continue;
    }
    if (seenIds.has(cleaned)) {
      continue;
    }
    seenIds.add(cleaned);
    normalizedIds.push(cleaned);
    if (normalizedIds.length >= 50) {
      break;
    }
  }

  const preferredCandidate = String(
    session.DEV_ID ||
      (SESSION_ID === "1" ? sourceConfig.DEV_ID || process.env.DEV_ID || "" : "") ||
      normalizedIds[0] ||
      ""
  ).trim();

  if (isValidSnowflakeOrId(preferredCandidate) && !normalizedIds.includes(preferredCandidate)) {
    normalizedIds.unshift(preferredCandidate);
  }

  const primaryId = isValidSnowflakeOrId(preferredCandidate)
    ? preferredCandidate
    : normalizedIds[0] || "";

  return {
    id: primaryId,
    ids: normalizedIds
  };
}

const DEFAULT_BOT_NAME = "FELIX";
const DEFAULT_BOT_NICK = "FELIX";
const DEFAULT_DEV_NICK = "FELIX DEVELOPER";
const DEFAULT_DEV_NAME = "FELIX DEVELOPER";
const DEFAULT_DEV_PROFILE_URL = "";

const developerSettings = getSessionDeveloperSettings(savedConfig);

const config = {
  BOT_NAME: String(sessionConfig.BOT_NAME || savedConfig.BOT_NAME || DEFAULT_BOT_NAME),
  BOT_NICK: String(sessionConfig.BOT_NICK || savedConfig.BOT_NICK || DEFAULT_BOT_NICK),
  NICK_GUARD_ENABLED:
    (sessionConfig.NICK_GUARD_ENABLED ?? savedConfig.NICK_GUARD_ENABLED) !== false,
  DEV_ID: developerSettings.id,
  DEV_IDS: developerSettings.ids,
  DEV_NICK: String(
    sessionConfig.DEV_NICK ||
      (SESSION_ID === "1" ? savedConfig.DEV_NICK : "") ||
      DEFAULT_DEV_NICK
  ),
  DEV_NICK_GUARD_ENABLED:
    (sessionConfig.DEV_NICK_GUARD_ENABLED ??
      (SESSION_ID === "1" ? savedConfig.DEV_NICK_GUARD_ENABLED : undefined)) !== false,
  DEV_NAME: String(sessionConfig.DEV_NAME || savedConfig.DEV_NAME || DEFAULT_DEV_NAME),
  DEV_PROFILE_URL: String(
    sessionConfig.DEV_PROFILE_URL || savedConfig.DEV_PROFILE_URL || DEFAULT_DEV_PROFILE_URL
  )
};

const appState = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));

function createDefaultBotData() {
  return {
    prefix: "/",
    freePrefix: false,
    protected: {},
    savedMessages: [],
    owners: [],
    admins: [],
    locked: {},
    autoReplyMessages: [],
    autoReplyEnabled: {},
    appstateAutoRenew: false,
    addLockIds: [],
    addLockEnabled: {},
    addLockGroups: {}
  };
}

function loadData() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createDefaultBotData();
    }
    return parsed;
  } catch {
    return createDefaultBotData();
  }
}

function saveData(data) {
  writeJsonSafe(DATA_FILE, data);
}

function saveConfigPatch(patchFn) {
  const latest = readJsonSafe(path.join(DATA_DIR, "config.json"), {});
  patchFn(latest);
  writeJsonSafe(path.join(DATA_DIR, "config.json"), latest);
}

(function ensureAutoRenewDisabledAtBoot() {
  const initialData = loadData();
  if (initialData.appstateAutoRenew !== false) {
    initialData.appstateAutoRenew = false;
    saveData(initialData);
  }
})();

function formatUptime(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const chunks = [];
  if (days > 0) chunks.push(`${days}ي`);
  if (hours > 0) chunks.push(`${hours}س`);
  if (minutes > 0) chunks.push(`${minutes}د`);
  chunks.push(`${seconds}ث`);

  return chunks.join(" ");
}

function formatRamUsage() {
  const usedBytes = process.memoryUsage().rss;
  const usedMb = (usedBytes / (1024 * 1024)).toFixed(1);
  const totalMb = (os.totalmem() / (1024 * 1024)).toFixed(0);
  return `${usedMb} MB / ${totalMb} MB`;
}

async function queryPinterestResourceApi(cleanQuery, limit) {
  const collected = [];
  const sourceUrl = `/search/pins/?q=${encodeURIComponent(cleanQuery)}`;
  const resourcePayload = {
    options: {
      query: cleanQuery,
      scope: "pins",
      page_size: Math.max(limit * 4, 15)
    },
    context: {}
  };
  const encodedData = encodeURIComponent(JSON.stringify(resourcePayload));
  const endpoint = `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(
    sourceUrl
  )}&data=${encodedData}`;

  const response = await fetch(endpoint, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      Referer: `https://www.pinterest.com${sourceUrl}`
    },
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    return collected;
  }

  const json = await response.json();
  const results = json?.resource_response?.data?.results;
  if (!Array.isArray(results)) {
    return collected;
  }

  for (const item of results) {
    const origUrl = item?.images?.orig?.url;
    const largeUrl = item?.images?.["736x"]?.url || item?.images?.["564x"]?.url;
    const chosen = origUrl || largeUrl;

    if (typeof chosen === "string" && /^https?:\/\//i.test(chosen)) {
      collected.push(chosen);
      if (collected.length >= limit) {
        break;
      }
    }
  }

  return collected;
}

async function scrapePinterestSearchPage(cleanQuery, limit) {
  const collected = [];
  const searchUrl = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(cleanQuery)}`;

  const response = await fetch(searchUrl, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"
    },
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    return collected;
  }

  const html = await response.text();
  const pattern =
    /https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/[a-zA-Z0-9_/.-]+\.(?:jpg|jpeg|png|webp)/gi;
  const matches = html.match(pattern) || [];

  for (const rawMatch of matches) {
    const upgraded = rawMatch.replace(/\/(?:736x|564x)\//, "/originals/");
    collected.push(upgraded);
    if (collected.length >= limit) {
      break;
    }
  }

  return collected;
}

async function fetchPinterestImages(query, limit = 5) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) {
    return [];
  }

  const urls = new Set();

  try {
    const apiUrls = await queryPinterestResourceApi(cleanQuery, limit);
    for (const u of apiUrls) {
      urls.add(u);
      if (urls.size >= limit) {
        return [...urls].slice(0, limit);
      }
    }
  } catch {}

  if (urls.size < limit) {
    try {
      const pageUrls = await scrapePinterestSearchPage(cleanQuery, limit);
      for (const u of pageUrls) {
        urls.add(u);
        if (urls.size >= limit) {
          break;
        }
      }
    } catch {}
  }

  return [...urls].slice(0, limit);
}

function loadCommandsFromDisk(commandsDir) {
  const registry = {};
  const files = fs.readdirSync(commandsDir).sort();

  for (const file of files) {
    if (!file.endsWith(".js")) {
      continue;
    }

    const commandName = file.slice(0, -3);
    const handler = require(path.join(commandsDir, file));
    registry[commandName] = handler;

    const aliases = Array.isArray(handler.aliases) ? handler.aliases : [];
    for (const alias of aliases) {
      const aliasName = String(alias || "").trim().toLowerCase();
      if (!aliasName) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(registry, aliasName)) {
        continue;
      }
      Object.defineProperty(registry, aliasName, {
        value: handler,
        enumerable: false,
        configurable: true,
        writable: true
      });
    }
  }

  return registry;
}

function loadEventsFromDisk(eventsDir) {
  const registry = {};
  const files = fs.readdirSync(eventsDir);

  for (const file of files) {
    if (!file.endsWith(".js")) {
      continue;
    }
    const eventName = file.slice(0, -3);
    registry[eventName] = require(path.join(eventsDir, file));
  }

  return registry;
}

const commands = loadCommandsFromDisk(path.join(ROOT, "commands"));
const events = loadEventsFromDisk(path.join(ROOT, "events"));

const automicTimers = {};
const botSentMessages = {};
const startTime = Date.now();
let currentBotId = null;

function writeBotStatus(online) {
  try {
    writeJsonSafe(STATUS_FILE, {
      online,
      botId: currentBotId,
      startedAt: new Date(startTime).toISOString(),
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.log("تعذر تحديث حالة البوت:", err?.message || err);
  }
}

process.on("exit", () => {
  writeBotStatus(false);
});

function trackMsg(threadID, msgID) {
  if (!threadID || !msgID) {
    return;
  }

  if (!Array.isArray(botSentMessages[threadID])) {
    botSentMessages[threadID] = [];
  }

  botSentMessages[threadID].push(msgID);

  if (botSentMessages[threadID].length > 60) {
    botSentMessages[threadID].shift();
  }
}

function sendMessageAsync(api, message, threadID, replyToMessageID) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("انتهت مهلة إرسال الرسالة بعد 30 ثانية"));
      }
    }, 30000);

    function finish(error, info) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve(info);
      }
    }

    try {
      const replyArg = replyToMessageID == null ? undefined : String(replyToMessageID);
      const result = api.sendMessage(message, String(threadID), replyArg);
      Promise.resolve(result).then(
        (info) => finish(null, info),
        (err) => finish(err)
      );
    } catch (err) {
      finish(err);
    }
  });
}

function createFlexibleFcaBridge(api) {
  let namespaced = null;

  try {
    if (typeof fcaLogin.createFcaClient === "function") {
      namespaced = fcaLogin.createFcaClient(api);
    }
  } catch {}

  function invokeMethod(candidates, argsList) {
    for (const candidateFn of candidates) {
      if (typeof candidateFn !== "function") {
        continue;
      }

      return new Promise((resolve, reject) => {
        let settled = false;

        const done = (error, result) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeout);
          if (error) {
            reject(error);
          } else {
            resolve(result);
          }
        };

        const timeout = setTimeout(() => {
          done(new Error("انتهت مهلة العملية."));
        }, 25000);

        try {
          const outcome = candidateFn(...argsList, done);
          if (outcome && typeof outcome.then === "function") {
            outcome.then(
              (res) => done(null, res),
              (err) => done(err)
            );
          } else if (candidateFn.length <= argsList.length) {
            done(null, outcome);
          }
        } catch (err) {
          done(err);
        }
      });
    }

    return Promise.reject(new Error("الدالة غير متوفرة في نسخة FCA الحالية."));
  }

  async function addUserCompat(userID, threadID) {
    const uid = String(userID || "").trim();
    const tid = String(threadID || "").trim();

    return invokeMethod(
      [
        typeof api.addUserToGroup === "function" ? api.addUserToGroup.bind(api) : null,
        typeof api.addUser === "function" ? api.addUser.bind(api) : null,
        typeof api.gcmember === "function" ? (u, t, cb) => api.gcmember(t, u, cb) : null,
        typeof namespaced?.threads?.addUser === "function"
          ? (u, t, cb) => namespaced.threads.addUser(t, u, cb)
          : null
      ],
      [uid, tid]
    );
  }

  async function removeUserCompat(userID, threadID) {
    const uid = String(userID || "").trim();
    const tid = String(threadID || "").trim();

    return invokeMethod(
      [
        typeof api.removeUserFromGroup === "function"
          ? api.removeUserFromGroup.bind(api)
          : null,
        typeof api.kickFromGroup === "function" ? api.kickFromGroup.bind(api) : null,
        typeof namespaced?.threads?.removeUser === "function"
          ? (u, t, cb) => namespaced.threads.removeUser(t, u, cb)
          : null
      ],
      [uid, tid]
    );
  }

  async function unsendCompat(messageID) {
    const mid = String(messageID || "").trim();
    if (!mid) {
      return false;
    }

    try {
      await invokeMethod(
        [
          typeof api.unsendMessage === "function" ? api.unsendMessage.bind(api) : null,
          typeof api.deleteMessage === "function" ? api.deleteMessage.bind(api) : null,
          typeof namespaced?.messages?.unsend === "function"
            ? namespaced.messages.unsend.bind(namespaced.messages)
            : null
        ],
        [mid]
      );
      return true;
    } catch {
      return false;
    }
  }

  async function getFriendRequestsCompat() {
    const collected = [];
    const seenIds = new Set();

    function pushCandidate(item) {
      if (!item || typeof item !== "object") {
        return;
      }

      const node = item.node && typeof item.node === "object" ? item.node : item;
      const uid = String(
        node.userID ||
          node.id ||
          node.fbid ||
          node.uid ||
          item.userID ||
          item.id ||
          ""
      ).trim();

      if (!isValidSnowflakeOrId(uid) || seenIds.has(uid)) {
        return;
      }

      seenIds.add(uid);

      const displayName = String(
        node.name ||
          node.userName ||
          node.fullName ||
          node.short_name ||
          item.name ||
          uid
      ).trim();

      collected.push({
        userID: uid,
        name: displayName
      });
    }

    const listCandidates = [
      typeof api.getFriendRequest === "function" ? api.getFriendRequest.bind(api) : null,
      typeof api.getFriendRequests === "function" ? api.getFriendRequests.bind(api) : null,
      typeof api.getPendingFriends === "function" ? api.getPendingFriends.bind(api) : null,
      typeof namespaced?.friends?.getRequests === "function"
        ? namespaced.friends.getRequests.bind(namespaced.friends)
        : null,
      typeof namespaced?.friends?.listRequests === "function"
        ? namespaced.friends.listRequests.bind(namespaced.friends)
        : null
    ].filter(Boolean);

    if (listCandidates.length > 0) {
      try {
        const result = await invokeMethod([listCandidates[0]], []);
        const rows = Array.isArray(result)
          ? result
          : Array.isArray(result?.requests)
          ? result.requests
          : Array.isArray(result?.data)
          ? result.data
          : [];

        for (const row of rows) {
          pushCandidate(row);
        }
      } catch {}
    }

    if (collected.length === 0 && typeof api.httpPost === "function") {
      const graphqlQueries = [
        {
          fb_api_req_friendly_name: "FriendingCometFriendRequestsListQuery",
          variables: JSON.stringify({ count: 30, cursor: null })
        },
        {
          fb_api_req_friendly_name: "FriendingCometFriendRequestsTabQuery",
          variables: JSON.stringify({ count: 30 })
        }
      ];

      for (const payload of graphqlQueries) {
        try {
          const rawBody = await new Promise((resolve, reject) => {
            api.httpPost("https://www.facebook.com/api/graphql/", payload, (err, body) => {
              if (err) {
                reject(err);
              } else {
                resolve(body);
              }
            });
          });

          const lines = String(rawBody || "")
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);

          for (const line of lines) {
            try {
              const parsed = JSON.parse(line);
              const edges =
                parsed?.data?.viewer?.friend_requests?.edges ||
                parsed?.data?.viewer?.friending_possibilities?.edges ||
                [];

              for (const edge of edges) {
                pushCandidate(edge);
              }
            } catch {}
          }

          if (collected.length > 0) {
            break;
          }
        } catch {}
      }
    }

    return collected;
  }

  async function acceptFriendRequestCompat(userID) {
    const uid = String(userID || "").trim();

    return invokeMethod(
      [
        typeof api.acceptFriendRequest === "function"
          ? api.acceptFriendRequest.bind(api)
          : null,
        typeof api.handleFriendRequest === "function"
          ? (u, cb) => api.handleFriendRequest(u, true, cb)
          : null
      ],
      [uid]
    );
  }

  async function deleteFriendRequestCompat(userID) {
    const uid = String(userID || "").trim();

    return invokeMethod(
      [
        typeof api.deleteFriendRequest === "function"
          ? api.deleteFriendRequest.bind(api)
          : null,
        typeof api.rejectFriendRequest === "function"
          ? api.rejectFriendRequest.bind(api)
          : null,
        typeof api.handleFriendRequest === "function"
          ? (u, cb) => api.handleFriendRequest(u, false, cb)
          : null
      ],
      [uid]
    );
  }

  return {
    addUserCompat,
    removeUserCompat,
    unsendCompat,
    getFriendRequestsCompat,
    acceptFriendRequestCompat,
    deleteFriendRequestCompat
  };
}

fcaLogin({ appState }, { listenEvents: true, selfListen: false }, (loginError, api) => {
  if (loginError) {
    writeBotStatus(false);
    const errMessage = String(loginError?.message || loginError || "");
    if (
      /checkpoint|too many sessions|multiple sessions|session limit|login.?blocked|temporarily blocked|rate.?limit|http\s*429|\b429\b|\b368\b/i.test(
        errMessage
      )
    ) {
      console.log(
        "⛔ رفضت مكتبة FCA تسجيل الدخول أو طلب Facebook تحققًا/قيّد الجلسات:",
        errMessage.slice(0, 240)
      );
    } else {
      console.log("خطأ في تسجيل الدخول:", errMessage.slice(0, 240));
    }
    return;
  }

  const BOT_ID = api.getCurrentUserID();
  currentBotId = BOT_ID;

  const fcaBridge = createFlexibleFcaBridge(api);
  const botOwnMessageIds = new Set();
  const friendRequestStates = new Map();
  const devilSessions = new Map();

  // =========================================================================
  // DEVIL LOOP MANAGER
  // =========================================================================

  function clearDevilSession(threadID) {
    const tid = String(threadID || "");
    const existing = devilSessions.get(tid);
    if (!existing) {
      return;
    }

    existing.active = false;
    existing.awaitingLeave = false;

    if (existing.nextTimer) {
      clearTimeout(existing.nextTimer);
      existing.nextTimer = null;
    }

    if (existing.escapeTimer) {
      clearTimeout(existing.escapeTimer);
      existing.escapeTimer = null;
    }

    devilSessions.delete(tid);
  }

  function scheduleDevilEscape(threadID) {
    const tid = String(threadID || "");
    const session = devilSessions.get(tid);

    if (!session || !session.active || session.awaitingLeave) {
      return;
    }

    session.awaitingLeave = true;

    if (session.nextTimer) {
      clearTimeout(session.nextTimer);
      session.nextTimer = null;
    }

    session.escapeTimer = setTimeout(async () => {
      try {
        await sendMessageAsync(api, "تم تسجيل هروبك 🤣🤣", tid);
      } catch {}

      try {
        await fcaBridge.removeUserCompat(BOT_ID, tid);
      } catch {}

      clearDevilSession(tid);
    }, 16 * 60 * 1000);
  }

  function startDevilLoop(threadID, text, minSec, maxSec) {
    const tid = String(threadID || "");
    clearDevilSession(tid);

    const session = {
      active: true,
      awaitingLeave: false,
      text: String(text),
      minSec: Number(minSec),
      maxSec: Number(maxSec),
      consecutiveBotMessages: 0,
      nextTimer: null,
      escapeTimer: null
    };

    devilSessions.set(tid, session);

    const tick = async () => {
      const currentSession = devilSessions.get(tid);
      if (!currentSession || !currentSession.active || currentSession.awaitingLeave) {
        return;
      }

      try {
        await sendMessageAsync(api, currentSession.text, tid);
      } catch {}

      const afterSendSession = devilSessions.get(tid);
      if (!afterSendSession || !afterSendSession.active || afterSendSession.awaitingLeave) {
        return;
      }

      const lowBound = Math.min(afterSendSession.minSec, afterSendSession.maxSec);
      const highBound = Math.max(afterSendSession.minSec, afterSendSession.maxSec);
      const span = Math.max(0.5, highBound - lowBound);
      const delaySec = lowBound + Math.random() * span;

      afterSendSession.nextTimer = setTimeout(tick, Math.round(delaySec * 1000));
    };

    tick();
  }

  // Wrap sendMessage to track bot messages and devil consecutive messages
  const originalSendMessage = api.sendMessage.bind(api);

  api.sendMessage = function wrappedSendMessage(msg, tid, cb, replyId) {
    const handleCallback = (sendErr, info) => {
      if (!sendErr && info?.messageID) {
        botOwnMessageIds.add(String(info.messageID));
        if (botOwnMessageIds.size > 500) {
          const oldestId = botOwnMessageIds.values().next().value;
          botOwnMessageIds.delete(oldestId);
        }

        const session = devilSessions.get(String(tid || ""));
        if (session && session.active && !session.awaitingLeave) {
          session.consecutiveBotMessages = Number(session.consecutiveBotMessages || 0) + 1;
          if (session.consecutiveBotMessages >= 3) {
            scheduleDevilEscape(String(tid));
          }
        }
      }

      if (typeof cb === "function") {
        cb(sendErr, info);
      }
    };

    if (typeof cb === "function") {
      return originalSendMessage(msg, tid, handleCallback, replyId);
    }

    const result = originalSendMessage(msg, tid, handleCallback, replyId);
    if (result && typeof result.then === "function") {
      return result.then((info) => {
        if (info?.messageID) {
          botOwnMessageIds.add(String(info.messageID));
        }
        return info;
      });
    }

    return result;
  };

  // =========================================================================
  // ADDLOCK EVENT-DRIVEN SYSTEM
  // =========================================================================

  const ADDLOCK_RETRY_MIN = 3000;
  const ADDLOCK_RETRY_MAX = 30000;
  const addLockRuntimeMap = new Map();

  function normalizeLockUID(rawValue) {
    let value = rawValue;
    if (value && typeof value === "object") {
      value =
        value.id ||
        value.userID ||
        value.fbId ||
        value.uid ||
        value.leftParticipantFbId ||
        value.removedParticipantFbId ||
        "";
    }

    return String(value || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");
  }

  function uniqueLockIDs(values) {
    const result = [];
    const seen = new Set();

    const list = Array.isArray(values) ? values : [];
    for (const item of list) {
      const normalized = normalizeLockUID(item);
      if (!isValidSnowflakeOrId(normalized)) {
        continue;
      }
      if (seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      result.push(normalized);
    }

    return result;
  }

  function getAddLockRuntime(threadID) {
    const key = String(threadID || "");
    let state = addLockRuntimeMap.get(key);

    if (!state) {
      state = {
        running: false,
        timer: null,
        retryMs: ADDLOCK_RETRY_MIN,
        queue: 0,
        lastEventAt: 0,
        lastRun: 0
      };
      addLockRuntimeMap.set(key, state);
    }

    return state;
  }

  function normalizeAddLockGroupEntry(entry, fallbackEnabled = false) {
    const rawAccounts = Array.isArray(entry?.accounts)
      ? entry.accounts
      : Array.isArray(entry?.links)
      ? entry.links
      : [];

    const accounts = uniqueLockIDs(rawAccounts);

    return {
      enabled: Boolean(entry?.enabled ?? fallbackEnabled),
      accounts,
      links: accounts.slice(),
      lastEventAt: Number(entry?.lastEventAt) || 0,
      lastSuccessAt: Number(entry?.lastSuccessAt) || 0,
      retryAt: Number(entry?.retryAt) || 0
    };
  }

  function getAddLockGroupData(threadID) {
    const key = String(threadID || "").trim();
    if (!key) {
      return null;
    }

    const store = loadData();
    store.addLockGroups =
      store.addLockGroups && typeof store.addLockGroups === "object"
        ? store.addLockGroups
        : {};
    store.addLockEnabled =
      store.addLockEnabled && typeof store.addLockEnabled === "object"
        ? store.addLockEnabled
        : {};

    if (!store.addLockGroups[key]) {
      const legacyEnabled = store.addLockEnabled[key] === true;
      const legacyIds = uniqueLockIDs(store.addLockIds);
      if (legacyEnabled || legacyIds.length > 0) {
        store.addLockGroups[key] = normalizeAddLockGroupEntry({
          enabled: legacyEnabled,
          accounts: legacyIds
        });
      }
    } else {
      store.addLockGroups[key] = normalizeAddLockGroupEntry(store.addLockGroups[key]);
    }

    return store.addLockGroups[key] || null;
  }

  function saveAddLockGroupData(threadID, groupEntry) {
    const key = String(threadID || "").trim();
    if (!key) {
      return;
    }

    const store = loadData();
    store.addLockGroups =
      store.addLockGroups && typeof store.addLockGroups === "object"
        ? store.addLockGroups
        : {};
    store.addLockEnabled =
      store.addLockEnabled && typeof store.addLockEnabled === "object"
        ? store.addLockEnabled
        : {};

    const normalized = normalizeAddLockGroupEntry(groupEntry);
    store.addLockGroups[key] = normalized;
    store.addLockEnabled[key] = normalized.enabled;
    store.addLockIds = normalized.accounts.slice();

    saveData(store);
  }

  function deleteAddLockGroupData(threadID) {
    const key = String(threadID || "").trim();
    if (!key) {
      return;
    }

    const store = loadData();
    if (store.addLockGroups && typeof store.addLockGroups === "object") {
      delete store.addLockGroups[key];
    }
    if (store.addLockEnabled && typeof store.addLockEnabled === "object") {
      store.addLockEnabled[key] = false;
    }

    saveData(store);
  }

  function extractLockUIDDirect(rawInput) {
    const cleaned = String(rawInput || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");

    if (/^\d{5,25}$/.test(cleaned)) {
      return cleaned;
    }

    const profileMatch = cleaned.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/profile\.php\?[^#]*?(?:^|&)id=(\d{5,25})(?:&|#|$)/i
    );
    if (profileMatch?.[1]) {
      return profileMatch[1];
    }

    const queryMatch = cleaned.match(/[?&]id=(\d{5,25})(?:[&#]|$)/i);
    if (queryMatch?.[1]) {
      return queryMatch[1];
    }

    const pathMatch = cleaned.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/(\d{5,25})(?:[/?#]|$)/i
    );
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }

    return null;
  }

  async function resolveLockFacebookUID(rawInput) {
    const directUid = extractLockUIDDirect(rawInput);
    if (directUid) {
      return directUid;
    }

    let prepared = String(rawInput || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");

    if (/^@?[a-zA-Z0-9._-]+$/.test(prepared)) {
      prepared = `https://www.facebook.com/${prepared.replace(/^@/, "")}`;
    }

    const urlMatch = prepared.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/([^/?#]+)/i
    );
    if (!urlMatch) {
      return null;
    }

    const username = String(urlMatch[1] || "")
      .replace(/^@/, "")
      .trim();

    const reservedSlugs = [
      "profile.php",
      "groups",
      "pages",
      "events",
      "watch",
      "share",
      "sharer",
      "marketplace"
    ];

    if (!username || reservedSlugs.includes(username.toLowerCase())) {
      return null;
    }

    try {
      const response = await axios.get(
        `https://www.facebook.com/${encodeURIComponent(username)}`,
        {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
          },
          timeout: 9000,
          maxRedirects: 4
        }
      );

      const html = String(response.data || "");
      const patterns = [
        /"userID"\s*:\s*"(\d+)"/i,
        /"USER_ID"\s*:\s*"(\d+)"/i,
        /"profile_id"\s*:\s*"(\d+)"/i,
        /"entity_id"\s*:\s*"(\d+)"/i,
        /"entity_id"\s*:\s*(\d+)/i
      ];

      for (const rx of patterns) {
        const match = html.match(rx);
        if (match?.[1]) {
          return match[1];
        }
      }
    } catch {}

    return null;
  }

  function parseAddLockArgs(rawArgs, currentThreadID) {
    const list = Array.isArray(rawArgs) ? rawArgs : [];
    const firstArg = String(list[0] || "").trim();

    const colonGroupMatch = firstArg.match(/^(?:group|groupid|g)\s*:\s*(\d{8,30})$/i);
    if (colonGroupMatch) {
      return {
        targetTid: colonGroupMatch[1],
        values: list.slice(1),
        activateOnly: list.length === 1
      };
    }

    if (/^(?:group|groupid|g)$/i.test(firstArg) && /^\d{8,30}$/.test(String(list[1] || ""))) {
      return {
        targetTid: String(list[1]),
        values: list.slice(2),
        activateOnly: list.length === 2
      };
    }

    return {
      targetTid: String(currentThreadID || ""),
      values: list.slice(),
      activateOnly: false
    };
  }

  async function isLockMemberConfirmed(threadID, uid) {
    try {
      const infos = await getThreadInfoSafe(api, [String(threadID)]);
      const info = infos && infos[String(threadID)];

      const participantList = Array.isArray(info?.participantIDs)
        ? info.participantIDs.map((id) => String(id || "").trim())
        : Array.isArray(info?.userInfo)
        ? info.userInfo.map((u) => String(u?.id || u?.userID || "").trim())
        : [];

      const memberSet = new Set(participantList);
      return memberSet.has(String(uid));
    } catch {
      return false;
    }
  }

  function removeConfirmedLockAccount(threadID, uid) {
    const entry = getAddLockGroupData(threadID);
    if (!entry) {
      return false;
    }

    const target = String(uid || "");
    const before = uniqueLockIDs(entry.accounts);
    const after = before.filter((id) => id !== target);

    if (before.length === after.length) {
      return false;
    }

    entry.accounts = after;
    entry.links = after.slice();
    saveAddLockGroupData(threadID, entry);
    return true;
  }

  function rotateFailedLockAccount(threadID, uid) {
    const entry = getAddLockGroupData(threadID);
    if (!entry) {
      return;
    }

    const target = String(uid || "");
    const list = uniqueLockIDs(entry.accounts);
    const remaining = list.filter((id) => id !== target);

    if (remaining.length !== list.length) {
      remaining.push(target);
    }

    entry.accounts = remaining;
    entry.links = remaining.slice();
    saveAddLockGroupData(threadID, entry);
  }

  function isAlreadyLockMemberErr(error) {
    return /already|already\s+(in|a)\s+group|exists|member|participant|موجود|مضاف|عضو/i.test(
      String(error?.message || error || "")
    );
  }

  function isLockGroupFullErr(error) {
    return /full|maximum|limit|too many|capacity|member.?limit|ممتل|الحد/i.test(
      String(error?.message || error || "")
    );
  }

  function queueLockLeaveEvent(threadID) {
    const state = getAddLockRuntime(threadID);
    state.queue = Math.max(0, Number(state.queue || 0)) + 1;
    state.lastEventAt = Date.now();
    return state.queue;
  }

  function consumeLockLeaveEvent(threadID) {
    const state = getAddLockRuntime(threadID);
    state.queue = Math.max(0, Number(state.queue || 0) - 1);
    return state.queue;
  }

  function scheduleLockRetry(threadID) {
    const key = String(threadID || "");
    const state = getAddLockRuntime(key);

    if (state.timer || state.queue <= 0) {
      return;
    }

    const entry = getAddLockGroupData(key);
    if (!entry?.enabled) {
      return;
    }

    const waitMs = Math.max(
      ADDLOCK_RETRY_MIN,
      Math.min(ADDLOCK_RETRY_MAX, state.retryMs || ADDLOCK_RETRY_MIN)
    );

    state.retryMs = Math.min(ADDLOCK_RETRY_MAX, waitMs * 2);

    state.timer = setTimeout(() => {
      state.timer = null;
      runAddLockWorker(key).catch(() => scheduleLockRetry(key));
    }, waitMs);
  }

  async function attemptLockAccount(threadID, uid) {
    const key = String(threadID);
    const candidate = String(uid);

    try {
      await fcaBridge.addUserCompat(candidate, key);
      const confirmed = await isLockMemberConfirmed(key, candidate);

      if (confirmed) {
        removeConfirmedLockAccount(key, candidate);
        const latestEntry = getAddLockGroupData(key);
        if (latestEntry) {
          latestEntry.lastSuccessAt = Date.now();
          latestEntry.retryAt = 0;
          saveAddLockGroupData(key, latestEntry);
        }
        return { status: "success", uid: candidate };
      }

      return { status: "uncertain", uid: candidate };
    } catch (error) {
      if (isAlreadyLockMemberErr(error)) {
        const confirmed = await isLockMemberConfirmed(key, candidate);
        if (confirmed) {
          removeConfirmedLockAccount(key, candidate);
          return { status: "success-existing", uid: candidate };
        }
        return { status: "uncertain", uid: candidate };
      }

      if (isLockGroupFullErr(error)) {
        return { status: "full", uid: candidate };
      }

      return { status: "failed", uid: candidate, error };
    }
  }

  async function runAddLockWorker(threadID) {
    const key = String(threadID || "").trim();
    if (!key) {
      return;
    }

    const state = getAddLockRuntime(key);
    if (state.running || isCoolingDown(api)) {
      return;
    }

    state.running = true;
    state.lastRun = Date.now();

    try {
      while (state.queue > 0) {
        const entry = getAddLockGroupData(key);
        if (!entry?.enabled) {
          return;
        }

        const accounts = uniqueLockIDs(entry.accounts);
        if (accounts.length === 0) {
          scheduleLockRetry(key);
          return;
        }

        let fulfilledOneLeave = false;

        for (const candidate of accounts) {
          if (candidate === String(BOT_ID)) {
            continue;
          }

          const latestEntry = getAddLockGroupData(key);
          if (!latestEntry?.enabled) {
            return;
          }

          if (!uniqueLockIDs(latestEntry.accounts).includes(candidate)) {
            continue;
          }

          const outcome = await attemptLockAccount(key, candidate);

          if (outcome.status === "success" || outcome.status === "success-existing") {
            consumeLockLeaveEvent(key);
            state.retryMs = ADDLOCK_RETRY_MIN;
            fulfilledOneLeave = true;
            await new Promise((r) => setTimeout(r, 1500));
            break;
          }

          if (outcome.status === "failed") {
            rotateFailedLockAccount(key, candidate);
            continue;
          }

          if (outcome.status === "uncertain" || outcome.status === "full") {
            scheduleLockRetry(key);
            return;
          }
        }

        if (fulfilledOneLeave) {
          continue;
        }

        scheduleLockRetry(key);
        return;
      }
    } catch {
      scheduleLockRetry(key);
    } finally {
      state.running = false;
    }
  }

  // =========================================================================
  // GROUP TITLES, APPSTATE RENEWER & COMPATIBILITY HELPERS
  // =========================================================================

  const threadTitleCache = new Map();
  const groupControlStates = new Map();

  async function resolveGroupTitle(threadID, eventObj) {
    const tid = String(threadID || "").trim();
    if (!tid) {
      return "";
    }

    const directTitle = String(eventObj?.threadName || eventObj?.groupName || "").trim();
    if (directTitle) {
      threadTitleCache.set(tid, { name: directTitle, at: Date.now() });
      return directTitle;
    }

    const cached = threadTitleCache.get(tid);
    if (cached && Date.now() - cached.at < 120000) {
      return cached.name;
    }

    try {
      const store = loadData();
      const knownGroup = Array.isArray(store?.botGroups)
        ? store.botGroups.find((g) => g && String(g.id) === tid && g.name)
        : null;

      if (knownGroup?.name) {
        const cleanName = String(knownGroup.name).trim();
        threadTitleCache.set(tid, { name: cleanName, at: Date.now() });
        return cleanName;
      }
    } catch {}

    try {
      const infos = await getThreadInfoSafe(api, [tid]);
      const info = infos && infos[tid];
      const fetchedName = String(info?.threadName || info?.name || "").trim();
      if (fetchedName) {
        threadTitleCache.set(tid, { name: fetchedName, at: Date.now() });
        return fetchedName;
      }
    } catch {}

    return "";
  }

  async function extractCurrentAppState() {
    const getter =
      typeof api.getAppState === "function"
        ? api.getAppState.bind(api)
        : typeof api.getCookies === "function"
        ? api.getCookies.bind(api)
        : null;

    if (!getter) {
      return {
        ok: false,
        state: null,
        reason: "دالة استخراج الكوكيز غير متوفرة في الجلسة."
      };
    }

    try {
      const rawState = await new Promise((resolve, reject) => {
        if (getter.length >= 1) {
          getter((err, res) => (err ? reject(err) : resolve(res)));
        } else {
          Promise.resolve(getter()).then(resolve, reject);
        }
      });

      if (!Array.isArray(rawState) || rawState.length === 0) {
        return {
          ok: false,
          state: null,
          reason: "قائمة الكوكيز فارغة أو غير صالحة."
        };
      }

      return {
        ok: true,
        state: rawState,
        reason: ""
      };
    } catch (err) {
      return {
        ok: false,
        state: null,
        reason: err?.message || String(err)
      };
    }
  }

  let appStateRenewInterval = null;

  async function renewAppStateCookies() {
    const extracted = await extractCurrentAppState();
    if (!extracted.ok || !extracted.state) {
      return {
        ok: false,
        reason: extracted.reason || "تعذر استخراج الكوكيز."
      };
    }

    try {
      const freshState = extracted.state;
      writeJsonSafe(SESSION_FILE, freshState);

      const netscapeLines = [
        "# Netscape HTTP Cookie File",
        "# Generated by FELIX AppState Renewer",
        ...freshState
          .filter((cookie) => cookie && cookie.key)
          .map((cookie) => {
            const domain = String(cookie.domain || ".facebook.com");
            const includeSubdomains = domain.startsWith(".") ? "TRUE" : "FALSE";
            const cookiePath = String(cookie.path || "/");
            const isSecure = cookie.secure ? "TRUE" : "FALSE";
            const expiry =
              Number(cookie.expirationDate) > 0
                ? Math.floor(Number(cookie.expirationDate))
                : Math.floor(Date.now() / 1000) + 86400 * 30;
            return `${domain}\t${includeSubdomains}\t${cookiePath}\t${isSecure}\t${expiry}\t${cookie.key}\t${
              cookie.value ?? ""
            }`;
          })
      ];

      fs.writeFileSync(COOKIES_BACKUP_FILE, `${netscapeLines.join("\n")}\n`, "utf8");

      return {
        ok: true,
        count: freshState.length
      };
    } catch (err) {
      return {
        ok: false,
        reason: err?.message || String(err)
      };
    }
  }

  function startAppStateAutoRenew() {
    if (appStateRenewInterval) {
      clearInterval(appStateRenewInterval);
    }

    appStateRenewInterval = setInterval(async () => {
      const current = loadData();
      if (!current.appstateAutoRenew) {
        stopAppStateAutoRenew();
        return;
      }

      const renewResult = await renewAppStateCookies();
      if (renewResult.ok) {
        console.log(`🔄 تم تجديد الكوكيز (appState) تلقائياً (${renewResult.count} عنصر).`);
      } else {
        console.log(`⚠️ تعذر التجديد التلقائي للكوكيز: ${renewResult.reason}`);
      }
    }, 15 * 60 * 1000);
  }

  function stopAppStateAutoRenew() {
    if (appStateRenewInterval) {
      clearInterval(appStateRenewInterval);
      appStateRenewInterval = null;
    }
  }

  function invokeApiGroupMutation(candidateFns, argsList, missingMsg) {
    const targetFn = candidateFns.find((fn) => typeof fn === "function");
    if (!targetFn) {
      return Promise.reject(new Error(missingMsg));
    }

    return new Promise((resolve, reject) => {
      let settled = false;

      const finish = (err, res) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (err) {
          reject(err);
        } else {
          resolve(res);
        }
      };

      const timer = setTimeout(() => {
        finish(new Error("انتهت مهلة العملية."));
      }, 25000);

      try {
        const outcome = targetFn.call(api, ...argsList, finish);
        if (outcome && typeof outcome.then === "function") {
          outcome.then(
            (res) => finish(null, res),
            (err) => finish(err)
          );
        } else if (targetFn.length <= argsList.length) {
          finish(null, outcome);
        }
      } catch (err) {
        finish(err);
      }
    });
  }

  async function setGroupNameCompat(newName, threadID) {
    const cleanName = String(newName || "").trim();
    const tid = String(threadID || "").trim();
    if (!cleanName || !tid) {
      throw new Error("اسم القروب أو المعرّف غير صحيح.");
    }

    return invokeApiGroupMutation(
      [
        api.gcname,
        api.setTitle,
        api.changeGroupName,
        api.setGroupName,
        api.setThreadName
      ],
      [cleanName, tid],
      "دالة تغيير اسم القروب غير متاحة في FCA."
    );
  }

  async function setNicknameCompat(nickname, threadID, userID) {
    return invokeApiGroupMutation(
      [api.nickname, api.changeNickname, api.setNickname],
      [nickname, String(threadID), String(userID)],
      "دالة تغيير الكنية غير متاحة في FCA."
    );
  }

  const messageActivity = createMessageActivity({
    developerIds: config.DEV_IDS,
    react: async (messageID, threadID) => {
      if (typeof api.setMessageReactionMqtt !== "function") {
        throw new Error("دالة التفاعل غير متاحة");
      }
      await api.setMessageReactionMqtt("❤️", messageID, threadID);
    }
  });

  const fcaCompat = require("./fca-compat")(api);
  console.log("[FCA COMPAT] Installed:", fcaCompat.installed.join(", ") || "native methods");

  installThreadOperationGuard(api);

  const nicknameCommand = commands["nick"];
  if (nicknameCommand && typeof nicknameCommand.restoreProtection === "function") {
    const savedNicknameProtections = loadData().nicknameProtections || {};
    for (const [threadID, nickname] of Object.entries(savedNicknameProtections)) {
      if (typeof nickname === "string" && nickname.trim()) {
        nicknameCommand.restoreProtection(
          api,
          String(threadID),
          nickname,
          loadData,
          automicTimers,
          config,
          BOT_ID
        );
      }
    }
  }

  let reportedOnline = true;
  writeBotStatus(true);

  if (typeof api.on === "function") {
    const restrictedEvents = [
      "checkpoint",
      "checkpoint_282",
      "checkpoint_956",
      "loginBlocked",
      "sessionExpired",
      "account_inactive"
    ];

    for (const eventName of restrictedEvents) {
      api.on(eventName, (details) => {
        reportedOnline = false;
        writeBotStatus(false);
        stopAppStateAutoRenew();
        console.log(
          `[FCA SESSION] ${eventName}:`,
          String(details?.message || details?.reason || details || "").slice(0, 220)
        );
      });
    }
  }

  setInterval(() => writeBotStatus(reportedOnline), 5000);
  console.log("✅ يعمل | ID:", BOT_ID);

  installSendMessageCompat(api, trackMsg);
  const hostingInfo = {
    platform: os.platform(),
    arch: os.arch(),
    node: process.version
  };

  // =========================================================================
  // BACKGROUND GUARDS (GROUPS, NICKNAMES & GROUP NAMES)
  // =========================================================================

  let nicknameCheckRunning = false;
  let discoverGroupsRunning = false;
  let groupNameCheckRunning = false;
  const groupNameLastAttempt = new Map();

  async function discoverBotGroups() {
    if (discoverGroupsRunning) {
      return false;
    }
    discoverGroupsRunning = true;

    try {
      const store = loadData();
      store.botGroups = Array.isArray(store.botGroups) ? store.botGroups : [];
      const known = new Map(store.botGroups.map((g) => [String(g.id), g]));
      let cursor = null;

      for (let page = 0; page < 25; page++) {
        const list = await getThreadListSafe(api, 100, cursor, ["INBOX", "ARCHIVED"]);
        if (!Array.isArray(list) || list.length === 0) {
          break;
        }

        for (const thread of list) {
          if (!thread || !thread.isGroup || !thread.threadID) {
            continue;
          }
          const id = String(thread.threadID);
          const name = thread.threadName || id;
          known.set(id, { id, name });
          threadTitleCache.set(id, { name, at: Date.now() });
        }

        if (list.length < 100) {
          break;
        }

        const nextTimestamp = Number(list[list.length - 1].timestamp);
        if (!Number.isSafeInteger(nextTimestamp) || nextTimestamp <= 0 || nextTimestamp === cursor) {
          break;
        }

        cursor = nextTimestamp;
      }

      store.botGroups = [...known.values()];
      store.groupsUpdatedAt = new Date().toISOString();
      saveData(store);
      return true;
    } catch {
      return false;
    } finally {
      discoverGroupsRunning = false;
    }
  }

  async function checkBotNicknames() {
    if (nicknameCheckRunning) {
      return;
    }
    nicknameCheckRunning = true;

    try {
      const latest = readJsonSafe(path.join(DATA_DIR, "config.json"), {});
      const latestSession =
        latest.SESSIONS && typeof latest.SESSIONS === "object"
          ? latest.SESSIONS[SESSION_ID] || {}
          : {};
      const legacyConfig = SESSION_ID === "1" ? latest : {};

      config.BOT_NICK = String(
        latestSession.BOT_NICK || latest.BOT_NICK || config.BOT_NICK
      );
      config.DEV_NICK = String(
        latestSession.DEV_NICK || legacyConfig.DEV_NICK || config.DEV_NICK
      );
      config.NICK_GUARD_ENABLED =
        (latestSession.NICK_GUARD_ENABLED ?? latest.NICK_GUARD_ENABLED) !== false;
      config.DEV_NICK_GUARD_ENABLED =
        (latestSession.DEV_NICK_GUARD_ENABLED ?? legacyConfig.DEV_NICK_GUARD_ENABLED) !==
        false;

      const updatedDev = getSessionDeveloperSettings(latest);
      config.DEV_ID = updatedDev.id;
      config.DEV_IDS = updatedDev.ids;

      const targets = [
        ...(config.NICK_GUARD_ENABLED
          ? [{ id: String(BOT_ID), nickname: config.BOT_NICK, label: "البوت" }]
          : []),
        ...(config.DEV_NICK_GUARD_ENABLED
          ? config.DEV_IDS
              .filter((id) => id !== String(BOT_ID))
              .map((id) => ({ id, nickname: config.DEV_NICK, label: "المطور" }))
          : [])
      ].filter((target) => target.nickname && target.nickname.trim());

      if (targets.length === 0) {
        return;
      }

      const store = loadData();
      const threadIds = [
        ...new Set(
          [
            ...(Array.isArray(store.botGroups) ? store.botGroups.map((g) => g && g.id) : []),
            ...Object.keys(store.protected || {}),
            ...Object.keys(store.nicknameProtections || {})
          ]
            .map((id) => String(id || ""))
            .filter(Boolean)
        )
      ];

      for (let i = 0; i < threadIds.length; i += 20) {
        const batch = threadIds.slice(i, i + 20);
        let infos;

        try {
          infos = await getThreadInfoSafe(api, batch);
        } catch {
          if (isCoolingDown(api)) {
            break;
          }
          continue;
        }

        for (const id of batch) {
          const info = infos && infos[id];
          if (!info) {
            continue;
          }

          const nicknames = info.nicknames || info.customNicknames || {};
          const groupNickname = loadData().nicknameProtections?.[id];

          for (const target of targets) {
            if (
              target.label === "المطور" &&
              typeof groupNickname === "string" &&
              groupNickname.trim()
            ) {
              continue;
            }

            const currentNick = nicknames[target.id] || "";
            if (currentNick !== target.nickname) {
              try {
                await setNicknameCompat(target.nickname, id, target.id);
                await new Promise((r) => setTimeout(r, 250));
              } catch {}
            }
          }
        }
      }
    } finally {
      nicknameCheckRunning = false;
    }
  }

  async function checkSavedGroupNames() {
    if (groupNameCheckRunning) {
      return;
    }
    groupNameCheckRunning = true;

    try {
      const savedNames = loadData().savedGroupNames || {};
      const ids = Object.keys(savedNames).filter(
        (id) => typeof savedNames[id] === "string" && savedNames[id].trim()
      );

      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        let infos;

        try {
          infos = await getThreadInfoSafe(api, batch);
        } catch {
          if (isCoolingDown(api)) {
            break;
          }
          continue;
        }

        for (const id of batch) {
          const wanted = loadData().savedGroupNames?.[id];
          const info = infos && infos[id];
          if (typeof wanted !== "string" || !wanted.trim() || !info) {
            continue;
          }

          const currentName = info.threadName || info.name || "";
          if (currentName === wanted) {
            continue;
          }

          const now = Date.now();
          const lastAttempt = groupNameLastAttempt.get(id) || 0;
          if (now - lastAttempt < 30000) {
            continue;
          }

          groupNameLastAttempt.set(id, now);
          try {
            await setGroupNameCompat(wanted, id);
          } catch {}
        }
      }
    } finally {
      groupNameCheckRunning = false;
    }
  }

  discoverBotGroups().then(checkBotNicknames);
  setInterval(checkBotNicknames, 7000);
  checkSavedGroupNames();
  setInterval(checkSavedGroupNames, 30000);
  setInterval(discoverBotGroups, 300000);

  let sessionErrorLogged = false;
  try {
    if (typeof api.setOptions === "function") {
      api.setOptions({ listenEvents: true });
    }
  } catch {}

  // =========================================================================
  // BUILT-IN COMMAND HANDLERS
  // =========================================================================

  async function handleAddLockCommand({
    args,
    event,
    senderID,
    isDeveloper,
    isOwner,
    isAdmin
  }) {
    if (!isDeveloper && !isOwner && !isAdmin) {
      await sendMessageAsync(
        api,
        "⛔ هذا الأمر مخصص للإدارة والمطور فقط.",
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    const subArgs = args.slice(1);
    const subCommand = String(subArgs[0] || "").trim().toLowerCase();
    const currentTid = String(event.threadID || "").trim();

    if (subCommand === "on" || subCommand === "تفعيل") {
      const currentEntry = getAddLockGroupData(currentTid);
      if (!currentEntry) {
        await sendMessageAsync(
          api,
          "❌ لا توجد إعدادات لهذه المجموعة.",
          currentTid,
          event.messageID
        ).catch(() => {});
        return;
      }

      currentEntry.enabled = true;
      saveAddLockGroupData(currentTid, currentEntry);

      await sendMessageAsync(
        api,
        "✅ تم تفعيل AddLock — سيعوّض فقط عند مغادرة/طرد عضو.",
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (subCommand === "off" || subCommand === "ايقاف" || subCommand === "إيقاف") {
      const currentEntry = getAddLockGroupData(currentTid);
      if (currentEntry) {
        currentEntry.enabled = false;
        saveAddLockGroupData(currentTid, currentEntry);
      }

      await sendMessageAsync(
        api,
        "🔓 تم إيقاف AddLock",
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (subCommand === "status" || subCommand === "حالة") {
      const entry = getAddLockGroupData(currentTid);
      if (!entry) {
        await sendMessageAsync(
          api,
          "⏹ AddLock غير مجهّز لهذه المجموعة.",
          currentTid,
          event.messageID
        ).catch(() => {});
        return;
      }

      const lastSuccessText = entry.lastSuccessAt
        ? new Date(entry.lastSuccessAt).toLocaleString()
        : "لا يوجد";

      await sendMessageAsync(
        api,
        [
          "🔒 AddLock",
          `الحالة: ${entry.enabled ? "✅ مفعّل" : "⏹ موقوف"}`,
          `الحسابات في القائمة: ${entry.accounts.length}`,
          `آخر إضافة: ${lastSuccessText}`
        ].join("\n"),
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (subCommand === "list" || subCommand === "قائمة" || subCommand === "menu") {
      const store = loadData();
      const entries = Object.entries(store.addLockGroups || {});

      if (entries.length === 0) {
        await sendMessageAsync(
          api,
          "📋 لا توجد مجموعات محفوظة.",
          currentTid,
          event.messageID
        ).catch(() => {});
        return;
      }

      const lines = ["📋 AddLock"];
      for (const [groupId, rawEntry] of entries) {
        const normalized = normalizeAddLockGroupEntry(rawEntry);
        lines.push(
          `${normalized.enabled ? "✅" : "⏹"} ${groupId} | حسابات القائمة: ${
            normalized.accounts.length
          }`
        );
      }

      await sendMessageAsync(api, lines.join("\n"), currentTid, event.messageID).catch(
        () => {}
      );
      return;
    }

    if (subCommand === "clear" || subCommand === "مسح") {
      deleteAddLockGroupData(currentTid);
      const state = getAddLockRuntime(currentTid);
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      state.queue = 0;

      await sendMessageAsync(
        api,
        "✅ تم مسح AddLock لهذه المجموعة.",
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    const parsed = parseAddLockArgs(subArgs, currentTid);
    const targetTid = String(parsed.targetTid || "").trim();

    if (parsed.activateOnly) {
      const targetEntry = getAddLockGroupData(targetTid);
      if (!targetEntry) {
        await sendMessageAsync(
          api,
          "❌ هذه المجموعة غير مجهّزة بعد.",
          currentTid,
          event.messageID
        ).catch(() => {});
        return;
      }

      targetEntry.enabled = true;
      saveAddLockGroupData(targetTid, targetEntry);

      await sendMessageAsync(
        api,
        `✅ تم تفعيل AddLock للمجموعة ${targetTid} — التعويض عند المغادرة فقط.`,
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    const valuesToResolve = parsed.values.slice();
    if (valuesToResolve.length === 0 && event?.messageReply?.senderID) {
      valuesToResolve.push(String(event.messageReply.senderID).trim());
    }

    if (valuesToResolve.length === 0) {
      await sendMessageAsync(
        api,
        "❌ أرسل UID أو رابط حساب.",
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    const resolvedIds = [];
    const failedInputs = [];

    for (const rawItem of valuesToResolve) {
      const uid = await resolveLockFacebookUID(rawItem);
      if (uid) {
        resolvedIds.push(uid);
      } else {
        failedInputs.push(String(rawItem));
      }
    }

    const cleanIds = uniqueLockIDs(resolvedIds);
    if (cleanIds.length === 0) {
      await sendMessageAsync(
        api,
        "❌ لم يتم العثور على UID صالح.\nمثال:\n/addlock https://www.facebook.com/profile.php?id=61590418749973",
        currentTid,
        event.messageID
      ).catch(() => {});
      return;
    }

    const existingEntry = getAddLockGroupData(targetTid) || {
      enabled: true,
      accounts: [],
      links: [],
      lastEventAt: 0,
      lastSuccessAt: 0,
      retryAt: 0
    };

    existingEntry.accounts = uniqueLockIDs([...existingEntry.accounts, ...cleanIds]);
    existingEntry.links = existingEntry.accounts.slice();
    existingEntry.enabled = true;
    saveAddLockGroupData(targetTid, existingEntry);

    let replyText =
      "✅ تم تجهيز وتفعيل AddLock مباشرة\n" +
      `📌 المجموعة: ${targetTid}\n` +
      `👤 الحسابات المحفوظة: ${existingEntry.accounts.length}`;

    if (failedInputs.length > 0) {
      replyText += `\n⚠️ تعذر حل ${failedInputs.length} رابط، ولم يتم حذف الحسابات القديمة.`;
    }

    await sendMessageAsync(api, replyText, currentTid, event.messageID).catch(() => {});
  }

  async function handleGroupsCommand({
    args,
    event,
    senderID,
    PREFIX,
    isDeveloper,
    isOwner,
    isAdmin
  }) {
    if (!isDeveloper && !isOwner && !isAdmin) {
      await sendMessageAsync(
        api,
        "⛔ هذا الأمر مخصص للإدارة والمطور فقط.",
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    const stateKey = `${senderID}:${String(event.threadID)}`;
    const subText = String(args.rawText || args.slice(1).join(" ") || "").trim();

    if (!subText || /^(قائمة|list)$/i.test(subText)) {
      let inboxThreads = [];
      let pendingThreads = [];

      try {
        inboxThreads = (await getThreadListSafe(api, 40, null, ["INBOX"])) || [];
      } catch {}

      try {
        pendingThreads = (await getThreadListSafe(api, 30, null, ["PENDING", "OTHER"])) || [];
      } catch {}

      const entries = [];
      const lines = ["👥 قروبات ومحادثات البوت:"];

      for (const thread of Array.isArray(inboxThreads) ? inboxThreads : []) {
        if (!thread || !thread.threadID || !thread.isGroup) {
          continue;
        }
        const tid = String(thread.threadID);
        if (entries.some((item) => item.threadID === tid)) {
          continue;
        }
        const title = String(thread.threadName || thread.name || tid).trim();
        entries.push({ threadID: tid, name: title });
        lines.push(`${entries.length}. 👥 ${title} (${tid})`);
      }

      lines.push("", "📨 طلبات المراسلة:");
      let foundPending = false;

      for (const thread of Array.isArray(pendingThreads) ? pendingThreads : []) {
        if (!thread || !thread.threadID) {
          continue;
        }
        const tid = String(thread.threadID);
        if (entries.some((item) => item.threadID === tid)) {
          continue;
        }
        const title = String(thread.threadName || thread.name || tid).trim();
        entries.push({ threadID: tid, name: title });
        lines.push(`${entries.length}. 📩 ${title} (${tid})`);
        foundPending = true;
      }

      if (!foundPending) {
        lines.push("لا توجد طلبات مراسلة حالياً.");
      }

      lines.push(
        "",
        "اختر رقماً: groups [رقم]",
        "ثم استخدم:",
        "• groups ارسال [النص]",
        "• groups اسم [الاسم الجديد]",
        "• groups فك",
        "• groups كنية [ID العضو] [الكنية]",
        "• groups قبول [نص اختياري]"
      );

      groupControlStates.set(stateKey, { entries, selected: null, updatedAt: Date.now() });
      await sendMessageAsync(api, lines.join("\n"), event.threadID, event.messageID).catch(
        () => {}
      );
      return;
    }

    const parts = subText.split(/\s+/);
    const firstWord = String(parts[0] || "").toLowerCase();
    const currentState = groupControlStates.get(stateKey);

    if (/^\d+$/.test(firstWord) || ["اختيار", "select"].includes(firstWord)) {
      const rawNum = /^\d+$/.test(firstWord) ? firstWord : parts[1];
      const index = Number.parseInt(rawNum, 10);

      if (!currentState?.entries?.length) {
        await sendMessageAsync(
          api,
          "⚠️ اعرض القائمة أولاً بالأمر: groups",
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (!Number.isInteger(index) || index < 1 || index > currentState.entries.length) {
        await sendMessageAsync(
          api,
          `❌ رقم غير صحيح. اختر من 1 إلى ${currentState.entries.length}.`,
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      const picked = currentState.entries[index - 1];
      groupControlStates.set(stateKey, {
        ...currentState,
        selected: picked,
        updatedAt: Date.now()
      });

      await sendMessageAsync(
        api,
        [
          `✅ تم تحديد: ${picked.name}`,
          `🆔 ${picked.threadID}`,
          "الأوامر المتاحة للتحديد الحالي:",
          "• groups ارسال [الرسالة]",
          "• groups اسم [الاسم الجديد]",
          "• groups فك",
          "• groups كنية [ID العضو] [الكنية]",
          "• groups قبول [نص اختياري]"
        ].join("\n"),
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    const selectedTarget = currentState?.selected;
    if (!selectedTarget) {
      await sendMessageAsync(
        api,
        "⚠️ اختر قروباً أو طلباً أولاً: groups [رقم]",
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    const restText = subText.slice(parts[0].length).trim();

    if (["ارسال", "إرسال", "send"].includes(firstWord)) {
      if (!restText) {
        await sendMessageAsync(
          api,
          "❌ اكتب الرسالة بعد: groups ارسال",
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      await sendMessageAsync(api, restText, selectedTarget.threadID);
      await sendMessageAsync(
        api,
        `✅ تم إرسال الرسالة إلى (${selectedTarget.name}).`,
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (["اسم", "الاسم", "name"].includes(firstWord)) {
      if (!restText) {
        await sendMessageAsync(
          api,
          "❌ اكتب الاسم الجديد بعد: groups اسم",
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      await setGroupNameCompat(restText, selectedTarget.threadID);
      const store = loadData();
      store.savedGroupNames =
        store.savedGroupNames && typeof store.savedGroupNames === "object"
          ? store.savedGroupNames
          : {};
      store.savedGroupNames[selectedTarget.threadID] = restText;
      saveData(store);
      selectedTarget.name = restText;

      await sendMessageAsync(
        api,
        `✅ تم تغيير اسم القروب إلى: ${restText}`,
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (["فك", "الغاء", "إلغاء", "unname"].includes(firstWord)) {
      const store = loadData();
      if (
        store?.savedGroupNames &&
        Object.prototype.hasOwnProperty.call(store.savedGroupNames, selectedTarget.threadID)
      ) {
        delete store.savedGroupNames[selectedTarget.threadID];
        saveData(store);
      }

      groupNameLastAttempt.delete(String(selectedTarget.threadID));

      await sendMessageAsync(
        api,
        `🔓 تم إيقاف حماية اسم القروب (${selectedTarget.name}) ولن يسترجعه البوت تلقائياً.`,
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (["كنية", "nick"].includes(firstWord)) {
      const nickParts = restText.split(/\s+/);
      const targetUserId = String(nickParts[0] || "").trim();
      const targetNick = nickParts.slice(1).join(" ").trim();

      if (!isValidSnowflakeOrId(targetUserId) || !targetNick) {
        await sendMessageAsync(
          api,
          "❌ الصيغة الصحيحة: groups كنية [ID العضو] [الكنية]",
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      await setNicknameCompat(targetNick, selectedTarget.threadID, targetUserId);
      await sendMessageAsync(
        api,
        `✅ تم تغيير كنية العضو (${targetUserId}) إلى (${targetNick}).`,
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    if (["قبول", "accept"].includes(firstWord)) {
      const greeting = restText || "هلن 🪽";
      await sendMessageAsync(api, greeting, selectedTarget.threadID);
      await sendMessageAsync(
        api,
        `✅ تم قبول طلب المراسلة وإرسال: ${greeting}`,
        event.threadID,
        event.messageID
      ).catch(() => {});
      return;
    }

    await sendMessageAsync(
      api,
      `❌ أمر غير معروف ضمن groups. استخدم (${PREFIX}groups): ارسال / اسم / فك / كنية / قبول`,
      event.threadID,
      event.messageID
    ).catch(() => {});
  }

  // =========================================================================
  // MAIN MQTT EVENT LISTENER
  // =========================================================================

  api.listenMqtt(async (err, event) => {
    if (err) {
      const errorText = String(err?.message || err || "");
      console.log("FELIX MQTT ERROR:", errorText);

      if (
        /checkpoint|logged.?out|login required|invalid app.?state|session.{0,20}(expired|invalid)|authentication|not authenticated|too many sessions|multiple sessions|session limit|rate.?limit|temporarily blocked|http\s*429|\b429\b|\b368\b|\b1545012\b/i.test(
          errorText
        )
      ) {
        reportedOnline = false;
        writeBotStatus(false);
        stopAppStateAutoRenew();

        if (!sessionErrorLogged) {
          sessionErrorLogged = true;
          console.log("⚠️ يبدو أن جلسة الحساب انتهت أو رُفضت.");
        }
      }
      return;
    }

    if (!event) {
      return;
    }

    if (["account_inactive", "stop_listen"].includes(String(event.type || ""))) {
      reportedOnline = false;
      writeBotStatus(false);
      stopAppStateAutoRenew();
      return;
    }

    reportedOnline = true;
    sessionErrorLogged = false;

    try {
      stats.recordMessage(event);
    } catch {}

    // حذف رسالة البوت عند التفاعل عليها بـ 🪽
    const isReactionEvent = ["message_reaction", "messageReactionAdd"].includes(
      String(event.type || "")
    );

    if (isReactionEvent) {
      const reactionEmoji = String(
        event.reaction || event.logMessageData?.reaction || ""
      ).trim();
      const targetMsgId = String(event.messageID || "").trim();
      const reactorId = String(event.userID || event.senderID || "").trim();

      if (reactionEmoji === "🪽" && targetMsgId && reactorId !== String(BOT_ID)) {
        const sentList = botSentMessages[String(event.threadID || "")] || [];
        const isBotMessage = botOwnMessageIds.has(targetMsgId) || sentList.includes(targetMsgId);

        if (isBotMessage) {
          await fcaBridge.unsendCompat(targetMsgId);
          botOwnMessageIds.delete(targetMsgId);
        }
      }
      return;
    }

    const eventThreadID = String(event.threadID || "");
    if (eventThreadID) {
      const currentStore = loadData();
      if (currentStore.mutedGroups?.[eventThreadID] === true) {
        return;
      }
    }

    // تعويض فوري عند مغادرة أو طرد عضو للمجموعات المفعّل عليها AddLock
    const eventTypeStr = String(event.logMessageType || event.type || "");
    const isLeaveEvent =
      eventTypeStr === "log:unsubscribe" || eventTypeStr === "log:thread-remove-members";

    if (isLeaveEvent && eventThreadID) {
      const lockEntry = getAddLockGroupData(eventThreadID);
      if (lockEntry?.enabled) {
        queueLockLeaveEvent(eventThreadID);
        runAddLockWorker(eventThreadID).catch(() => scheduleLockRetry(eventThreadID));
      }
    }

    if (["message", "message_reply"].includes(event.type) && eventThreadID) {
      const sender = String(event.senderID || "");
      if (sender && sender !== String(BOT_ID)) {
        const devSession = devilSessions.get(eventThreadID);
        if (devSession && devSession.active) {
          devSession.consecutiveBotMessages = 0;
        }
      }
    }

    const addedParticipants = event.logMessageData?.addedParticipants;
    const botWasAdded =
      event.logMessageType === "log:subscribe" &&
      Array.isArray(addedParticipants) &&
      addedParticipants.some(
        (person) =>
          String(person?.userFbId ?? person?.userID ?? person?.id ?? "") === String(BOT_ID)
      );

    if (botWasAdded && typeof events.join === "function") {
      try {
        events.join(api, event, config, loadData, saveData, automicTimers, BOT_ID, startTime);
      } catch {}
    } else {
      for (const evtKey of Object.keys(events)) {
        try {
          events[evtKey](
            api,
            event,
            config,
            loadData,
            saveData,
            automicTimers,
            BOT_ID,
            startTime
          );
        } catch {}
      }
    }

    if (["message", "message_reply"].includes(event.type)) {
      try {
        await messageActivity.record(event, (tid, msgEvent) => {
          const sender = String(msgEvent.senderID || "");
          if (!sender || sender === String(BOT_ID)) {
            return false;
          }
          if (msgEvent.isGroup === false) {
            return false;
          }
          return tid !== sender;
        });
      } catch {}
    }

    if (!event.body || !["message", "message_reply"].includes(event.type)) {
      return;
    }

    const data = loadData() || {};
    const PREFIX = data.prefix || "/";
    let body = String(event.body).trim();
    const senderID = String(event.senderID || "");

    const replyPool = Array.isArray(data.autoReplyMessages)
      ? data.autoReplyMessages.filter((v) => typeof v === "string" && v.trim())
      : [];

    if (
      senderID !== String(BOT_ID) &&
      data.autoReplyEnabled?.[String(event.threadID)] === true &&
      replyPool.length > 0
    ) {
      const chosenReply = replyPool[Math.floor(Math.random() * replyPool.length)];
      try {
        await sendMessageAsync(api, chosenReply, event.threadID, event.messageID);
      } catch {}
    }

    const liveConfig = readJsonSafe(path.join(DATA_DIR, "config.json"), config);
    const developerIds = getSessionDeveloperSettings(liveConfig).ids;
    const isDeveloper = developerIds.includes(senderID);
    const owners = [
      ...new Set([...developerIds, ...(Array.isArray(data.owners) ? data.owners : []).map(String)])
    ];
    const isOwner = isDeveloper || owners.includes(senderID);
    const admins = [
      ...new Set([...owners, ...(Array.isArray(data.admins) ? data.admins : []).map(String)])
    ];
    const isAdmin = isOwner || admins.includes(senderID);

    if (senderID !== String(BOT_ID) && isAdmin && /^(?:\/|!)?يافليكس$/i.test(body)) {
      try {
        await sendMessageAsync(api, "نعم ياربي", event.threadID, event.messageID);
      } catch {}
      return;
    }

    const devReactionSet = new Set(
      [...(Array.isArray(config.DEV_IDS) ? config.DEV_IDS : []), config.DEV_ID]
        .filter(Boolean)
        .map(String)
    );

    if (devReactionSet.has(senderID)) {
      if (body === "._.") {
        try {
          await sendMessageAsync(api, "نحبك يا خالقي", event.threadID);
        } catch {}
        return;
      }

      if (body === "مح" && event.messageID && typeof api.setMessageReactionMqtt === "function") {
        try {
          await api.setMessageReactionMqtt("❤️", String(event.messageID), String(event.threadID));
        } catch {}
        return;
      }
    }

    function normalizeGroupMatchText(text) {
      return String(text || "")
        .replace(/[\u064B-\u065F\u0670]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    }

    if (isAdmin && event.threadID) {
      const groupTitle = await resolveGroupTitle(event.threadID, event);
      const normTitle = normalizeGroupMatchText(groupTitle);
      const normBody = normalizeGroupMatchText(body);

      if (normTitle && normBody.startsWith(normTitle)) {
        const cleanTitle = groupTitle.replace(/\s+/g, " ").trim();
        const afterTitle = body.replace(/\s+/g, " ").trim().slice(cleanTitle.length).trim();
        if (afterTitle) {
          body = afterTitle.startsWith(PREFIX) ? afterTitle : `${PREFIX}${afterTitle}`;
        }
      }
    }

    const builtInNewCmds = [
      "penterest",
      "مدة",
      "appstate",
      "groups",
      "cockis",
      "addadminbot",
      "adminbot",
      "nickbot",
      "orders",
      "addlock",
      "devil",
      "طلبات"
    ];

    const builtInNewRegex = new RegExp(
      `^(?:\\/|!)?(?:طلبات\\s+صداقة|${builtInNewCmds.join("|")})(\\s|$)`,
      "i"
    );

    let cmd = null;
    let args = [];

    if (/^(?:\/|!)?طلبات\s+صداقة(\s|$)/i.test(body)) {
      const restReq = body.replace(/^(?:\/|!)?طلبات\s+صداقة\s*/i, "").trim();
      cmd = "طلبات";
      args = restReq ? ["طلبات", ...restReq.split(/\s+/)] : ["طلبات"];
      args.rawText = restReq;
    } else if (body.startsWith(PREFIX)) {
      args = body.slice(PREFIX.length).trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    } else if (builtInNewRegex.test(body)) {
      args = body.replace(/^(?:\/|!)/, "").trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    } else if (data.freePrefix) {
      args = body.trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    }

    if (!cmd) {
      return;
    }

    if (args.rawText === undefined) {
      const rawLine = body.startsWith(PREFIX)
        ? body.slice(PREFIX.length)
        : body.replace(/^(?:\/|!)/, "");
      const rawMatch = rawLine.match(/^\s*\S+(?:\s+([\s\S]*))?$/);
      args.rawText = rawMatch ? rawMatch[1] || "" : "";
    }

    if (builtInNewCmds.includes(cmd) && !commands[cmd]) {
      const publicMode = data.publicMode === true;

      if (
        !["مدة", "penterest", "orders"].includes(cmd) &&
        !canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode })
      ) {
        stats.recordUnauthorized(cmd);
        return;
      }

      stats.recordCommand(cmd, senderID, event.threadID);

      if (cmd === "مدة") {
        const devDisplay =
          (developerIds.length ? developerIds : [config.DEV_ID]).filter(Boolean).join(", ") ||
          "غير محدد";

        const statusLines = [
          "𝗙𝗘𝗟𝗜𝗫 𝗦𝗧𝗔𝗧𝗨𝗦",
          `𝗨𝗣𝗧𝗜𝗠𝗘: ${formatUptime(Date.now() - startTime)}`,
          `𝗥𝗔𝗠: ${formatRamUsage()}`,
          `𝗡𝗢𝗗𝗘.𝗝𝗦: ${process.version}`,
          `𝗣𝗥𝗘𝗙𝗜𝗫: ${PREFIX}`,
          `𝗜𝗗 𝗕𝗢𝗧: ${BOT_ID || "غير متاح"}`,
          `𝗜𝗗 𝗗𝗘𝗩𝗘𝗟𝗢𝗣𝗘𝗥: ${devDisplay}`
        ];

        await sendMessageAsync(api, statusLines.join("\n"), event.threadID, event.messageID).catch(
          () => {}
        );
        return;
      }

      if (cmd === "appstate") {
        if (!isDeveloper) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للمطور فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const subAction = String(args[1] || "").trim().toLowerCase();
        const mode = String(args[2] || "").trim().toLowerCase();

        if (subAction === "تجديد") {
          if (["تشغيل", "on", "start"].includes(mode)) {
            const latestData = loadData();
            latestData.appstateAutoRenew = true;
            saveData(latestData);

            const renewResult = await renewAppStateCookies();
            startAppStateAutoRenew();

            const replyMsg = renewResult.ok
              ? `✅ تم تفعيل تجديد الكوكيز (appState) وتحديثها الآن (${renewResult.count} عنصر).`
              : `✅ تم تفعيل تجديد الكوكيز (appState) تلقائياً.\n⚠️ ملاحظة التحديث الفوري: ${renewResult.reason}`;

            await sendMessageAsync(api, replyMsg, event.threadID, event.messageID).catch(
              () => {}
            );
            return;
          }

          if (["ايقاف", "إيقاف", "off", "stop"].includes(mode)) {
            const latestData = loadData();
            latestData.appstateAutoRenew = false;
            saveData(latestData);
            stopAppStateAutoRenew();

            await sendMessageAsync(
              api,
              "🛑 تم إيقاف ميزة تجديد الكوكيز (appState).",
              event.threadID,
              event.messageID
            ).catch(() => {});
            return;
          }
        }

        await sendMessageAsync(
          api,
          `استخدم:\n${PREFIX}appstate تجديد تشغيل\n${PREFIX}appstate تجديد ايقاف`,
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "cockis") {
        if (!isDeveloper) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للمطور فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const extracted = await extractCurrentAppState();
        const cookieList =
          extracted.ok && Array.isArray(extracted.state)
            ? extracted.state
            : Array.isArray(appState)
            ? appState
            : [];

        const keySet = new Set(cookieList.map((item) => String(item?.key || "").toLowerCase()));
        const hasEssential = keySet.has("c_user") && (keySet.has("xs") || keySet.has("datr"));
        const autoRenewActive = Boolean(loadData().appstateAutoRenew);

        const reportLines = [
          "🍪 فحص حالة الكوكيز (AppState):",
          `• الحالة الحالية: ${
            hasEssential && reportedOnline ? "✅ جيدة وفعّالة حالياً" : "⚠️ تحتاج مراجعة أو تجديد"
          }`,
          `• عدد مفاتيح الكوكيز: ${cookieList.length}`,
          `• التجديد التلقائي: ${autoRenewActive ? "مفعل 🔄" : "متوقف 🛑"}`
        ];

        await sendMessageAsync(api, reportLines.join("\n"), event.threadID, event.messageID).catch(
          () => {}
        );
        return;
      }

      if (cmd === "addadminbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للمطور أو المالك فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const mentionFirst =
          event?.mentions && typeof event.mentions === "object"
            ? Object.keys(event.mentions)[0]
            : "";

        const targetId = String(
          args[1] || event?.messageReply?.senderID || mentionFirst || ""
        ).trim();

        if (!isValidSnowflakeOrId(targetId)) {
          await sendMessageAsync(
            api,
            "❌ اكتب ID الحساب أو ردّ على رسالة الشخص بالأمر addadminbot.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const latestData = loadData();
        latestData.admins = Array.isArray(latestData.admins)
          ? latestData.admins.map(String)
          : [];

        if (!latestData.admins.includes(targetId)) {
          latestData.admins.push(targetId);
          saveData(latestData);
        }

        await sendMessageAsync(
          api,
          `✅ تم إضافة (${targetId}) إلى أدمن البوت.`,
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "adminbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للمطور أو المالك فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const latestData = loadData();
        const adminList = Array.isArray(latestData.admins)
          ? [
              ...new Set(
                latestData.admins.map(String).filter((id) => isValidSnowflakeOrId(id))
              )
            ]
          : [];

        const arg1 = String(args[1] || "").trim();
        if (/^\d+$/.test(arg1)) {
          const idx = Number.parseInt(arg1, 10) - 1;
          if (idx < 0 || idx >= adminList.length) {
            await sendMessageAsync(
              api,
              "❌ رقم غير صحيح في قائمة الأدمن.",
              event.threadID,
              event.messageID
            ).catch(() => {});
            return;
          }

          const removedId = adminList[idx];
          latestData.admins = adminList.filter((_, i) => i !== idx);
          saveData(latestData);

          await sendMessageAsync(
            api,
            `🗑️ تم حذف (${removedId}) من قائمة أدمن البوت.`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        if (adminList.length === 0) {
          await sendMessageAsync(
            api,
            "📋 لا يوجد أدمن مضافون حالياً في البوت.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const listLines = [
          "🛡️ قائمة أدمن البوت:",
          ...adminList.map((id, i) => `${i + 1}. 🆔 ${id}`),
          "",
          "لحذف أدمن اكتب: adminbot [الرقم]"
        ];

        await sendMessageAsync(api, listLines.join("\n"), event.threadID, event.messageID).catch(
          () => {}
        );
        return;
      }

      if (cmd === "nickbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للمطور أو المالك فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const newNick = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!newNick) {
          await sendMessageAsync(
            api,
            "❌ اكتب الكنية المطلوبة بعد الأمر، مثال: nickbot FELIX BOT",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        config.BOT_NICK = newNick;
        config.NICK_GUARD_ENABLED = true;

        try {
          saveConfigPatch((latest) => {
            latest.BOT_NICK = newNick;
            latest.NICK_GUARD_ENABLED = true;
            latest.SESSIONS =
              latest.SESSIONS && typeof latest.SESSIONS === "object"
                ? latest.SESSIONS
                : {};
            latest.SESSIONS[SESSION_ID] = {
              ...(latest.SESSIONS[SESSION_ID] || {}),
              BOT_NICK: newNick,
              NICK_GUARD_ENABLED: true
            };
          });
        } catch {}

        try {
          const latestData = loadData();
          latestData.botNickProtection = newNick;
          saveData(latestData);
        } catch {}

        if (event.threadID) {
          try {
            await setNicknameCompat(newNick, event.threadID, BOT_ID);
          } catch {}
        }

        await checkBotNicknames().catch(() => {});

        await sendMessageAsync(
          api,
          `✅ تم حفظ كنية البوت (${newNick}) وتفعيل حمايتها.`,
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "orders") {
        const categories = [
          {
            name: "ترفيه",
            commands: [
              ["penterest", "يبحث في بنترست ويرسل حتى 5 صور حسب الكلمة المطلوبة."],
              ["يافليكس", "رد فوري من البوت للأدمن والمطور بعبارة (نعم ياربي)."]
            ]
          },
          {
            name: "إدارة القروبات والطلبات",
            commands: [
              [
                "groups",
                "يعرض القروبات وطلبات المراسلة ويتيح الإرسال، تغيير الاسم، فك الحماية، تغيير كنية عضو بالـ ID، وقبول الطلبات."
              ],
              ["nickbot", "يغيّر كنية البوت ويحميها في القروبات."],
              [
                "addlock",
                "تعويض فوري عند مغادرة/طرد عضو (on / off / status / list / clear / Group:ID / UID أو رابط)."
              ],
              ["devil", "إرسال متقطع بمدى ثواني مع حد 3 رسائل متتالية ثم 16 دقيقة وهروب."],
              ["طلبات صداقة", "عرض طلبات الصداقة وقبولها أو حذفها."]
            ]
          },
          {
            name: "الصلاحيات والجلسة",
            commands: [
              ["addadminbot", "يضيف أدمن للبوت عبر ID الحساب أو بالرد على رسالة."],
              ["adminbot", "يعرض قائمة الأدمن ويتيح حذف أي أدمن برقمه."],
              ["appstate", "يتحكم بتجديد الكوكيز (تشغيل / ايقاف)."],
              ["cockis", "يفحص حالة الكوكيز الحالية واستمراريتها."]
            ]
          },
          {
            name: "النظام",
            commands: [["مدة", "يعرض وقت التشغيل والذاكرة والنسخة والبادئة والمعرّفات."]]
          }
        ];

        const rawCategoryIndex = String(args[1] || "").trim();
        if (/^\d+$/.test(rawCategoryIndex)) {
          const catIndex = Number.parseInt(rawCategoryIndex, 10) - 1;
          const chosenCat = categories[catIndex];

          if (!chosenCat) {
            await sendMessageAsync(
              api,
              "❌ رقم الفئة غير موجود. اكتب orders لعرض الفئات.",
              event.threadID,
              event.messageID
            ).catch(() => {});
            return;
          }

          const detailLines = [
            `📂 فئة: ${chosenCat.name} (${chosenCat.commands.length} أوامر)`,
            "────────────────────",
            ...chosenCat.commands.map(
              ([cmdName, cmdDesc], i) => `${i + 1}. ${cmdName} — ${cmdDesc}`
            )
          ];

          await sendMessageAsync(
            api,
            detailLines.join("\n"),
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const categoryLines = [
          "📚 الفئات المتاحة:",
          ...categories.map(
            (cat, i) => `${cat.name} (${cat.commands.length} أوامر) ${i + 1}`
          ),
          "",
          "اكتب: orders [رقم الفئة] لعرض الأوامر مع شرحها."
        ];

        await sendMessageAsync(api, categoryLines.join("\n"), event.threadID, event.messageID).catch(
          () => {}
        );
        return;
      }

      if (cmd === "addlock") {
        await handleAddLockCommand({
          args,
          event,
          senderID,
          isDeveloper,
          isOwner,
          isAdmin
        });
        return;
      }

      if (cmd === "devil") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للإدارة والمطور فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const tid = String(event.threadID || "").trim();
        const rawDevil = String(args.rawText || args.slice(1).join(" ") || "").trim();

        if (!rawDevil || /^(off|ايقاف|إيقاف|stop)$/i.test(rawDevil)) {
          clearDevilSession(tid);
          await sendMessageAsync(
            api,
            "🛑 تم إيقاف أمر devil في هذه المحادثة.",
            tid,
            event.messageID
          ).catch(() => {});
          return;
        }

        const match = rawDevil.match(/^(.*?)\s+(\d+)(?:s|ث)?\s+(\d+)(?:s|ث)?$/i);
        const textToSend = String(match?.[1] || "").trim();
        const minSec = Number.parseInt(match?.[2] || "", 10);
        const maxSec = Number.parseInt(match?.[3] || "", 10);

        if (
          !match ||
          !textToSend ||
          !Number.isFinite(minSec) ||
          !Number.isFinite(maxSec) ||
          minSec <= 0 ||
          maxSec < minSec
        ) {
          await sendMessageAsync(
            api,
            "❌ الصيغة الصحيحة:\ndevil [النص] [ثواني أقل] [ثواني أكثر]\nمثال: devil مرحبا 20 30",
            tid,
            event.messageID
          ).catch(() => {});
          return;
        }

        startDevilLoop(tid, textToSend, minSec, maxSec);
        await sendMessageAsync(
          api,
          `😈 تم تشغيل وضع devil بنص (${textToSend}) بفاصل عشوائي بين ${minSec}s و ${maxSec}s.`,
          tid,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "طلبات") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendMessageAsync(
            api,
            "⛔ هذا الأمر مخصص للإدارة والمطور فقط.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const stateKey = `${senderID}:${eventThreadID}`;
        const subArgs = args.slice(1);
        const action = String(subArgs[0] || "").trim().toLowerCase();

        if (!action || ["قائمة", "list"].includes(action)) {
          const rawRequests = await fcaBridge.getFriendRequestsCompat();
          const normalized = (Array.isArray(rawRequests) ? rawRequests : [])
            .map((reqItem) => ({
              userID: String(reqItem?.userID || reqItem?.id || "").trim(),
              name: String(reqItem?.name || reqItem?.userID || "مستخدم").trim()
            }))
            .filter((item) => isValidSnowflakeOrId(item.userID));

          friendRequestStates.set(stateKey, { list: normalized, updatedAt: Date.now() });

          if (normalized.length === 0) {
            await sendMessageAsync(
              api,
              "📭 لا توجد طلبات صداقة معلّقة حالياً.",
              event.threadID,
              event.messageID
            ).catch(() => {});
            return;
          }

          const reqLines = [
            `👥 طلبات الصداقة (${normalized.length}):`,
            ...normalized.map((item, i) => `${i + 1}. ${item.name} (${item.userID})`),
            "",
            "• لقبول طلب: طلبات صداقة قبول [الرقم]",
            "• لحذف طلب: طلبات صداقة حذف [الرقم]"
          ];

          await sendMessageAsync(api, reqLines.join("\n"), event.threadID, event.messageID).catch(
            () => {}
          );
          return;
        }

        const currentReqState = friendRequestStates.get(stateKey);
        const targetIndex = Number.parseInt(String(subArgs[1] || ""), 10);

        if (
          !currentReqState?.list?.length ||
          !Number.isInteger(targetIndex) ||
          targetIndex < 1 ||
          targetIndex > currentReqState.list.length
        ) {
          await sendMessageAsync(
            api,
            "❌ اعرض القائمة أولاً واختر رقماً صحيحاً.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const chosenRequest = currentReqState.list[targetIndex - 1];

        if (["قبول", "accept"].includes(action)) {
          await fcaBridge.acceptFriendRequestCompat(chosenRequest.userID);
          currentReqState.list.splice(targetIndex - 1, 1);
          await sendMessageAsync(
            api,
            `✅ تم قبول طلب الصداقة من: ${chosenRequest.name} (${chosenRequest.userID})`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        if (["حذف", "رفض", "delete", "reject"].includes(action)) {
          await fcaBridge.deleteFriendRequestCompat(chosenRequest.userID);
          currentReqState.list.splice(targetIndex - 1, 1);
          await sendMessageAsync(
            api,
            `🗑️ تم حذف طلب الصداقة من: ${chosenRequest.name} (${chosenRequest.userID})`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        await sendMessageAsync(
          api,
          "استخدم:\n• طلبات صداقة قائمة\n• طلبات صداقة قبول [الرقم]\n• طلبات صداقة حذف [الرقم]",
          event.threadID,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "groups") {
        await handleGroupsCommand({
          args,
          event,
          senderID,
          PREFIX,
          isDeveloper,
          isOwner,
          isAdmin
        });
        return;
      }

      if (cmd === "penterest") {
        const searchQuery = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!searchQuery) {
          await sendMessageAsync(
            api,
            `🖼️ اكتب كلمة البحث بعد الأمر، مثال:\n${PREFIX}penterest anime wallpaper`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const images = await fetchPinterestImages(searchQuery, 5);
        if (images.length === 0) {
          await sendMessageAsync(
            api,
            `❌ لم أتمكن من جلب صور من Pinterest لكلمة: ${searchQuery}`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const tempFiles = [];
        const streamAttachments = [];

        try {
          for (let i = 0; i < images.length; i++) {
            const imgUrl = images[i];
            try {
              const resp = await fetch(imgUrl, { signal: AbortSignal.timeout(12000) });
              if (!resp.ok) {
                continue;
              }
              const buf = Buffer.from(await resp.arrayBuffer());
              if (buf.length === 0) {
                continue;
              }
              const ext = imgUrl.includes(".png")
                ? "png"
                : imgUrl.includes(".webp")
                ? "webp"
                : "jpg";
              const tempPath = path.join(os.tmpdir(), `felix-pin-${Date.now()}-${i}.${ext}`);
              fs.writeFileSync(tempPath, buf);
              tempFiles.push(tempPath);
              streamAttachments.push(fs.createReadStream(tempPath));
            } catch {}
          }

          if (streamAttachments.length > 0) {
            await sendMessageAsync(
              api,
              {
                body: `🖼️ نتائج Pinterest (${streamAttachments.length} صور) لـ: ${searchQuery}`,
                attachment: streamAttachments
              },
              event.threadID,
              event.messageID
            );
          } else {
            await sendMessageAsync(
              api,
              `🖼️ صور Pinterest لـ (${searchQuery}):\n${images.join("\n")}`,
              event.threadID,
              event.messageID
            );
          }
        } finally {
          for (const st of streamAttachments) {
            try {
              st.destroy();
            } catch {}
          }
          for (const fp of tempFiles) {
            try {
              fs.unlinkSync(fp);
            } catch {}
          }
        }
        return;
      }
    }

    // =======================================================================
    // CUSTOM COMMANDS & EXTERNAL COMMAND MODULES
    // =======================================================================

    const customCommands = readJsonSafe(CUSTOM_COMMANDS_FILE, {});
    const customCommand =
      customCommands && typeof customCommands === "object" && !Array.isArray(customCommands)
        ? customCommands[cmd]
        : null;

    const hasCustomCommand =
      !commands[cmd] &&
      customCommand &&
      customCommand.enabled === true &&
      (typeof customCommand.code === "string" || typeof customCommand.reply === "string");

    if (!commands[cmd] && !hasCustomCommand) {
      return;
    }

    stats.recordCommand(cmd, senderID, event.threadID);

    const publicMode = data.publicMode === true;
    if (!canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode })) {
      stats.recordUnauthorized(cmd);
      return;
    }

    try {
      if (typeof api.sendTypingIndicator === "function") {
        await api.sendTypingIndicator(String(event.threadID), true, {
          duration: 3000,
          autoStop: true
        });
      }
    } catch {}

    await new Promise((r) => setTimeout(r, 3000));

    try {
      if (hasCustomCommand) {
        if (typeof customCommand.code === "string" && customCommand.code.trim()) {
          const customFn = new Function(`return (${customCommand.code})`)();
          if (typeof customFn !== "function") {
            throw new Error("كود الأمر يجب أن يكون دالة JavaScript");
          }
          await customFn(
            api,
            event,
            args,
            startTime,
            loadData,
            saveData,
            automicTimers,
            config,
            hostingInfo,
            botSentMessages,
            BOT_ID
          );
        } else if (typeof customCommand.reply === "string") {
          api.sendMessage(customCommand.reply, event.threadID);
        }
      } else {
        const activeCustomNames = Object.keys(customCommands || {}).filter((name) => {
          const item = customCommands[name];
          return (
            !commands[name] &&
            item &&
            item.enabled === true &&
            (typeof item.code === "string" || typeof item.reply === "string")
          );
        });

        await commands[cmd](
          api,
          event,
          args,
          startTime,
          loadData,
          saveData,
          automicTimers,
          config,
          hostingInfo,
          botSentMessages,
          BOT_ID,
          Object.keys(commands),
          activeCustomNames,
          commands,
          { isDeveloper, isOwner, isAdmin }
        );
      }
    } catch (execErr) {
      stats.recordCommandError(cmd);
      console.log("خطأ:", execErr?.message || execErr);
    }
  });
});
