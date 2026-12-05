const fcaLogin = require("@dongdev/fca-unofficial");
const { getThreadInfoSafe, getThreadListSafe, isCoolingDown, installThreadOperationGuard } = require("./thread-info-guard");
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || ROOT);
fs.mkdirSync(DATA_DIR, { recursive: true });
const os = require("os");
const stats = require("./stats");
const { canExecuteCommand } = require("./command-access");
const { createMessageActivity } = require("./message-activity");
const installSendMessageCompat = require("./send-message-compat");

process.on("uncaughtException", (err) => console.log("خطأ:", err?.message || err));
process.on("unhandledRejection", (reason) => console.log("خطأ:", reason?.message || reason));

const savedConfig = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8")); }
  catch { return {}; }
})();
const SESSION_ID = String(process.env.FELIX_SESSION_ID || "1");
if (!/^[123]$/.test(SESSION_ID)) throw new Error("رقم الجلسة غير صالح");
const SESSION_SUFFIX = SESSION_ID === "1" ? "" : SESSION_ID;
const SESSION_FILE = path.join(DATA_DIR, "appState" + SESSION_SUFFIX + ".json");
const COOKIES_BACKUP_FILE = path.join(DATA_DIR, "cookies" + SESSION_SUFFIX + ".txt");
const DATA_FILE = path.join(DATA_DIR, "data" + SESSION_SUFFIX + ".json");
const STATUS_FILE = path.join(DATA_DIR, "bot-status" + SESSION_SUFFIX + ".json");
const CUSTOM_COMMANDS_FILE = path.join(DATA_DIR, "custom-commands" + SESSION_SUFFIX + ".json");
const sessionConfig = savedConfig.SESSIONS?.[SESSION_ID] || {};
const environmentDevIds = String(process.env.DEV_IDS || "")
  .split(",").map(value => value.trim()).filter(value => /^[0-9]{5,25}$/.test(value));

function getSessionDeveloperSettings(sourceConfig = {}) {
  const session = sourceConfig.SESSIONS?.[SESSION_ID] || {};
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

  const ids = [...new Set(rawIds.map(String)
    .map(value => value.trim())
    .filter(value => /^[0-9]{5,25}$/.test(value)))].slice(0, 50);

  const preferredId = String(
    session.DEV_ID ||
    (SESSION_ID === "1" ? sourceConfig.DEV_ID || process.env.DEV_ID || "" : "") ||
    ids[0] || ""
  ).trim();

  if (/^[0-9]{5,25}$/.test(preferredId) && !ids.includes(preferredId)) {
    ids.unshift(preferredId);
  }

  return {
    id: /^[0-9]{5,25}$/.test(preferredId) ? preferredId : (ids[0] || ""),
    ids
  };
}

const developerSettings = getSessionDeveloperSettings(savedConfig);
const DEV_ID = developerSettings.id;
const DEV_IDS = developerSettings.ids;

const DEFAULT_BOT_NAME = "FELIX";
const DEFAULT_DEV_NICK = "FELIX DEVELOPER";
const DEFAULT_DEV_NAME = "FELIX DEVELOPER";
const DEVELOPER_PROFILE_URL = "";

const config = {
  BOT_NAME: String(sessionConfig.BOT_NAME || savedConfig.BOT_NAME || DEFAULT_BOT_NAME),
  BOT_NICK: String(sessionConfig.BOT_NICK || savedConfig.BOT_NICK || DEFAULT_BOT_NAME),
  NICK_GUARD_ENABLED: (sessionConfig.NICK_GUARD_ENABLED ?? savedConfig.NICK_GUARD_ENABLED) !== false,
  DEV_ID,
  DEV_IDS,
  DEV_NICK: String(sessionConfig.DEV_NICK || (SESSION_ID === "1" ? savedConfig.DEV_NICK : "") || DEFAULT_DEV_NICK),
  DEV_NICK_GUARD_ENABLED: (
    sessionConfig.DEV_NICK_GUARD_ENABLED ??
    (SESSION_ID === "1" ? savedConfig.DEV_NICK_GUARD_ENABLED : undefined)
  ) !== false,
  DEV_NAME: String(sessionConfig.DEV_NAME || savedConfig.DEV_NAME || DEFAULT_DEV_NAME),
  DEV_PROFILE_URL: String(sessionConfig.DEV_PROFILE_URL || savedConfig.DEV_PROFILE_URL || DEVELOPER_PROFILE_URL)
};

const appState = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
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
      addLockEnabled: {}
    };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function saveConfigPatch(patchFn) {
  let latest = {};
  try {
    latest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8"));
  } catch {
    latest = {};
  }
  patchFn(latest);
  fs.writeFileSync(path.join(DATA_DIR, "config.json"), JSON.stringify(latest, null, 2));
}

// عند بدء تشغيل البوت تكون ميزة تجديد الكوكيز متوقفة دائماً
(() => {
  const initialData = loadData();
  if (initialData.appstateAutoRenew !== false) {
    initialData.appstateAutoRenew = false;
    saveData(initialData);
  }
})();

