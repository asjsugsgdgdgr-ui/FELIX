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
      appstateAutoRenew: false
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

    const eventThreadID = String(event.threadID || "");
    if (eventThreadID) {
      const currentData = loadData();
      if (currentData.mutedGroups?.[eventThreadID] === true) return;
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
    if (isAdmin && event.threadID) {
      const groupTitle = await resolveGroupTitle(event.threadID, event);
      if (groupTitle && body.toLowerCase().startsWith(groupTitle.toLowerCase())) {
        const afterGroupTitle = body.slice(groupTitle.length).trim();
        if (afterGroupTitle) {
          body = afterGroupTitle.startsWith(PREFIX)
            ? afterGroupTitle
            : `${PREFIX}${afterGroupTitle}`;
        }
      }
    }

    const builtInNewCmds = ["penterest", "مدة", "appstate", "groups", "cockis", "addadminbot", "adminbot", "nickbot", "orders"];
    const builtInNewRegex = new RegExp(`^(${builtInNewCmds.join("|")})(\\s|$)`, "i");

    let cmd = null, args = [];

    if (body.startsWith(PREFIX)) {
      args = body.slice(PREFIX.length).trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    } else if (builtInNewRegex.test(body)) {
      args = body.trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    } else if (data.freePrefix) {
      args = body.trim().split(/\s+/);
      cmd = args[0].toLowerCase();
    }

    const rawCommandLine = body.startsWith(PREFIX)
      ? body.slice(PREFIX.length)
      : body;
    const rawCommandMatch = rawCommandLine.match(/^\s*\S+(?:\s+([\s\S]*))?$/);
    args.rawText = rawCommandMatch ? (rawCommandMatch[1] || "") : "";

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
              { cmd: "groups", desc: "يعرض القروبات وطلبات المراسلة ويتيح الإرسال، تغيير الاسم، تغيير كنية عضو بالـ ID، وقبول الطلبات بالرد (هلن 🪽)." },
              { cmd: "nickbot", desc: "يغيّر كنية البوت ويحميها في القروبات." }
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
          "❌ أمر غير معروف ضمن groups. استخدم: ارسال / اسم / كنية / قبول",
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