function formatUptime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}ي`);
  if (hours > 0) parts.push(`${hours}س`);
  if (minutes > 0) parts.push(`${minutes}د`);
  parts.push(`${seconds}ث`);
  return parts.join(" ");
}

function formatRamUsage() {
  const usedBytes = process.memoryUsage().rss;
  const usedMb = (usedBytes / (1024 * 1024)).toFixed(1);
  const totalMb = (os.totalmem() / (1024 * 1024)).toFixed(0);
  return `${usedMb} MB / ${totalMb} MB`;
}

async function fetchPinterestImages(query, limit = 5) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) return [];

  const urls = new Set();

  try {
    const sourceUrl = `/search/pins/?q=${encodeURIComponent(cleanQuery)}`;
    const resourceData = encodeURIComponent(JSON.stringify({
      options: {
        query: cleanQuery,
        scope: "pins",
        page_size: Math.max(limit * 4, 15)
      },
      context: {}
    }));
    const apiUrl = `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${resourceData}`;

    const res = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": `https://www.pinterest.com${sourceUrl}`
      },
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      const json = await res.json();
      const results = json?.resource_response?.data?.results;
      if (Array.isArray(results)) {
        for (const item of results) {
          const origUrl = item?.images?.orig?.url;
          const largeUrl = item?.images?.["736x"]?.url || item?.images?.["564x"]?.url;
          const chosen = origUrl || largeUrl;
          if (typeof chosen === "string" && /^https?:\/\//i.test(chosen)) {
            urls.add(chosen);
            if (urls.size >= limit) break;
          }
        }
      }
    }
  } catch {}

  if (urls.size < limit) {
    try {
      const searchPageUrl = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(cleanQuery)}`;
      const res = await fetch(searchPageUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        },
        signal: AbortSignal.timeout(12000)
      });

      if (res.ok) {
        const html = await res.text();
        const matches = html.match(/https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/[a-zA-Z0-9_/.-]+\.(?:jpg|jpeg|png|webp)/gi) || [];
        for (const match of matches) {
          const highRes = match.replace(/\/(?:736x|564x)\//, "/originals/");
          urls.add(highRes);
          if (urls.size >= limit) break;
        }
      }
    } catch {}
  }

  return [...urls].slice(0, limit);
}

const commands = {};
fs.readdirSync(path.join(ROOT, "commands")).sort().forEach(file => {
  if (!file.endsWith(".js")) return;
  const commandName = file.slice(0, -3);
  const handler = require(path.join(ROOT, "commands", file));
  commands[commandName] = handler;
  for (const alias of Array.isArray(handler.aliases) ? handler.aliases : []) {
    const aliasName = String(alias || "").trim().toLowerCase();
    if (!aliasName || Object.prototype.hasOwnProperty.call(commands, aliasName)) continue;
    Object.defineProperty(commands, aliasName, {
      value: handler,
      enumerable: false,
      configurable: true,
      writable: true
    });
  }
});

const events = {};
fs.readdirSync(path.join(ROOT, "events")).forEach(file => {
  if (file.endsWith(".js")) {
    events[file.replace(".js", "")] = require(path.join(ROOT, "events", file));
  }
});

const automicTimers = {};
const botSentMessages = {};
const startTime = Date.now();

let currentBotId = null;

function writeBotStatus(online) {
  try {
    fs.writeFileSync(STATUS_FILE, JSON.stringify({
      online,
      botId: currentBotId,
      startedAt: new Date(startTime).toISOString(),
      updatedAt: new Date().toISOString()
    }, null, 2));
  } catch (e) {
    console.log("تعذر تحديث حالة البوت:", e.message);
  }
}

process.on("exit", () => writeBotStatus(false));

function trackMsg(threadID, msgID) {
  if (!threadID || !msgID) return;
  if (!botSentMessages[threadID]) botSentMessages[threadID] = [];
  botSentMessages[threadID].push(msgID);
  if (botSentMessages[threadID].length > 60) botSentMessages[threadID].shift();
}

function sendMessageAsync(api, message, threadID, replyToMessageID) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(
      () => finish(new Error("انتهت مهلة إرسال الرسالة بعد 30 ثانية")),
      30000
    );

    function finish(error, info) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(info);
    }

    try {
      const result = api.sendMessage(
        message,
        String(threadID),
        replyToMessageID == null ? undefined : String(replyToMessageID)
      );
      Promise.resolve(result).then(
        info => finish(null, info),
        error => finish(error)
      );
    } catch (error) {
      finish(error);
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
    for (const fn of candidates) {
      if (typeof fn !== "function") continue;
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (err, res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          err ? reject(err) : resolve(res);
        };
        const timer = setTimeout(() => done(new Error("انتهت مهلة العملية.")), 25000);
        try {
          const res = fn(...argsList, done);
          if (res && typeof res.then === "function") res.then(r => done(null, r), done);
          else if (fn.length <= argsList.length) done(null, res);
        } catch (e) {
          done(e);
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
        api.addUserToGroup ? api.addUserToGroup.bind(api) : null,
        api.addUser ? api.addUser.bind(api) : null,
        api.gcmember ? (u, t, cb) => api.gcmember(t, u, cb) : null,
        namespaced?.threads?.addUser ? (u, t, cb) => namespaced.threads.addUser(t, u, cb) : null
      ],
      [uid, tid]
    );
  }

  async function removeUserCompat(userID, threadID) {
    const uid = String(userID || "").trim();
    const tid = String(threadID || "").trim();
    return invokeMethod(
      [
        api.removeUserFromGroup ? api.removeUserFromGroup.bind(api) : null,
        api.kickFromGroup ? api.kickFromGroup.bind(api) : null,
        namespaced?.threads?.removeUser ? (u, t, cb) => namespaced.threads.removeUser(t, u, cb) : null
      ],
      [uid, tid]
    );
  }

  async function unsendCompat(messageID) {
    const mid = String(messageID || "").trim();
    if (!mid) return false;
    try {
      await invokeMethod(
        [
          api.unsendMessage ? api.unsendMessage.bind(api) : null,
          api.deleteMessage ? api.deleteMessage.bind(api) : null,
          namespaced?.messages?.unsend ? namespaced.messages.unsend.bind(namespaced.messages) : null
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
      if (!item || typeof item !== "object") return;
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
      if (!/^[0-9]{5,25}$/.test(uid) || seenIds.has(uid)) return;
      seenIds.add(uid);
      const name = String(
        node.name ||
        node.userName ||
        node.fullName ||
        node.short_name ||
        item.name ||
        uid
      ).trim();
      collected.push({ userID: uid, name });
    }

    const listFn = [
      api.getFriendRequest ? api.getFriendRequest.bind(api) : null,
      api.getFriendRequests ? api.getFriendRequests.bind(api) : null,
      api.getPendingFriends ? api.getPendingFriends.bind(api) : null,
      namespaced?.friends?.getRequests ? namespaced.friends.getRequests.bind(namespaced.friends) : null,
      namespaced?.friends?.listRequests ? namespaced.friends.listRequests.bind(namespaced.friends) : null
    ].find(Boolean);

    if (listFn) {
      try {
        const res = await invokeMethod([listFn], []);
        const arr = Array.isArray(res)
          ? res
          : (Array.isArray(res?.requests) ? res.requests : (Array.isArray(res?.data) ? res.data : []));
        for (const row of arr) pushCandidate(row);
      } catch {}
    }

    if (!collected.length && typeof api.httpPost === "function") {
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
          const raw = await new Promise((resolve, reject) => {
            api.httpPost("https://www.facebook.com/api/graphql/", payload, (err, body) => {
              err ? reject(err) : resolve(body);
            });
          });
          const text = String(raw || "");
          const chunks = text.split("\n").map(line => line.trim()).filter(Boolean);
          for (const chunk of chunks) {
            try {
              const parsed = JSON.parse(chunk);
              const edges =
                parsed?.data?.viewer?.friend_requests?.edges ||
                parsed?.data?.viewer?.friending_possibilities?.edges ||
                [];
              for (const edge of edges) pushCandidate(edge);
            } catch {}
          }
          if (collected.length) break;
        } catch {}
      }
    }

    return collected;
  }

  async function acceptFriendRequestCompat(userID) {
    const uid = String(userID || "").trim();
    return invokeMethod(
      [
        api.acceptFriendRequest ? api.acceptFriendRequest.bind(api) : null,
        api.handleFriendRequest ? (u, cb) => api.handleFriendRequest(u, true, cb) : null
      ],
      [uid]
    );
  }

  async function deleteFriendRequestCompat(userID) {
    const uid = String(userID || "").trim();
    return invokeMethod(
      [
        api.deleteFriendRequest ? api.deleteFriendRequest.bind(api) : null,
        api.rejectFriendRequest ? api.rejectFriendRequest.bind(api) : null,
        api.handleFriendRequest ? (u, cb) => api.handleFriendRequest(u, false, cb) : null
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

fcaLogin({ appState }, { listenEvents: true, selfListen: false }, (err, api) => {
  if (err) {
    writeBotStatus(false);
    const loginErrorText = String(err?.message || err || "");
    if (/checkpoint|too many sessions|multiple sessions|session limit|login.?blocked|temporarily blocked|rate.?limit|http\s*429|\b429\b|\b368\b/i.test(loginErrorText)) {
      console.log("⛔ رفضت مكتبة FCA تسجيل الدخول أو طلب Facebook تحققًا/قيّد الجلسات. لم تتم أي محاولة دخول إضافية:", loginErrorText.slice(0, 240));
    } else {
      console.log("خطأ في تسجيل الدخول عبر @dongdev/fca-unofficial:", loginErrorText.slice(0, 240));
    }
    return;
  }

  const BOT_ID = api.getCurrentUserID();
  currentBotId = BOT_ID;

  const fcaBridge = createFlexibleFcaBridge(api);
  const botOwnMessageIds = new Set();
  const friendRequestStates = new Map();
  const devilSessions = new Map();

  const originalSendMessage = api.sendMessage.bind(api);
  api.sendMessage = function wrappedSendMessage(msg, tid, cb, replyId) {
    const wrapCallback = (sendErr, info) => {
      if (!sendErr && info?.messageID) {
        botOwnMessageIds.add(String(info.messageID));
        if (botOwnMessageIds.size > 500) {
          const firstKey = botOwnMessageIds.values().next().value;
          botOwnMessageIds.delete(firstKey);
        }
        const session = devilSessions.get(String(tid || ""));
        if (session && session.active && !session.awaitingLeave) {
          session.consecutiveBotMessages = (session.consecutiveBotMessages || 0) + 1;
          if (session.consecutiveBotMessages >= 3) {
            scheduleDevilEscape(String(tid));
          }
        }
      }
      if (typeof cb === "function") cb(sendErr, info);
    };

    if (typeof cb === "function") {
      return originalSendMessage(msg, tid, wrapCallback, replyId);
    }
    const res = originalSendMessage(msg, tid, wrapCallback, replyId);
    if (res && typeof res.then === "function") {
      return res.then(info => {
        if (info?.messageID) botOwnMessageIds.add(String(info.messageID));
        return info;
      });
    }
    return res;
  };

  async function reactCompat(emoji, messageID, threadID) {
    const mid = String(messageID || "").trim();
    const tid = String(threadID || "").trim();
    if (!mid) return;
    if (typeof api.setMessageReactionMqtt === "function") {
      await api.setMessageReactionMqtt(emoji, mid, tid);
      return;
    }
    if (typeof api.setMessageReaction === "function") {
      await new Promise((resolve, reject) => {
        const cb = (e, r) => (e ? reject(e) : resolve(r));
        const out = api.setMessageReaction(emoji, mid, tid, cb);
        if (out && typeof out.then === "function") out.then(resolve, reject);
        else if (api.setMessageReaction.length < 4) resolve(out);
      });
    }
  }

  // ===== نظام Devil (رسائل متقطعة + حد 3 رسائل متتالية + 16 دقيقة ثم هروب ومغادرة) =====
  function clearDevilSession(threadID) {
    const tid = String(threadID || "");
    const existing = devilSessions.get(tid);
    if (!existing) return;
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
    if (!session || !session.active || session.awaitingLeave) return;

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
      const cur = devilSessions.get(tid);
      if (!cur || !cur.active || cur.awaitingLeave) return;

      try {
        await sendMessageAsync(api, cur.text, tid);
      } catch {}

      const afterSend = devilSessions.get(tid);
      if (!afterSend || !afterSend.active || afterSend.awaitingLeave) return;

      const low = Math.min(afterSend.minSec, afterSend.maxSec);
      const high = Math.max(afterSend.minSec, afterSend.maxSec);
      const delaySec = low + Math.random() * Math.max(0.5, high - low);

      afterSend.nextTimer = setTimeout(tick, Math.round(delaySec * 1000));
    };

    tick();
  }

  // ===== نظام AddLock (إضافة فردية سريعة جداً عند توفر مكان + قائمة مفتوحة بدون حذف بعد الإضافة) =====
  const addLockRunning = new Set();

  function getSavedLockIds() {
    const d = loadData();
    const arr = Array.isArray(d.addLockIds) ? d.addLockIds : [];
    return [...new Set(arr.map(x => String(x || "").trim()).filter(id => /^[0-9]{5,25}$/.test(id)))];
  }

  function isAddLockEnabled(threadID) {
    const d = loadData();
    return Boolean(d?.addLockEnabled?.[String(threadID || "")] === true);
  }

  async function enforceAddLockInThread(threadID, leftUserId = "") {
    const tid = String(threadID || "").trim();
    if (!tid || !isAddLockEnabled(tid)) return;
    if (addLockRunning.has(tid) || isCoolingDown(api)) return;
    addLockRunning.add(tid);

    try {
      const queueIds = getSavedLockIds();
      if (!queueIds.length) return;

      let info = null;
      try {
        const infos = await getThreadInfoSafe(api, [tid]);
        info = infos && infos[tid];
      } catch {}

      const participantSet = new Set(
        Array.isArray(info?.participantIDs)
          ? info.participantIDs.map(id => String(id || "").trim())
          : (Array.isArray(info?.userInfo)
            ? info.userInfo.map(u => String(u?.id || u?.userID || "").trim())
            : [])
      );

      if (leftUserId) {
        participantSet.delete(String(leftUserId).trim());
      }

      // إضافة فردية متسلسلة (واحد تلو الآخر وليس دفعة متزامنة) لضمان أمان الحساب وسرعة الإضافة
      for (const candidateId of queueIds) {
        if (candidateId === String(BOT_ID)) continue;
        if (participantSet.has(candidateId)) continue;
        try {
          await fcaBridge.addUserCompat(candidateId, tid);
          participantSet.add(candidateId);
          await new Promise(r => setTimeout(r, 250));
        } catch {
          break;
        }
      }
    } finally {
      addLockRunning.delete(tid);
    }
  }

  setInterval(() => {
    if (isCoolingDown(api)) return;
    const d = loadData();
    const enabledMap = d?.addLockEnabled && typeof d.addLockEnabled === "object" ? d.addLockEnabled : {};
    for (const [tid, active] of Object.entries(enabledMap)) {
      if (active === true && tid) {
        enforceAddLockInThread(tid).catch(() => {});
      }
    }
  }, 2500);

  const threadTitleCache = new Map();
  const groupControlStates = new Map();

  async function resolveGroupTitle(threadID, eventObj) {
    const tid = String(threadID || "").trim();
    if (!tid) return "";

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
      const d = loadData();
      const knownGroup = Array.isArray(d?.botGroups)
        ? d.botGroups.find(g => g && String(g.id) === tid && g.name)
        : null;
      if (knownGroup?.name) {
        const name = String(knownGroup.name).trim();
        threadTitleCache.set(tid, { name, at: Date.now() });
        return name;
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
    const getter = typeof api.getAppState === "function"
      ? api.getAppState.bind(api)
      : (typeof api.getCookies === "function" ? api.getCookies.bind(api) : null);

    if (!getter) {
      return { ok: false, state: null, reason: "دالة استخراج الكوكيز غير متوفرة في الجلسة." };
    }

    try {
      const raw = await new Promise((resolve, reject) => {
        if (getter.length >= 1) {
          getter((e, res) => (e ? reject(e) : resolve(res)));
        } else {
          Promise.resolve(getter()).then(resolve, reject);
        }
      });
      if (!Array.isArray(raw) || !raw.length) {
        return { ok: false, state: null, reason: "قائمة الكوكيز فارغة أو غير صالحة." };
      }
      return { ok: true, state: raw, reason: "" };
    } catch (e) {
      return { ok: false, state: null, reason: e?.message || String(e) };
    }
  }

  let appStateRenewInterval = null;

  async function renewAppStateCookies() {
    const extracted = await extractCurrentAppState();
    if (!extracted.ok || !extracted.state) {
      return { ok: false, reason: extracted.reason || "تعذر استخراج الكوكيز." };
    }

    try {
      const freshState = extracted.state;
      fs.writeFileSync(SESSION_FILE, JSON.stringify(freshState, null, 2));

      const netscapeLines = [
        "# Netscape HTTP Cookie File",
        "# Generated by FELIX AppState Renewer",
        ...freshState
          .filter(c => c && c.key)
          .map(c => {
            const domain = String(c.domain || ".facebook.com");
            const flag = domain.startsWith(".") ? "TRUE" : "FALSE";
            const cookiePath = String(c.path || "/");
            const secure = c.secure ? "TRUE" : "FALSE";
            const expiry = Number(c.expirationDate) > 0
              ? Math.floor(Number(c.expirationDate))
              : Math.floor(Date.now() / 1000) + 86400 * 30;
            return `${domain}\t${flag}\t${cookiePath}\t${secure}\t${expiry}\t${c.key}\t${c.value ?? ""}`;
          })
      ];
      fs.writeFileSync(COOKIES_BACKUP_FILE, netscapeLines.join("\n") + "\n");

      return { ok: true, count: freshState.length };
    } catch (e) {
      return { ok: false, reason: e?.message || String(e) };
    }
  }

  function startAppStateAutoRenew() {
    if (appStateRenewInterval) clearInterval(appStateRenewInterval);
    appStateRenewInterval = setInterval(async () => {
      const current = loadData();
      if (!current.appstateAutoRenew) {
        stopAppStateAutoRenew();
        return;
      }
      const res = await renewAppStateCookies();
      if (res.ok) {
        console.log(`🔄 تم تجديد الكوكيز (appState) تلقائياً (${res.count} عنصر).`);
      } else {
        console.log(`⚠️ تعذر التجديد التلقائي للكوكيز: ${res.reason}`);
      }
    }, 15 * 60 * 1000);
  }

  function stopAppStateAutoRenew() {
    if (appStateRenewInterval) {
      clearInterval(appStateRenewInterval);
      appStateRenewInterval = null;
    }
  }

  async function setGroupNameCompat(newName, threadID) {
    const cleanName = String(newName || "").trim();
    const tid = String(threadID || "").trim();
    if (!cleanName || !tid) throw new Error("اسم القروب أو المعرّف غير صحيح.");

    const method = [api.gcname, api.setTitle, api.changeGroupName, api.setGroupName, api.setThreadName]
      .find(fn => typeof fn === "function");
    if (!method) throw new Error("دالة تغيير اسم القروب غير متاحة في FCA.");

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve(res);
      };
      const timer = setTimeout(() => done(new Error("انتهت مهلة تغيير اسم القروب.")), 25000);
      try {
        const result = method.call(api, cleanName, tid, (err, res) => done(err, res));
        if (result && typeof result.then === "function") result.then(r => done(null, r), done);
        else if (method.length < 3) done(null, result);
      } catch (e) {
        done(e);
      }
    });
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
          api, String(threadID), nickname, loadData, automicTimers, config, BOT_ID
        );
      }
    }
  }
  let reportedOnline = true;
  writeBotStatus(true);

  if (typeof api.on === "function") {
    const restrictedEvents = ["checkpoint", "checkpoint_282", "checkpoint_956", "loginBlocked", "sessionExpired", "account_inactive"];
    for (const eventName of restrictedEvents) {
      api.on(eventName, details => {
        reportedOnline = false;
        writeBotStatus(false);
        stopAppStateAutoRenew();
        console.log(`[FCA SESSION] ${eventName}:`, String(details?.message || details?.reason || details || "requires account review").slice(0, 220));
        for (const [timerKey, timerValue] of Object.entries(automicTimers)) {
          if (["felix-atomic", "felix-engines"].includes(timerValue?.kind) && typeof timerValue.stop === "function") {
            timerValue.stop();
            delete automicTimers[timerKey];
          }
        }
      });
    }
    api.on("rateLimit", details => {
      console.log("[FCA SESSION] Rate limit reported; FELIX request queue will apply cooldown.", String(details?.message || details || "").slice(0, 160));
    });
  }
  setInterval(() => writeBotStatus(reportedOnline), 5000);
  console.log("✅ يعمل | ID:", BOT_ID);

  installSendMessageCompat(api, trackMsg);

  const hostingInfo = { platform: os.platform(), arch: os.arch(), node: process.version };

  async function setNicknameCompat(nickname, threadID, userID) {
    const method = [api.nickname, api.changeNickname, api.setNickname]
      .find(fn => typeof fn === "function");
    if (!method) throw new Error("دالة تغيير الكنية غير متاحة في FCA");
    return new Promise((resolve, reject) => {
      let settled = false;
      let timeout = null;
      const done = error => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        if (error) reject(error);
        else resolve();
      };
      timeout = setTimeout(() => done(new Error("انتهت مهلة تغيير الكنية بعد 30 ثانية")), 30000);
      try {
        const result = method.call(api, nickname, String(threadID), String(userID), done);
        if (result && typeof result.then === "function") result.then(() => done(), done);
        else if (method.length < 4) done();
      } catch (error) {
        done(error);
      }
    });
  }

  let nicknameCheckRunning = false;
  let discoverGroupsRunning = false;

  async function discoverBotGroups() {
    if (discoverGroupsRunning) return false;
    discoverGroupsRunning = true;
    try {
      const data = loadData();
      data.botGroups = Array.isArray(data.botGroups) ? data.botGroups : [];
      const known = new Map(data.botGroups.map(g => [String(g.id), g]));
      let cursor = null;

      for (let page = 0; page < 25; page++) {
        const list = await getThreadListSafe(api, 100, cursor, ["INBOX", "ARCHIVED"]);
        if (!Array.isArray(list) || !list.length) break;

        for (const thread of list) {
          if (!thread || !thread.isGroup || !thread.threadID) continue;
          const id = String(thread.threadID);
          const name = thread.threadName || id;
          known.set(id, { id, name });
          threadTitleCache.set(id, { name, at: Date.now() });
        }

        if (list.length < 100) break;
        const next = Number(list[list.length - 1].timestamp);
        if (!Number.isSafeInteger(next) || next <= 0 || next === cursor) break;
        cursor = next;
      }

      data.botGroups = [...known.values()];
      data.groupsUpdatedAt = new Date().toISOString();
      saveData(data);
      console.log("تم تحديث قروبات البوت:", data.botGroups.length);
      return true;
    } catch (e) {
      console.log("تعذر اكتشاف القروبات:", e.message);
      return false;
    } finally {
      discoverGroupsRunning = false;
    }
  }

  async function checkBotNicknames() {
    if (nicknameCheckRunning) return;
    nicknameCheckRunning = true;

    try {
      let latest = {};
      try {
        latest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8"));
      } catch {}

      const latestSession = latest.SESSIONS?.[SESSION_ID] || {};
      const legacyConfig = SESSION_ID === "1" ? latest : {};

      config.BOT_NICK = String(latestSession.BOT_NICK || latest.BOT_NICK || config.BOT_NICK);
      config.DEV_NICK = String(latestSession.DEV_NICK || legacyConfig.DEV_NICK || config.DEV_NICK);
      config.NICK_GUARD_ENABLED = (latestSession.NICK_GUARD_ENABLED ?? latest.NICK_GUARD_ENABLED) !== false;
      config.DEV_NICK_GUARD_ENABLED = (
        latestSession.DEV_NICK_GUARD_ENABLED ??
        legacyConfig.DEV_NICK_GUARD_ENABLED
      ) !== false;

      const developerSettings = getSessionDeveloperSettings(latest);
      config.DEV_ID = developerSettings.id;
      config.DEV_IDS = developerSettings.ids;

      const targets = [
        ...(config.NICK_GUARD_ENABLED
          ? [{ id: String(BOT_ID), nickname: config.BOT_NICK, label: "البوت" }]
          : []),
        ...(config.DEV_NICK_GUARD_ENABLED
          ? config.DEV_IDS
              .filter(id => id !== String(BOT_ID))
              .map(id => ({ id, nickname: config.DEV_NICK, label: "المطور" }))
          : [])
      ].filter(target => target.nickname && target.nickname.trim());

      if (!targets.length) return;

      const data = loadData();
      const ids = [...new Set([
        ...(Array.isArray(data.botGroups)
          ? data.botGroups.map(g => g && g.id)
          : []),
        ...Object.keys(data.protected || {}),
        ...Object.keys(data.nicknameProtections || {})
      ].map(id => String(id || "")).filter(Boolean))];

      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        let infos;

        try {
          infos = await getThreadInfoSafe(api, batch);
        } catch (e) {
          console.log("تعذر فحص القروبات:", e.message);
          if (isCoolingDown(api)) break;
          continue;
        }

        for (const id of batch) {
          const info = infos && infos[id];
          if (!info) continue;

          const nicknames = info.nicknames || info.customNicknames || {};
          const groupNickname = loadData().nicknameProtections?.[id];
          for (const target of targets) {
            if (target.label === "المطور" && typeof groupNickname === "string" && groupNickname.trim()) {
              continue;
            }

            const current = nicknames[target.id] || "";
            if (current !== target.nickname) {
              try {
                await setNicknameCompat(target.nickname, id, target.id);
                console.log("تم استرجاع كنية " + target.label + " في:", id);
                await new Promise(resolve => setTimeout(resolve, 250));
              } catch (e) {
                console.log("تعذر استرجاع كنية " + target.label + ":", e.message);
              }
            }
          }
        }
      }
    } finally {
      nicknameCheckRunning = false;
    }
  }

  let groupNameCheckRunning = false;
  const groupNameLastAttempt = new Map();

  async function checkSavedGroupNames() {
    if (groupNameCheckRunning) return;
    groupNameCheckRunning = true;

    try {
      const data = loadData();
      const saved = data.savedGroupNames || {};
      const ids = Object.keys(saved).filter(id =>
        typeof saved[id] === "string" && saved[id].trim()
      );

      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        let infos;

        try {
          infos = await getThreadInfoSafe(api, batch);
        } catch (e) {
          if (isCoolingDown(api)) {
            console.log("[GROUP NAME GUARD] Cooldown active; remaining batches skipped.");
            break;
          }
          continue;
        }

        for (const id of batch) {
          const latest = loadData().savedGroupNames || {};
          const wanted = latest[id];
          if (typeof wanted !== "string" || !wanted.trim()) continue;

          const info = infos && infos[id];
          if (!info) continue;

          const current = info.threadName || info.name || "";
          if (current === wanted) continue;

          const now = Date.now();
          const last = groupNameLastAttempt.get(id) || 0;
          if (now - last < 30000) continue;

          groupNameLastAttempt.set(id, now);
          try {
            await setGroupNameCompat(wanted, id);
          } catch {}
        }
      }
    } catch (e) {
      console.log("خطأ في مراقبة أسماء المجموعات:", e.message);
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
    if (typeof api.setOptions === "function") api.setOptions({ listenEvents: true });
  } catch (eventOptionsError) {
    console.log("تعذر تفعيل أحداث المجموعة:", eventOptionsError?.message || eventOptionsError);
  }

  api.listenMqtt(async (err, event) => {
    if (err) {
      const errorText = String(err?.message || err || "");
      console.log("FELIX MQTT ERROR:", errorText);
      if (/checkpoint|logged.?out|login required|invalid app.?state|session.{0,20}(expired|invalid)|authentication|not authenticated|too many sessions|multiple sessions|session limit|rate.?limit|temporarily blocked|http\s*429|\b429\b|\b368\b|\b1545012\b/i.test(errorText)) {
        reportedOnline = false;
        writeBotStatus(false);
        stopAppStateAutoRenew();
        for (const [timerKey, timerValue] of Object.entries(automicTimers)) {
          if (["felix-atomic", "felix-engines"].includes(timerValue?.kind) && typeof timerValue.stop === "function") {
            timerValue.stop();
            delete automicTimers[timerKey];
          }
        }
        if (!sessionErrorLogged) {
          sessionErrorLogged = true;
          console.log("⚠️ يبدو أن جلسة الحساب انتهت أو رُفضت. لن أبدأ تسجيل دخول جديدًا تلقائيًا؛ افحص جلسة الحساب من تطبيق Facebook الرسمي قبل أي محاولة أخرى.");
        }
        const restrictionDetected = /checkpoint|too many sessions|multiple sessions|session limit|rate.?limit|temporarily blocked|http\s*429|\b429\b|\b368\b|\b1545012\b/i.test(errorText);
        if (restrictionDetected) {
          console.log("⛔ تم إيقاف إعادة تسجيل الدخول التلقائية احترامًا لتقييد الحساب. افحص حالة الحساب من تطبيق Facebook الرسمي قبل أي محاولة جديدة.");
          return;
        }
      }
      return;
    }
    if (!event) return;

    if (["account_inactive", "stop_listen"].includes(String(event.type || ""))) {
      reportedOnline = false;
      writeBotStatus(false);
      stopAppStateAutoRenew();
      console.log("[FCA SESSION] Listener stopped or account inactive:", String(event.reason || event.error?.message || event.error || event.type).slice(0, 220));
      for (const [timerKey, timerValue] of Object.entries(automicTimers)) {
        if (["felix-atomic", "felix-engines"].includes(timerValue?.kind) && typeof timerValue.stop === "function") {
          timerValue.stop();
          delete automicTimers[timerKey];
        }
      }
      return;
    }

    reportedOnline = true;
    sessionErrorLogged = false;

    try { stats.recordMessage(event); }
    catch (e) { console.log("خطأ في تسجيل الإحصائيات:", e.message); }

    // حذف رسالة البوت عند التفاعل عليها بـ 🪽
    const isReactionEvent = ["message_reaction", "messageReactionAdd"].includes(String(event.type || ""));
    if (isReactionEvent) {
      const reactionEmoji = String(event.reaction || event.logMessageData?.reaction || "").trim();
      const targetMsgId = String(event.messageID || "").trim();
      const reactorId = String(event.userID || event.senderID || "").trim();
      if (reactionEmoji === "🪽" && targetMsgId && reactorId !== String(BOT_ID)) {
        const isBotMsg = botOwnMessageIds.has(targetMsgId) ||
          (Array.isArray(botSentMessages[String(event.threadID || "")]) &&
            botSentMessages[String(event.threadID || "")].includes(targetMsgId));
        if (isBotMsg) {
          await fcaBridge.unsendCompat(targetMsgId);
          botOwnMessageIds.delete(targetMsgId);
        }
      }
      return;
    }

    const eventThreadID = String(event.threadID || "");
    if (eventThreadID) {
      const currentData = loadData();
      if (currentData.mutedGroups?.[eventThreadID] === true) return;
    }

    if (event.logMessageType === "log:unsubscribe" && eventThreadID) {
      const leftId = String(
        event.logMessageData?.leftParticipantFbId ||
        event.logMessageData?.leftParticipantId ||
        event.participantID ||
        ""
      ).trim();
      enforceAddLockInThread(eventThreadID, leftId).catch(() => {});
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
    const botWasAdded = event.logMessageType === "log:subscribe" &&
      Array.isArray(addedParticipants) &&
      addedParticipants.some(person => String(
        person?.userFbId ?? person?.userID ?? person?.id ?? ""
      ) === String(BOT_ID));

    if (botWasAdded) {
      try {
        if (typeof events.join === "function") {
          events.join(api, event, config, loadData, saveData, automicTimers, BOT_ID, startTime);
        }
      } catch (eventError) {
        console.log("FELIX JOIN HANDLER ERROR:", eventError?.message || eventError);
      }
    } else {
      for (const e in events) {
        try {
          events[e](api, event, config, loadData, saveData, automicTimers, BOT_ID, startTime);
        } catch (eventError) {
          console.log(
            `FELIX EVENT HANDLER ERROR [${e}]:`,
            eventError?.message || eventError
          );
        }
      }
    }

    if (["message", "message_reply"].includes(event.type)) {
      try {
        await messageActivity.record(event, (threadID, messageEvent) => {
          const sender = String(messageEvent.senderID || "");
          if (!sender || sender === String(BOT_ID)) return false;
          if (messageEvent.isGroup === false) return false;
          return threadID !== sender;
        });
      } catch (activityError) {
        console.log("خطأ في عداد رسائل المجموعة:", activityError?.message || activityError);
      }
    }

    if (!event.body || !["message", "message_reply"].includes(event.type)) return;

    const data = loadData() || {};
    const PREFIX = data.prefix || "/";
    let body = String(event.body).trim();
    const senderID = String(event.senderID || "");

    const replyTexts = Array.isArray(data.autoReplyMessages) ? data.autoReplyMessages.filter(value => typeof value === "string" && value.trim()) : [];
    if (
      senderID !== String(BOT_ID) &&
      data.autoReplyEnabled?.[String(event.threadID)] === true &&
      replyTexts.length
    ) {
      const selectedReply = replyTexts[Math.floor(Math.random() * replyTexts.length)];
      try {
        await sendMessageAsync(api, selectedReply, event.threadID, event.messageID);
      } catch (autoReplyError) {
        console.log("FELIX AUTO-REPLY ERROR:", autoReplyError?.message || autoReplyError);
      }
    }

    let liveConfig = {};
    try {
      liveConfig = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8")
      );
    } catch {
      liveConfig = config;
    }

    const developerIds = getSessionDeveloperSettings(liveConfig).ids;
    const isDeveloper = developerIds.includes(senderID);
    const owners = [...new Set([...developerIds, ...(Array.isArray(data.owners) ? data.owners : []).map(String)])];
    const isOwner = isDeveloper || owners.includes(senderID);
    const admins = [...new Set([...owners, ...(Array.isArray(data.admins) ? data.admins : []).map(String)])];
    const isAdmin = isOwner || admins.includes(senderID);

    // الرد عند قول: يافليكس (مقتصر على المطور والمالك والأدمن المضافين عبر addadminbot)
    if (senderID !== String(BOT_ID) && isAdmin && /^(?:\/|!)?يافليكس$/i.test(body)) {
      try {
        await sendMessageAsync(api, "نعم ياربي", event.threadID, event.messageID);
      } catch (e) {
        console.log("تعذر الرد على يافليكس:", e.message);
      }
      return;
    }

    // رسائل المطور الخاصة
    const developerIdsForReactions = new Set(
      [...(Array.isArray(config.DEV_IDS) ? config.DEV_IDS : []), config.DEV_ID]
        .filter(Boolean)
        .map(String)
    );

    if (developerIdsForReactions.has(senderID)) {
      if (body === "._.") {
        try {
          await sendMessageAsync(
            api,
            "نحبك يا خالقي",
            event.threadID
          );
        } catch (e) {
          console.log("تعذر إرسال رسالة المطور:", e.message);
        }
        return;
      }

      if (body === "مح") {
        try {
          if (!event.messageID) {
            console.log("تعذر التفاعل: معرّف الرسالة غير موجود.");
            return;
          }

          if (typeof api.setMessageReactionMqtt !== "function") {
            console.log("دالة التفاعل غير متاحة في API.");
            return;
          }

          await api.setMessageReactionMqtt(
            "❤️",
            String(event.messageID),
            String(event.threadID)
          );
        } catch (e) {
          console.log("تعذر وضع تفاعل المطور:", e.message);
        }
        return;
      }
    }

    // استجابة البوت للأدمن/المالك/المطور عند بدء الرسالة باسم المجموعة متبوعاً بالأمر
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
        const afterGroupTitle = body
          .replace(/\s+/g, " ")
          .trim()
          .slice(groupTitle.replace(/\s+/g, " ").trim().length)
          .trim();

        if (afterGroupTitle) {
          body = afterGroupTitle.startsWith(PREFIX)
            ? afterGroupTitle
            : `${PREFIX}${afterGroupTitle}`;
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
    const builtInNewRegex = new RegExp(`^(?:\\/|!)?(?:طلبات\\s+صداقة|${builtInNewCmds.join("|")})(\\s|$)`, "i");

    let cmd = null, args = [];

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

    if (!args.rawText && args.rawText !== "") {
      const rawCommandLine = body.startsWith(PREFIX)
        ? body.slice(PREFIX.length)
        : body.replace(/^(?:\/|!)/, "");
      const rawCommandMatch = rawCommandLine.match(/^\s*\S+(?:\s+([\s\S]*))?$/);
      args.rawText = rawCommandMatch ? (rawCommandMatch[1] || "") : "";
    }

    if (!cmd) return;

    // ===== الأوامر المدمجة الجديدة =====
    if (builtInNewCmds.includes(cmd) && !commands[cmd]) {
      const publicMode = data.publicMode === true;
      if (!["مدة", "penterest", "orders"].includes(cmd) && !canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode })) {
        stats.recordUnauthorized(cmd);
        return;
      }

      stats.recordCommand(cmd, senderID, event.threadID);

      if (cmd === "مدة") {
        const devDisplay = (developerIds.length ? developerIds : [config.DEV_ID]).filter(Boolean).join(", ") || "غير محدد";
        const statusMessage = [
          "𝗙𝗘𝗟𝗜𝗫 𝗦𝗧𝗔𝗧𝗨𝗦",
          `𝗨𝗣𝗧𝗜𝗠𝗘: ${formatUptime(Date.now() - startTime)}`,
          `𝗥𝗔𝗠: ${formatRamUsage()}`,
          `𝗡𝗢𝗗𝗘.𝗝𝗦: ${process.version}`,
          `𝗣𝗥𝗘𝗙𝗜𝗫: ${PREFIX}`,
          `𝗜𝗗 𝗕𝗢𝗧: ${BOT_ID || "غير متاح"}`,
          `𝗜𝗗 𝗗𝗘𝗩𝗘𝗟𝗢𝗣𝗘𝗥: ${devDisplay}`
        ].join("\n");

        await sendMessageAsync(api, statusMessage, event.threadID, event.messageID).catch(() => {});
        return;
      }

      if (cmd === "appstate") {
        if (!isDeveloper) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const subAction = String(args[1] || "").trim().toLowerCase();
        if (subAction === "تجديد") {
          const mode = String(args[2] || "").trim().toLowerCase();
          if (["تشغيل", "on", "start"].includes(mode)) {
            const latestData = loadData();
            latestData.appstateAutoRenew = true;
            saveData(latestData);
            const firstRenew = await renewAppStateCookies();
            startAppStateAutoRenew();
            const extraNote = firstRenew.ok
              ? `✅ تم تفعيل تجديد الكوكيز (appState) وتحديثها الآن (${firstRenew.count} عنصر).`
              : `✅ تم تفعيل تجديد الكوكيز (appState) تلقائياً.\n⚠️ ملاحظة التحديث الفوري: ${firstRenew.reason}`;
            await sendMessageAsync(api, extraNote, event.threadID, event.messageID).catch(() => {});
            return;
          }

          if (["ايقاف", "إيقاف", "off", "stop"].includes(mode)) {
            const latestData = loadData();
            latestData.appstateAutoRenew = false;
            saveData(latestData);
            stopAppStateAutoRenew();
            await sendMessageAsync(api, "🛑 تم إيقاف ميزة تجديد الكوكيز (appState) وستبقى متوقفة عند إعادة التشغيل.", event.threadID, event.messageID).catch(() => {});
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
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const extracted = await extractCurrentAppState();
        const cookieList = extracted.ok && Array.isArray(extracted.state)
          ? extracted.state
          : (Array.isArray(appState) ? appState : []);
        const keys = new Set(cookieList.map(c => String(c?.key || "").toLowerCase()));
        const hasEssential = keys.has("c_user") && (keys.has("xs") || keys.has("datr"));
        const autoRenewOn = Boolean(loadData().appstateAutoRenew);

        const report = [
          "🍪 فحص حالة الكوكيز (AppState):",
          `• الحالة الحالية: ${hasEssential && reportedOnline ? "✅ جيدة وفعّالة حالياً" : "⚠️ تحتاج مراجعة أو تجديد"}`,
          `• عدد مفاتيح الكوكيز: ${cookieList.length}`,
          `• التجديد التلقائي: ${autoRenewOn ? "مفعل 🔄" : "متوقف 🛑"}`,
          `• الاستمرارية المتوقعة: ${hasEssential ? "قد تدوم لفترة جيدة مع التجديد، لكن عمرها النهائي يعتمد على سياسة فيسبوك وحالة الحساب." : "قد تنتهي سريعاً؛ يُنصح بتحديث appState من حساب سليم."}`
        ].join("\n");

        await sendMessageAsync(api, report, event.threadID, event.messageID).catch(() => {});
        return;
      }

      if (cmd === "addadminbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للمطور أو المالك فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        let targetId = String(args[1] || "").trim();
        if (!targetId && event?.messageReply?.senderID) {
          targetId = String(event.messageReply.senderID).trim();
        }
        if (!targetId && event?.mentions && typeof event.mentions === "object") {
          const mentionKeys = Object.keys(event.mentions);
          if (mentionKeys.length) targetId = String(mentionKeys[0]).trim();
        }

        if (!/^[0-9]{5,25}$/.test(targetId)) {
          await sendMessageAsync(
            api,
            "❌ اكتب ID الحساب أو ردّ على رسالة الشخص بالأمر addadminbot.",
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const latestData = loadData();
        latestData.admins = Array.isArray(latestData.admins) ? latestData.admins.map(String) : [];
        if (!latestData.admins.includes(targetId)) {
          latestData.admins.push(targetId);
          saveData(latestData);
        }

        await sendMessageAsync(api, `✅ تم إضافة (${targetId}) إلى أدمن البوت.`, event.threadID, event.messageID).catch(() => {});
        return;
      }

      if (cmd === "adminbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للمطور أو المالك فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const latestData = loadData();
        const adminList = Array.isArray(latestData.admins)
          ? [...new Set(latestData.admins.map(String).filter(id => /^[0-9]{5,25}$/.test(id)))]
          : [];

        const arg1 = String(args[1] || "").trim();
        if (/^\d+$/.test(arg1)) {
          const idx = Number.parseInt(arg1, 10) - 1;
          if (idx < 0 || idx >= adminList.length) {
            await sendMessageAsync(api, "❌ رقم غير صحيح في قائمة الأدمن.", event.threadID, event.messageID).catch(() => {});
            return;
          }
          const removedId = adminList[idx];
          latestData.admins = adminList.filter((_, i) => i !== idx);
          saveData(latestData);
          await sendMessageAsync(api, `🗑️ تم حذف (${removedId}) من قائمة أدمن البوت.`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        if (!adminList.length) {
          await sendMessageAsync(api, "📋 لا يوجد أدمن مضافون حالياً في البوت.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const lines = [
          "🛡️ قائمة أدمن البوت:",
          ...adminList.map((id, i) => `${i + 1}. 🆔 ${id}`),
          "",
          "لحذف أدمن اكتب: adminbot [الرقم]"
        ];
        await sendMessageAsync(api, lines.join("\n"), event.threadID, event.messageID).catch(() => {});
        return;
      }

      if (cmd === "nickbot") {
        if (!isDeveloper && !isOwner) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للمطور أو المالك فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const newNick = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!newNick) {
          await sendMessageAsync(api, "❌ اكتب الكنية المطلوبة بعد الأمر، مثال: nickbot FELIX BOT", event.threadID, event.messageID).catch(() => {});
          return;
        }

        config.BOT_NICK = newNick;
        config.NICK_GUARD_ENABLED = true;

        try {
          saveConfigPatch((latest) => {
            latest.BOT_NICK = newNick;
            latest.NICK_GUARD_ENABLED = true;
            latest.SESSIONS = latest.SESSIONS && typeof latest.SESSIONS === "object" ? latest.SESSIONS : {};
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

        const targetThread = String(event.threadID || "");
        let appliedNow = false;
        if (targetThread) {
          try {
            await setNicknameCompat(newNick, targetThread, BOT_ID);
            appliedNow = true;
          } catch {}
        }

        await checkBotNicknames().catch(() => {});
        await sendMessageAsync(
          api,
          appliedNow
            ? `✅ تم تغيير كنية البوت إلى (${newNick}) وتفعيل حمايتها.`
            : `✅ تم حفظ كنية البوت (${newNick}) وتفعيل حمايتها وسيتم تطبيقها في القروبات.`,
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
              { cmd: "penterest", desc: "يبحث في بنترست ويرسل حتى 5 صور حسب الكلمة المطلوبة." },
              { cmd: "يافليكس", desc: "رد فوري من البوت للأدمن والمطور بعبارة (نعم ياربي)." }
            ]
          },
          {
            name: "إدارة القروبات والطلبات",
            commands: [
              { cmd: "groups", desc: "يعرض القروبات وطلبات المراسلة ويتيح الإرسال، تغيير الاسم، فك الحماية، تغيير كنية عضو بالـ ID، وقبول الطلبات بالرد (هلن 🪽)." },
              { cmd: "nickbot", desc: "يغيّر كنية البوت ويحميها في القروبات." },
              { cmd: "addlock", desc: "غلق الإضافة الفردية السريعة وحفظ الآيديات (on / off / menu / [ID] أو الرقم للحذف)." },
              { cmd: "devil", desc: "إرسال متقطع بمدى ثواني مع حد 3 رسائل متتالية ثم 16 دقيقة وهروب." },
              { cmd: "طلبات صداقة", desc: "عرض طلبات الصداقة وقبولها أو حذفها." }
            ]
          },
          {
            name: "الصلاحيات والجلسة",
            commands: [
              { cmd: "addadminbot", desc: "يضيف أدمن للبوت عبر ID الحساب أو بالرد على رسالة." },
              { cmd: "adminbot", desc: "يعرض قائمة الأدمن ويتيح حذف أي أدمن برقمه." },
              { cmd: "appstate", desc: "يتحكم بتجديد الكوكيز (تشغيل / ايقاف)." },
              { cmd: "cockis", desc: "يفحص حالة الكوكيز الحالية واستمراريتها." }
            ]
          },
          {
            name: "النظام",
            commands: [
              { cmd: "مدة", desc: "يعرض وقت التشغيل والذاكرة والنسخة والبادئة والمعرّفات." }
            ]
          }
        ];

        const rawArg = String(args[1] || "").trim();
        if (/^\d+$/.test(rawArg)) {
          const catIndex = Number.parseInt(rawArg, 10) - 1;
          const chosenCat = categories[catIndex];
          if (!chosenCat) {
            await sendMessageAsync(api, "❌ رقم الفئة غير موجود. اكتب orders لعرض الفئات.", event.threadID, event.messageID).catch(() => {});
            return;
          }
          const detailLines = [
            `📂 فئة: ${chosenCat.name} (${chosenCat.commands.length} أوامر)`,
            "────────────────────",
            ...chosenCat.commands.map((item, idx) => `${idx + 1}. ${item.cmd} — ${item.desc}`)
          ];
          await sendMessageAsync(api, detailLines.join("\n"), event.threadID, event.messageID).catch(() => {});
          return;
        }

        const listLines = [
          "📚 الفئات المتاحة:",
          ...categories.map((cat, idx) => `${cat.name} (${cat.commands.length} أوامر) ${idx + 1}`),
          "",
          "اكتب: orders [رقم الفئة] لعرض الأوامر مع شرحها."
        ];
        await sendMessageAsync(api, listLines.join("\n"), event.threadID, event.messageID).catch(() => {});
        return;
      }

      if (cmd === "addlock") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للإدارة والمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const sub = String(args[1] || "").trim().toLowerCase();
        const tid = String(event.threadID || "").trim();

        if (sub === "on") {
          const d = loadData();
          d.addLockEnabled = d.addLockEnabled && typeof d.addLockEnabled === "object" ? d.addLockEnabled : {};
          d.addLockEnabled[tid] = true;
          saveData(d);
          await reactCompat("✅", event.messageID, tid).catch(() => {});
          enforceAddLockInThread(tid).catch(() => {});
          return;
        }

        if (["off", "ايقاف", "إيقاف"].includes(sub)) {
          const d = loadData();
          d.addLockEnabled = d.addLockEnabled && typeof d.addLockEnabled === "object" ? d.addLockEnabled : {};
          d.addLockEnabled[tid] = false;
          saveData(d);
          await reactCompat("❌", event.messageID, tid).catch(() => {});
          return;
        }

        if (["menu", "قائمة", "list"].includes(sub)) {
          const savedIds = getSavedLockIds();
          const activeNow = isAddLockEnabled(tid);
          const lines = [
            `🔒 حالة قفل الإضافة هنا: ${activeNow ? "مفعّل ✅" : "متوقف ❌"}`,
            `📌 الآيديات المحفوظة (${savedIds.length}):`,
            ...(savedIds.length ? savedIds.map((id, i) => `${i + 1}. 🆔 ${id}`) : ["لا توجد آيديات محفوظة."])
          ];
          await sendMessageAsync(api, lines.join("\n"), tid, event.messageID).catch(() => {});
          return;
        }

        let candidateId = sub;
        if (!candidateId && event?.messageReply?.senderID) {
          candidateId = String(event.messageReply.senderID).trim();
        }

        if (/^\d+$/.test(candidateId) && candidateId.length <= 3) {
          const current = getSavedLockIds();
          const idx = Number.parseInt(candidateId, 10) - 1;
          if (idx >= 0 && idx < current.length) {
            const removedId = current[idx];
            const nextIds = current.filter((_, i) => i !== idx);
            const d = loadData();
            d.addLockIds = nextIds;
            saveData(d);
            await sendMessageAsync(
              api,
              `🗑️ تم حذف الآيدي (${removedId}) من قائمة الإضافة (المتبقي: ${nextIds.length}).`,
              tid,
              event.messageID
            ).catch(() => {});
            return;
          }
        }

        if (/^[0-9]{5,25}$/.test(candidateId)) {
          const d = loadData();
          const current = getSavedLockIds();

          if (current.includes(candidateId)) {
            const nextIds = current.filter(id => id !== candidateId);
            d.addLockIds = nextIds;
            saveData(d);
            await sendMessageAsync(
              api,
              `🗑️ تم حذف الآيدي (${candidateId}) من قائمة الإضافة (المتبقي: ${nextIds.length}).`,
              tid,
              event.messageID
            ).catch(() => {});
            return;
          }

          current.push(candidateId);
          d.addLockIds = current;
          saveData(d);
          await sendMessageAsync(
            api,
            `✅ تم حفظ الآيدي (${candidateId}) في قائمة الإضافة (الإجمالي: ${current.length}).`,
            tid,
            event.messageID
          ).catch(() => {});
          return;
        }

        await sendMessageAsync(
          api,
          "استخدم:\n• addlock on\n• addlock off\n• addlock menu\n• addlock [ID]\n• addlock [الرقم في القائمة للحذف]",
          tid,
          event.messageID
        ).catch(() => {});
        return;
      }

      if (cmd === "devil") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للإدارة والمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const tid = String(event.threadID || "").trim();
        const rawDevil = String(args.rawText || args.slice(1).join(" ") || "").trim();

        if (!rawDevil || /^(off|ايقاف|إيقاف|stop)$/i.test(rawDevil)) {
          clearDevilSession(tid);
          await sendMessageAsync(api, "🛑 تم إيقاف أمر devil في هذه المحادثة.", tid, event.messageID).catch(() => {});
          return;
        }

        const match = rawDevil.match(/^(.*?)\s+(\d+)(?:s|ث)?\s+(\d+)(?:s|ث)?$/i);
        if (!match) {
          await sendMessageAsync(
            api,
            "❌ الصيغة الصحيحة:\ndevil [النص] [ثواني أقل] [ثواني أكثر]\nمثال: devil مرحبا 20 30",
            tid,
            event.messageID
          ).catch(() => {});
          return;
        }

        const textToSend = String(match[1] || "").trim();
        const minSec = Number.parseInt(match[2], 10);
        const maxSec = Number.parseInt(match[3], 10);

        if (!textToSend || !Number.isFinite(minSec) || !Number.isFinite(maxSec) || minSec <= 0 || maxSec < minSec) {
          await sendMessageAsync(api, "❌ تأكد من كتابة النص وقيم الثواني بشكل صحيح.", tid, event.messageID).catch(() => {});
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
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للإدارة والمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const reqKey = `${senderID}:${String(event.threadID)}`;
        const subArgs = args.slice(1);
        const action = String(subArgs[0] || "").trim().toLowerCase();

        if (!action || ["قائمة", "list"].includes(action)) {
          const requests = await fcaBridge.getFriendRequestsCompat();
          const normalized = (Array.isArray(requests) ? requests : [])
            .map((r, idx) => ({
              index: idx + 1,
              userID: String(r?.userID || r?.id || r?.node?.id || "").trim(),
              name: String(r?.name || r?.userName || r?.node?.name || r?.userID || r?.id || "مستخدم").trim()
            }))
            .filter(x => /^[0-9]{5,25}$/.test(x.userID));

          friendRequestStates.set(reqKey, { list: normalized, updatedAt: Date.now() });

          if (!normalized.length) {
            await sendMessageAsync(api, "📭 لا توجد طلبات صداقة معلّقة حالياً.", event.threadID, event.messageID).catch(() => {});
            return;
          }

          const lines = [
            `👥 طلبات الصداقة (${normalized.length}):`,
            ...normalized.map((item, i) => `${i + 1}. ${item.name} (${item.userID})`),
            "",
            "• لقبول طلب: طلبات صداقة قبول [الرقم]",
            "• لحذف طلب: طلبات صداقة حذف [الرقم]"
          ];
          await sendMessageAsync(api, lines.join("\n"), event.threadID, event.messageID).catch(() => {});
          return;
        }

        const state = friendRequestStates.get(reqKey);
        const numArg = Number.parseInt(String(subArgs[1] || ""), 10);

        if (["قبول", "accept"].includes(action)) {
          if (!state?.list?.length || !Number.isInteger(numArg) || numArg < 1 || numArg > state.list.length) {
            await sendMessageAsync(api, "❌ اعرض القائمة أولاً واختر رقماً صحيحاً: طلبات صداقة قبول [الرقم]", event.threadID, event.messageID).catch(() => {});
            return;
          }
          const targetReq = state.list[numArg - 1];
          await fcaBridge.acceptFriendRequestCompat(targetReq.userID);
          state.list.splice(numArg - 1, 1);
          await sendMessageAsync(api, `✅ تم قبول طلب الصداقة من: ${targetReq.name} (${targetReq.userID})`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        if (["حذف", "رفض", "delete", "reject"].includes(action)) {
          if (!state?.list?.length || !Number.isInteger(numArg) || numArg < 1 || numArg > state.list.length) {
            await sendMessageAsync(api, "❌ اعرض القائمة أولاً واختر رقماً صحيحاً: طلبات صداقة حذف [الرقم]", event.threadID, event.messageID).catch(() => {});
            return;
          }
          const targetReq = state.list[numArg - 1];
          await fcaBridge.deleteFriendRequestCompat(targetReq.userID);
          state.list.splice(numArg - 1, 1);
          await sendMessageAsync(api, `🗑️ تم حذف طلب الصداقة من: ${targetReq.name} (${targetReq.userID})`, event.threadID, event.messageID).catch(() => {});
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
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendMessageAsync(api, "⛔ هذا الأمر مخصص للإدارة والمطور فقط.", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const gKey = `${senderID}:${String(event.threadID)}`;
        const subText = String(args.rawText || args.slice(1).join(" ") || "").trim();

        if (!subText || /^(قائمة|list)$/i.test(subText)) {
          let inboxList = [];
          let pendingList = [];
          try {
            inboxList = (await getThreadListSafe(api, 40, null, ["INBOX"])) || [];
          } catch {}
          try {
            pendingList = (await getThreadListSafe(api, 30, null, ["PENDING", "OTHER"])) || [];
          } catch {}

          const entries = [];
          const outLines = ["👥 قروبات ومحادثات البوت:"];

          for (const t of Array.isArray(inboxList) ? inboxList : []) {
            if (!t || !t.threadID || !t.isGroup) continue;
            const tid = String(t.threadID);
            if (entries.some(x => x.threadID === tid)) continue;
            const tName = String(t.threadName || t.name || tid).trim();
            entries.push({ threadID: tid, name: tName, isGroup: true, section: "inbox" });
            outLines.push(`${entries.length}. 👥 ${tName} (${tid})`);
          }

          outLines.push("", "📨 طلبات المراسلة:");
          let hasPending = false;
          for (const t of Array.isArray(pendingList) ? pendingList : []) {
            if (!t || !t.threadID) continue;
            const tid = String(t.threadID);
            if (entries.some(x => x.threadID === tid)) continue;
            const tName = String(t.threadName || t.name || tid).trim();
            entries.push({ threadID: tid, name: tName, isGroup: Boolean(t.isGroup), section: "pending" });
            outLines.push(`${entries.length}. 📩 ${tName} (${tid})`);
            hasPending = true;
          }
          if (!hasPending) outLines.push("لا توجد طلبات مراسلة حالياً.");

          outLines.push(
            "",
            "اختر رقماً: groups [رقم]",
            "ثم استخدم:",
            "• groups ارسال [النص]",
            "• groups اسم [الاسم الجديد]",
            "• groups فك",
            "• groups كنية [ID العضو] [الكنية]",
            "• groups قبول [نص اختياري]"
          );

          groupControlStates.set(gKey, { entries, selected: null, updatedAt: Date.now() });
          await sendMessageAsync(api, outLines.join("\n"), event.threadID, event.messageID).catch(() => {});
          return;
        }

        const gParts = subText.split(/\s+/);
        const firstWord = String(gParts[0] || "").toLowerCase();
        const currentState = groupControlStates.get(gKey);

        if (/^\d+$/.test(firstWord) || ["اختيار", "select"].includes(firstWord)) {
          const numStr = /^\d+$/.test(firstWord) ? firstWord : gParts[1];
          const num = Number.parseInt(numStr, 10);
          if (!currentState?.entries?.length) {
            await sendMessageAsync(api, "⚠️ اعرض القائمة أولاً بالأمر: groups", event.threadID, event.messageID).catch(() => {});
            return;
          }
          if (!Number.isInteger(num) || num < 1 || num > currentState.entries.length) {
            await sendMessageAsync(api, `❌ رقم غير صحيح. اختر من 1 إلى ${currentState.entries.length}.`, event.threadID, event.messageID).catch(() => {});
            return;
          }

          const picked = currentState.entries[num - 1];
          groupControlStates.set(gKey, { ...currentState, selected: picked, updatedAt: Date.now() });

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
          await sendMessageAsync(api, "⚠️ اختر قروباً أو طلباً أولاً: groups [رقم]", event.threadID, event.messageID).catch(() => {});
          return;
        }

        const restText = subText.slice(gParts[0].length).trim();

        if (["ارسال", "إرسال", "send"].includes(firstWord)) {
          if (!restText) {
            await sendMessageAsync(api, "❌ اكتب الرسالة بعد: groups ارسال", event.threadID, event.messageID).catch(() => {});
            return;
          }
          await sendMessageAsync(api, restText, selectedTarget.threadID);
          await sendMessageAsync(api, `✅ تم إرسال الرسالة إلى (${selectedTarget.name}).`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        if (["اسم", "الاسم", "name"].includes(firstWord)) {
          if (!restText) {
            await sendMessageAsync(api, "❌ اكتب الاسم الجديد بعد: groups اسم", event.threadID, event.messageID).catch(() => {});
            return;
          }
          await setGroupNameCompat(restText, selectedTarget.threadID);
          const d = loadData();
          d.savedGroupNames = d.savedGroupNames && typeof d.savedGroupNames === "object" ? d.savedGroupNames : {};
          d.savedGroupNames[selectedTarget.threadID] = restText;
          saveData(d);
          selectedTarget.name = restText;
          await sendMessageAsync(api, `✅ تم تغيير اسم القروب إلى: ${restText}`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        if (["فك", "الغاء", "إلغاء", "unname"].includes(firstWord)) {
          const d = loadData();
          if (d?.savedGroupNames && Object.prototype.hasOwnProperty.call(d.savedGroupNames, selectedTarget.threadID)) {
            delete d.savedGroupNames[selectedTarget.threadID];
            saveData(d);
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
          if (!/^[0-9]{5,25}$/.test(targetUserId) || !targetNick) {
            await sendMessageAsync(api, "❌ الصيغة الصحيحة: groups كنية [ID العضو] [الكنية]", event.threadID, event.messageID).catch(() => {});
            return;
          }
          await setNicknameCompat(targetNick, selectedTarget.threadID, targetUserId);
          await sendMessageAsync(api, `✅ تم تغيير كنية العضو (${targetUserId}) إلى (${targetNick}).`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        if (["قبول", "accept"].includes(firstWord)) {
          const greetingMsg = restText || "هلن 🪽";
          await sendMessageAsync(api, greetingMsg, selectedTarget.threadID);
          await sendMessageAsync(api, `✅ تم قبول طلب المراسلة وإرسال: ${greetingMsg}`, event.threadID, event.messageID).catch(() => {});
          return;
        }

        await sendMessageAsync(
          api,
          "❌ أمر غير معروف ضمن groups. استخدم: ارسال / اسم / فك / كنية / قبول",
          event.threadID,
          event.messageID
        ).catch(() => {});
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
        if (!images.length) {
          await sendMessageAsync(
            api,
            `❌ لم أتمكن من جلب صور من Pinterest لكلمة: ${searchQuery}`,
            event.threadID,
            event.messageID
          ).catch(() => {});
          return;
        }

        const tempPaths = [];
        const attachments = [];
        try {
          for (let i = 0; i < images.length; i++) {
            const imgUrl = images[i];
            try {
              const resp = await fetch(imgUrl, { signal: AbortSignal.timeout(12000) });
              if (!resp.ok) continue;
              const arrBuf = await resp.arrayBuffer();
              const buf = Buffer.from(arrBuf);
              if (!buf.length) continue;
              const ext = imgUrl.includes(".png") ? "png" : (imgUrl.includes(".webp") ? "webp" : "jpg");
              const tempFile = path.join(os.tmpdir(), `felix-pin-${Date.now()}-${i}.${ext}`);
              fs.writeFileSync(tempFile, buf);
              tempPaths.push(tempFile);
              attachments.push(fs.createReadStream(tempFile));
            } catch {}
          }

          if (attachments.length) {
            await sendMessageAsync(
              api,
              {
                body: `🖼️ نتائج Pinterest (${attachments.length} صور) لـ: ${searchQuery}`,
                attachment: attachments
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
          for (const st of attachments) {
            try { st.destroy(); } catch {}
          }
          for (const fp of tempPaths) {
            try { fs.unlinkSync(fp); } catch {}
          }
        }
        return;
      }
    }

    let customCommands = {};
    try {
      customCommands = JSON.parse(fs.readFileSync(CUSTOM_COMMANDS_FILE, "utf8"));
      if (!customCommands || typeof customCommands !== "object" || Array.isArray(customCommands)) {
        customCommands = {};
      }
    } catch {}

    const customCommand = customCommands[cmd];
    const hasCustomCommand = !commands[cmd] &&
      customCommand &&
      customCommand.enabled === true &&
      (typeof customCommand.code === "string" ||
       typeof customCommand.reply === "string");

    if (!commands[cmd] && !hasCustomCommand) return;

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
      } else {
        console.log("مؤشر الكتابة غير متاح في API.");
      }
    } catch (typingError) {
      console.log("تعذر إظهار مؤشر الكتابة:", typingError?.message || typingError);
    }

    await new Promise(resolve => setTimeout(resolve, 3000));

    if (hasCustomCommand) {
      try {
        if (typeof customCommand.code === "string" && customCommand.code.trim()) {
          const customFn = new Function("return (" + customCommand.code + ")")();

          if (typeof customFn !== "function") {
            throw new Error("كود الأمر يجب أن يكون دالة JavaScript");
          }

          const result = customFn(
            api, event, args, startTime,
            loadData, saveData, automicTimers,
            config, hostingInfo, botSentMessages, BOT_ID
          );

          if (result?.catch) {
            result.catch(e => {
              stats.recordCommandError(cmd);
              console.log("خطأ في الأمر المخصص:", e.message);
            });
          }
        } else if (typeof customCommand.reply === "string") {
          api.sendMessage(customCommand.reply, event.threadID);
        }
      } catch (e) {
        stats.recordCommandError(cmd);
        console.log("خطأ في الأمر المخصص:", e.message);
      }
      return;
    }

    try {
      const result = commands[cmd](
        api, event, args, startTime,
        loadData, saveData, automicTimers,
        config, hostingInfo, botSentMessages, BOT_ID,
        Object.keys(commands),
        Object.keys(customCommands).filter(name => {
          const c = customCommands[name];
          return !commands[name] && c && c.enabled === true &&
            (typeof c.code === "string" || typeof c.reply === "string");
        }),
        commands,
        { isDeveloper, isOwner, isAdmin }
      );
      if (result?.catch) result.catch(e => {
        stats.recordCommandError(cmd);
        console.log("خطأ:", e.message);
      });
    } catch (e) {
      stats.recordCommandError(cmd);
      console.log("خطأ:", e.message);
    }
  });
});
