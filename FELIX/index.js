"use strict";
const edwinFca = (() => {
  const path = require("path");
  const fs = require("fs");
  const candidates = [
    path.join(__dirname, "..", "edwin-fca"),
    path.join(process.cwd(), "edwin-fca"),
    path.join(process.env.HOME || ".", "edwin-fca"),
    "edwin-fca",
    "@dongdev/fca-unofficial"
  ];
  for (const modPath of candidates) {
    try {
      if (modPath === "edwin-fca" || modPath.startsWith("@") || fs.existsSync(modPath)) {
        return require(modPath);
      }
    } catch {}
  }
  return require("@dongdev/fca-unofficial");
})();

const fcaLogin = typeof edwinFca === "function" ? edwinFca : (edwinFca.fcaLogin || edwinFca.login || edwinFca);
const { getThreadInfoSafe, getThreadListSafe, isCoolingDown, installThreadOperationGuard } = require("./thread-info-guard");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");
const os = require("os");
const stats = require("./stats");
const { canExecuteCommand } = require("./command-access");
const { createMessageActivity } = require("./message-activity");
const installSendMessageCompat = require("./send-message-compat");

let recordIncomingActivityForAngel = () => {};
let restoreAngelOnStartup = () => {};
try {
  const cmdModPath = fs.existsSync(path.join(__dirname, "command-modules.js"))
    ? "./command-modules"
    : "../FELIX/command-modules";
  const loadedCmdMod = require(cmdModPath);
  if (typeof loadedCmdMod?.recordIncomingActivityForAngel === "function") {
    recordIncomingActivityForAngel = loadedCmdMod.recordIncomingActivityForAngel;
  }
  if (typeof loadedCmdMod?.restoreAngelOnStartup === "function") {
    restoreAngelOnStartup = loadedCmdMod.restoreAngelOnStartup;
  }
} catch {}

function resolveExistingDir(candidates) {
  for (const dir of candidates) {
    try {
      if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {}
  }
  return candidates[0];
}

const ROOT = fs.existsSync(path.join(__dirname, "commands"))
  ? __dirname
  : (fs.existsSync(path.join(__dirname, "..", "commands")) ? path.resolve(__dirname, "..") : __dirname);

const COMMANDS_DIR = resolveExistingDir([
  path.join(__dirname, "commands"),
  path.join(ROOT, "commands"),
  path.join(process.cwd(), "commands"),
  path.join(process.cwd(), "FELIX", "commands")
]);

const EVENTS_DIR = resolveExistingDir([
  path.join(__dirname, "events"),
  path.join(ROOT, "events"),
  path.join(process.cwd(), "events"),
  path.join(process.cwd(), "FELIX", "events")
]);

const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || path.join(os.tmpdir(), "felix-data"));
fs.mkdirSync(DATA_DIR, { recursive: true });

const PYTHON_TOOL_SCRIPT = `import hashlib
import itertools
import json
import os
import sys
from datetime import datetime


def generate_candidates(seeds, suffixes=None):
    if suffixes is None:
        suffixes = ["", "123", "2025", "2026", "01", "99", "_official"]
    results = []
    seen = set()
    for s in seeds:
        base = str(s).strip()
        if not base:
            continue
        for suf in suffixes:
            cand = f"{base}{suf}"
            if cand not in seen:
                seen.add(cand)
                results.append(cand)
    return results


def fingerprint_candidate(candidate):
    digest = hashlib.sha256(candidate.encode("utf-8")).hexdigest()[:12]
    return {
        "candidate": candidate,
        "token_id": digest,
        "length": len(candidate),
        "generated_at": datetime.utcnow().isoformat() + "Z",
    }


def main():
    raw_seeds = sys.argv[1:] if len(sys.argv) > 1 else ["felix_user", "edwin_bot", "test_account"]
    candidates = generate_candidates(raw_seeds)
    report = [fingerprint_candidate(c) for c in candidates]
    out_file = os.path.join(os.getcwd(), "account_candidates_report.json")
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(f"Generated {len(report)} candidate entries -> {out_file}")


if __name__ == "__main__":
    main()
`;

process.on("uncaughtException", (e) => console.log("خطأ:", e?.message || e));
process.on("unhandledRejection", (r) => console.log("خطأ:", r?.message || r));

const savedConfig = (() => {
  try {
    if (process.env.FELIX_CONFIG_JSON) {
      return JSON.parse(process.env.FELIX_CONFIG_JSON);
    }
  } catch {}
  for (const cfgPath of [
    path.join(DATA_DIR, "config.json"),
    path.join(ROOT, "config.json"),
    path.join(process.cwd(), "config.json")
  ]) {
    try {
      if (fs.existsSync(cfgPath)) return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    } catch {}
  }
  return {};
})();

const SESSION_ID = String(process.env.FELIX_SESSION_ID || "1");
if (!/^[123]$/.test(SESSION_ID)) throw new Error("رقم الجلسة غير صالح");
const SESSION_SUFFIX = SESSION_ID === "1" ? "" : SESSION_ID;
const SESSION_FILE = path.join(DATA_DIR, "appState" + SESSION_SUFFIX + ".json");
const COOKIES_BACKUP_FILE = path.join(DATA_DIR, "cookies" + SESSION_SUFFIX + ".txt");
const DATA_FILE = path.join(DATA_DIR, "data" + SESSION_SUFFIX + ".json");
const STATUS_FILE = path.join(DATA_DIR, "bot-status" + SESSION_SUFFIX + ".json");
const CUSTOM_COMMANDS_FILE = path.join(DATA_DIR, "custom-commands" + SESSION_SUFFIX + ".json");
const ADDLOCK_DATA_FILE = path.join(DATA_DIR, "addLockConfig" + SESSION_SUFFIX + ".json");
const sessionConfig = savedConfig.SESSIONS?.[SESSION_ID] || {};
const envDevIds = String(process.env.DEV_IDS || "").split(",").map(v => v.trim()).filter(v => /^[0-9]{5,25}$/.test(v));

function getSessionDeveloperSettings(src = {}) {
  const s = src.SESSIONS?.[SESSION_ID] || {};
  let raw = Array.isArray(s.DEV_IDS) ? s.DEV_IDS : (s.DEV_ID ? [s.DEV_ID] : []);
  if (!raw.length && SESSION_ID === "1") {
    raw = [...(Array.isArray(src.DEV_IDS) ? src.DEV_IDS : []), src.DEV_ID, process.env.DEV_ID, ...envDevIds];
  } else {
    raw = [...raw, process.env.DEV_ID, ...envDevIds];
  }
  const ids = [...new Set(raw.map(v => String(v || "").trim()).filter(v => /^[0-9]{5,25}$/.test(v)))].slice(0, 50);
  const pref = String(s.DEV_ID || (SESSION_ID === "1" ? src.DEV_ID || process.env.DEV_ID || "" : "") || ids[0] || "").trim();
  if (/^[0-9]{5,25}$/.test(pref) && !ids.includes(pref)) ids.unshift(pref);
  return { id: /^[0-9]{5,25}$/.test(pref) ? pref : (ids[0] || ""), ids };
}

const devSettings = getSessionDeveloperSettings(savedConfig);
const config = {
  BOT_NAME: String(sessionConfig.BOT_NAME || savedConfig.BOT_NAME || "FELIX"),
  BOT_NICK: String(sessionConfig.BOT_NICK || savedConfig.BOT_NICK || "FELIX"),
  NICK_GUARD_ENABLED: Boolean(sessionConfig.NICK_GUARD_ENABLED ?? savedConfig.NICK_GUARD_ENABLED ?? false),
  DEV_ID: devSettings.id,
  DEV_IDS: devSettings.ids,
  DEV_NICK: String(sessionConfig.DEV_NICK || (SESSION_ID === "1" ? savedConfig.DEV_NICK : "") || "FELIX DEVELOPER"),
  DEV_NICK_GUARD_ENABLED: Boolean(sessionConfig.DEV_NICK_GUARD_ENABLED ?? (SESSION_ID === "1" ? savedConfig.DEV_NICK_GUARD_ENABLED : undefined) ?? false),
  DEV_NAME: String(sessionConfig.DEV_NAME || savedConfig.DEV_NAME || "FELIX DEVELOPER"),
  DEV_PROFILE_URL: String(sessionConfig.DEV_PROFILE_URL || savedConfig.DEV_PROFILE_URL || "")
};

function loadInitialAppState() {
  if (process.env.APPSTATE_JSON) {
    try {
      const parsed = JSON.parse(process.env.APPSTATE_JSON);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch (e) {
      console.log("⚠️ خطأ في قراءة APPSTATE_JSON:", e?.message || e);
    }
  }
  for (const f of [
    SESSION_FILE,
    path.join(ROOT, "appState" + SESSION_SUFFIX + ".json"),
    path.join(process.cwd(), "appState" + SESSION_SUFFIX + ".json")
  ]) {
    try {
      if (fs.existsSync(f)) {
        const parsed = JSON.parse(fs.readFileSync(f, "utf8"));
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch {}
  }
  throw new Error("لم يتم العثور على appState صالح (ضع APPSTATE_JSON في متغيرات Railway أو وفر ملف appState.json)");
}

const appState = loadInitialAppState();

function loadData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
  catch {
    return {
      prefix: process.env.BOT_PREFIX || "/", freePrefix: false, protected: {}, savedMessages: [], owners: [], admins: [],
      locked: {}, autoReplyMessages: [], autoReplyEnabled: {}, appstateAutoRenew: true,
      addLockIds: [], addLockEnabled: {}, addLockGroups: {}
    };
  }
}

function saveData(d) { fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2)); }

function saveConfigPatch(patchFn) {
  let latest = {};
  try { latest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8")); } catch {}
  patchFn(latest);
  fs.writeFileSync(path.join(DATA_DIR, "config.json"), JSON.stringify(latest, null, 2));
}

(() => {
  const init = loadData();
  if (typeof init.appstateAutoRenew !== "boolean") {
    init.appstateAutoRenew = true;
    saveData(init);
  }
})();

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const MAX_ADDLOCK_ACCOUNTS = 5;
let accountSafetyCooldownUntil = 0;

const RANDOM_WORDS = [
  "برق", "سحاب", "شفق", "نجم", "صقر", "موج", "فجر", "قمة", "أفق", "عاصفة",
  "FELIX", "edwin-fca", "Railway", "MQTT", "GraphQL", "Cipher", "Pulse"
];

const RANDOM_KAZA = [
  "كذا من الآخر: الجاهزية أهم من السرعة.",
  "كذا بدون مقدمات: خطوة واحدة صحيحة تختصر ساعات من التجربة.",
  "كذا على السريع: جرب وراقب النتيجة بنفسك.",
  "كذا عشوائي: اليوم مناسب لتجربة شيء جديد وإتقانه.",
  "كذا وبس: الهدوء عند الأخطاء نصف الحل."
];

const privateConfig = {
  enabled: true,
  passcode: "",
  encryptReplies: false,
  secretKey: process.env.PRIVATE_CIPHER_KEY || "edwin-fca-private-cipher-key",
  authorizedUsers: new Set()
};

function encryptPayload(plainText, secret = privateConfig.secretKey) {
  if (typeof edwinFca?.encryptText === "function") {
    return edwinFca.encryptText(plainText, secret);
  }
  const key = crypto.createHash("sha256").update(String(secret)).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `ENC:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

function decryptPayload(payload, secret = privateConfig.secretKey) {
  if (typeof edwinFca?.decryptText === "function") {
    return edwinFca.decryptText(payload, secret);
  }
  if (!payload || !String(payload).startsWith("ENC:")) return String(payload);
  const parts = String(payload).split(":");
  if (parts.length !== 4) return String(payload);
  try {
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const enc = Buffer.from(parts[3], "base64");
    const key = crypto.createHash("sha256").update(String(secret)).digest();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return String(payload);
  }
}

const encryptText = encryptPayload;
const decryptText = decryptPayload;

function isPrivateThread(ev) {
  if (typeof ev?.isGroup === "boolean") return !ev.isGroup;
  if (ev?.threadType !== undefined) return Number(ev.threadType) !== 2;
  return String(ev?.threadID || "") === String(ev?.senderID || "");
}

function humanDelay(minMs = 2400, maxMs = 5600) {
  const low = Math.max(0, Number(minMs) || 0);
  const high = Math.max(low, Number(maxMs) || low);
  const wait = low + Math.floor(Math.random() * (high - low + 1));
  return new Promise((resolve) => setTimeout(resolve, wait));
}

function isQuietHours() {
  const hour = new Date().getHours();
  return hour >= 1 && hour < 6;
}

function triggerAccountSafetyCooldown(ms = 180000, reason = "") {
  accountSafetyCooldownUntil = Math.max(accountSafetyCooldownUntil, Date.now() + ms);
  if (reason) {
    console.log(`🛡️ تفعيل وضع أمان الحساب مؤقتاً (${Math.round(ms / 1000)}ث): ${reason}`);
  }
}

function isAccountUnderSafetyProtection(api) {
  if (Date.now() < accountSafetyCooldownUntil) return true;
  try {
    if (typeof isCoolingDown === "function" && isCoolingDown(api)) return true;
  } catch {}
  return false;
}

function formatUptime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [d && `${d}ي`, h && `${h}س`, m && `${m}د`, `${s}ث`].filter(Boolean).join(" ");
}

function formatRamUsage() {
  return `${(process.memoryUsage().rss / 1048576).toFixed(1)} MB / ${(os.totalmem() / 1048576).toFixed(0)} MB`;
}

async function fetchPinterestImages(query, limit = 5) {
  const q = String(query || "").trim();
  if (!q) return [];
  const urls = new Set();
  try {
    const srcUrl = `/search/pins/?q=${encodeURIComponent(q)}`;
    const resData = encodeURIComponent(JSON.stringify({ options: { query: q, scope: "pins", page_size: Math.max(limit * 4, 15) }, context: {} }));
    const r = await fetch(`https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(srcUrl)}&data=${resData}`, {
      headers: { "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest", "Referer": `https://www.pinterest.com${srcUrl}` },
      signal: AbortSignal.timeout(12000)
    });
    if (r.ok) {
      for (const it of (await r.json())?.resource_response?.data?.results || []) {
        const u = it?.images?.orig?.url || it?.images?.["736x"]?.url || it?.images?.["564x"]?.url;
        if (typeof u === "string" && /^https?:\/\//i.test(u)) { urls.add(u); if (urls.size >= limit) break; }
      }
    }
  } catch {}
  if (urls.size < limit) {
    try {
      const r = await fetch(`https://www.pinterest.com/search/pins/?q=${encodeURIComponent(q)}`, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
      if (r.ok) {
        const html = await r.text();
        for (const m of html.match(/https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/[a-zA-Z0-9_/.-]+\.(?:jpg|jpeg|png|webp)/gi) || []) {
          urls.add(m.replace(/\/(?:736x|564x)\//, "/originals/"));
          if (urls.size >= limit) break;
        }
      }
    } catch {}
  }
  return [...urls].slice(0, limit);
}

const commands = {};
if (fs.existsSync(COMMANDS_DIR)) {
  for (const file of fs.readdirSync(COMMANDS_DIR).sort()) {
    if (!file.endsWith(".js")) continue;
    try {
      const h = require(path.join(COMMANDS_DIR, file));
      const handler = typeof h === "function" ? h : (typeof h?.run === "function" ? h.run : (typeof h?.execute === "function" ? h.execute : h));
      const cmdName = String(h?.name || file.slice(0, -3)).trim().toLowerCase();
      commands[cmdName] = handler;
      commands[file.slice(0, -3).toLowerCase()] = handler;
      for (const al of Array.isArray(h?.aliases) ? h.aliases : []) {
        const k = String(al || "").trim().toLowerCase();
        if (k && !Object.prototype.hasOwnProperty.call(commands, k)) {
          Object.defineProperty(commands, k, { value: handler, enumerable: false, configurable: true, writable: true });
        }
      }
    } catch (e) {
      console.log(`⚠️ تعذر تحميل الأمر ${file}:`, e?.message || e);
    }
  }
}
console.log(`📂 مجلد الأوامر: ${COMMANDS_DIR} | عدد الأوامر: ${Object.keys(commands).length}`);

const events = {};
if (fs.existsSync(EVENTS_DIR)) {
  for (const file of fs.readdirSync(EVENTS_DIR).sort()) {
    if (!file.endsWith(".js")) continue;
    try {
      const evMod = require(path.join(EVENTS_DIR, file));
      const evFn = typeof evMod === "function" ? evMod : (typeof evMod?.run === "function" ? evMod.run : (typeof evMod?.handleEvent === "function" ? evMod.handleEvent : null));
      if (typeof evFn === "function") {
        events[file.replace(/\.js$/i, "")] = evFn;
      }
    } catch (e) {
      console.log(`⚠️ تعذر تحميل الحدث ${file}:`, e?.message || e);
    }
  }
}
console.log(`📂 مجلد الأحداث: ${EVENTS_DIR} | عدد الأحداث: ${Object.keys(events).length}`);

const automicTimers = {}, botSentMessages = {}, startTime = Date.now();
let currentBotId = null;

function writeBotStatus(online) {
  try {
    fs.writeFileSync(STATUS_FILE, JSON.stringify({ online, botId: currentBotId, startedAt: new Date(startTime).toISOString(), updatedAt: new Date().toISOString() }, null, 2));
  } catch {}
}
process.on("exit", () => writeBotStatus(false));

function trackMsg(tid, mid) {
  if (!tid || !mid) return;
  (botSentMessages[tid] = botSentMessages[tid] || []).push(mid);
  if (botSentMessages[tid].length > 60) botSentMessages[tid].shift();
}

function sendMessageAsync(api, msg, tid, replyId) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error("انتهت مهلة الإرسال")); } }, 30000);
    const fin = (e, info) => { if (!done) { done = true; clearTimeout(t); e ? reject(e) : resolve(info); } };
    try {
      const hasReply = replyId != null && replyId !== "";
      const out = hasReply
        ? api.sendMessage(msg, String(tid), (e, info) => fin(e, info), String(replyId))
        : api.sendMessage(msg, String(tid), (e, info) => fin(e, info));
      if (out && typeof out.then === "function") {
        out.then((info) => fin(null, info), (e) => fin(e));
      }
    } catch (e) { fin(e); }
  });
}

async function triggerTypingCompat(api, tid) {
  const threadId = String(tid || "");
  if (!threadId || !api) return;
  if (api?.edwin?.messages?.sendTyping) {
    try { await api.edwin.messages.sendTyping(threadId); return; } catch {}
  }
  const fns = [
    api.sendTypingIndicator,
    api.sendTyping,
    api.typing
  ].filter((fn) => typeof fn === "function");

  for (const fn of fns) {
    try {
      const r1 = fn.call(api, threadId, () => {});
      if (r1 && typeof r1.catch === "function") r1.catch(() => {});
      return;
    } catch {
      try {
        const r2 = fn.call(api, true, threadId, () => {});
        if (r2 && typeof r2.catch === "function") r2.catch(() => {});
        return;
      } catch {}
    }
  }
}

async function sendWithTyping3s(api, msg, tid, replyId, isPrivate = false) {
  let finalMsg = msg;
  if (typeof finalMsg === "string" && isPrivate && privateConfig.encryptReplies) {
    finalMsg = encryptText(finalMsg);
  }
  await triggerTypingCompat(api, tid);
  await new Promise((r) => setTimeout(r, 3000));
  return sendMessageAsync(api, finalMsg, tid, replyId);
}

function createFlexibleFcaBridge(api) {
  let ns = null;
  try { if (typeof edwinFca.createFcaClient === "function") ns = edwinFca.createFcaClient(api); } catch {}
  try { if (!ns && typeof edwinFca.createEdwinClient === "function") ns = edwinFca.createEdwinClient(api); } catch {}

  function invoke(cands, argsList) {
    for (const fn of cands) {
      if (typeof fn !== "function") continue;
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (e, r) => { if (!settled) { settled = true; clearTimeout(tm); e ? reject(e) : resolve(r); } };
        const tm = setTimeout(() => done(new Error("انتهت مهلة العملية")), 25000);
        try {
          const res = fn(...argsList, done);
          if (res && typeof res.then === "function") res.then(r => done(null, r), done);
          else if (fn.length <= argsList.length) done(null, res);
        } catch (e) { done(e); }
      });
    }
    return Promise.reject(new Error("الدالة غير متوفرة"));
  }

  async function getFriendRequestsCompat() {
    const collected = [], seen = new Set();
    const push = (it) => {
      if (!it || typeof it !== "object") return;
      const n = it.node && typeof it.node === "object" ? it.node : it;
      const uid = String(n.userID || n.id || n.fbid || n.uid || it.userID || it.id || "").trim();
      if (!/^[0-9]{5,25}$/.test(uid) || seen.has(uid)) return;
      seen.add(uid);
      collected.push({ userID: uid, name: String(n.name || n.userName || n.fullName || n.short_name || it.name || uid).trim() });
    };
    const fn = [api.getFriendRequest, api.getFriendRequests, api.getPendingFriends, ns?.friends?.getRequests, ns?.friends?.listRequests].find(f => typeof f === "function");
    if (fn) {
      try {
        const res = await invoke([fn.bind(api)], []);
        const arr = Array.isArray(res) ? res : (res?.requests || res?.data || []);
        for (const row of arr) push(row);
      } catch {}
    }
    if (!collected.length && typeof api.httpPost === "function") {
      for (const payload of [
        { fb_api_req_friendly_name: "FriendingCometFriendRequestsListQuery", variables: JSON.stringify({ count: 30, cursor: null }) },
        { fb_api_req_friendly_name: "FriendingCometFriendRequestsTabQuery", variables: JSON.stringify({ count: 30 }) }
      ]) {
        try {
          const raw = await new Promise((res, rej) => api.httpPost("https://www.facebook.com/api/graphql/", payload, (e, b) => e ? rej(e) : res(b)));
          for (const line of String(raw || "").split("\n").map(s => s.trim()).filter(Boolean)) {
            try {
              const p = JSON.parse(line);
              for (const edge of p?.data?.viewer?.friend_requests?.edges || p?.data?.viewer?.friending_possibilities?.edges || []) push(edge);
            } catch {}
          }
          if (collected.length) break;
        } catch {}
      }
    }
    return collected;
  }

  return {
    addUserCompat: (u, t) => invoke([
      api.addUserToGroup?.bind(api), api.addUser?.bind(api),
      api.gcmember ? (x, y, cb) => api.gcmember(y, x, cb) : null,
      ns?.threads?.addUser ? (x, y, cb) => ns.threads.addUser(y, x, cb) : null
    ], [String(u || "").trim(), String(t || "").trim()]),
    removeUserCompat: (u, t) => invoke([
      api.removeUserFromGroup?.bind(api), api.kickFromGroup?.bind(api),
      ns?.threads?.removeUser ? (x, y, cb) => ns.threads.removeUser(y, x, cb) : null
    ], [String(u || "").trim(), String(t || "").trim()]),
    setGroupNameCompat: (n, t) => invoke([
      api.gcname?.bind(api), api.setTitle?.bind(api), api.changeGroupName?.bind(api),
      api.setGroupName?.bind(api), api.setThreadName?.bind(api)
    ], [String(n || "").trim(), String(t || "").trim()]),
    setNicknameCompat: (nick, t, u) => invoke([
      api.nickname?.bind(api), api.changeNickname?.bind(api), api.setNickname?.bind(api)
    ], [nick, String(t || "").trim(), String(u || "").trim()]),
    unsendCompat: async (m) => {
      const mid = String(m || "").trim();
      if (!mid) return false;
      try { await invoke([api.unsendMessage?.bind(api), api.deleteMessage?.bind(api), ns?.messages?.unsend?.bind(ns.messages)], [mid]); return true; }
      catch { return false; }
    },
    getFriendRequestsCompat,
    acceptFriendRequestCompat: (u) => invoke([api.acceptFriendRequest?.bind(api), api.handleFriendRequest ? (x, cb) => api.handleFriendRequest(x, true, cb) : null], [String(u || "").trim()]),
    deleteFriendRequestCompat: (u) => invoke([api.deleteFriendRequest?.bind(api), api.rejectFriendRequest?.bind(api), api.handleFriendRequest ? (x, cb) => api.handleFriendRequest(x, false, cb) : null], [String(u || "").trim()])
  };
}

fcaLogin({ appState }, { listenEvents: true, selfListen: true, updatePresence: false, autoMarkDelivery: false, autoMarkRead: false }, (err, api) => {
  if (err) { writeBotStatus(false); console.log("خطأ الدخول:", String(err?.message || err || "").slice(0, 220)); return; }

  const BOT_ID = api.getCurrentUserID();
  currentBotId = BOT_ID;
  const fcaBridge = createFlexibleFcaBridge(api);
  const botOwnMessageIds = new Set(), friendRequestStates = new Map(), devilSessions = new Map(), addLockGroupMenus = new Map();
  const privateListStates = new Map(), seenPrivateThreads = new Map();
  const recentCommandTriggers = new Map();

  function trackPrivateThread(ev) {
    const isGrp = typeof ev?.isGroup === "boolean"
      ? ev.isGroup
      : (ev?.threadType !== undefined ? Number(ev.threadType) === 2 : false);
    const tid = String(ev?.threadID || ev?.senderID || "").trim();
    if (!/^\d{5,30}$/.test(tid) || isGrp || tid === String(BOT_ID)) return;
    const prev = seenPrivateThreads.get(tid);
    const nm = String(ev?.senderName || ev?.threadName || prev?.name || tid).trim();
    seenPrivateThreads.set(tid, { threadID: tid, name: nm, isGroup: false });
  }

  async function listPrivateThreadsOnly() {
    const map = new Map();
    for (const [tid, item] of seenPrivateThreads.entries()) {
      map.set(tid, { threadID: tid, name: item.name || tid, isGroup: false });
    }
    for (const folder of [["INBOX"], ["PENDING"], ["OTHER"]]) {
      try {
        const list = (await getThreadListSafe(api, 50, null, folder)) || [];
        for (const t of list) {
          const tid = String(t?.threadID || t?.otherUserID || t?.userID || "").trim();
          if (!/^\d{5,30}$/.test(tid) || tid === String(BOT_ID)) continue;
          const isGrp = typeof t?.isGroup === "boolean"
            ? t.isGroup
            : (t?.threadType !== undefined ? Number(t.threadType) === 2 : false);
          if (isGrp) continue;
          const nm = String(t?.name || t?.threadName || t?.otherUserName || map.get(tid)?.name || tid).trim();
          map.set(tid, { threadID: tid, name: nm, isGroup: false });
        }
      } catch {}
    }

    const unknownIds = [...map.values()]
      .filter((x) => x.name === x.threadID)
      .map((x) => x.threadID)
      .slice(0, 15);

    if (unknownIds.length && typeof api.getUserInfo === "function") {
      try {
        const info = await new Promise((resolve) => {
          api.getUserInfo(unknownIds, (e, res) => resolve(e ? {} : (res || {})));
        });
        for (const uid of unknownIds) {
          const uName = String(info?.[uid]?.name || info?.[uid]?.firstName || "").trim();
          if (uName && map.has(uid)) map.get(uid).name = uName;
        }
      } catch {}
    }

    return [...map.values()];
  }

  const origSend = api.sendMessage.bind(api);
  api.sendMessage = function (msg, tid, cb, replyId) {
    const wrap = (e, info) => {
      if (!e && info?.messageID) {
        botOwnMessageIds.add(String(info.messageID));
        if (botOwnMessageIds.size > 500) botOwnMessageIds.delete(botOwnMessageIds.values().next().value);
        const s = devilSessions.get(String(tid || ""));
        if (s && s.active && !s.awaitingLeave) {
          s.consecutiveBotMessages = (s.consecutiveBotMessages || 0) + 1;
          if (s.consecutiveBotMessages >= 3) scheduleDevilEscape(String(tid));
        }
      }
      if (typeof cb === "function") cb(e, info);
    };
    const r = typeof cb === "function" ? origSend(msg, tid, wrap, replyId) : origSend(msg, tid, wrap, replyId);
    if (r && typeof r.then === "function") return r.then(i => { if (i?.messageID) botOwnMessageIds.add(String(i.messageID)); return i; });
    return r;
  };

  function clearDevilSession(tid) {
    const s = devilSessions.get(String(tid || ""));
    if (!s) return;
    s.active = false; s.awaitingLeave = false;
    if (s.nextTimer) clearTimeout(s.nextTimer);
    if (s.escapeTimer) clearTimeout(s.escapeTimer);
    devilSessions.delete(String(tid || ""));
  }

  function scheduleDevilEscape(tid) {
    const k = String(tid || ""), s = devilSessions.get(k);
    if (!s || !s.active || s.awaitingLeave) return;
    s.awaitingLeave = true;
    if (s.nextTimer) clearTimeout(s.nextTimer);
    s.escapeTimer = setTimeout(async () => {
      try { await sendWithTyping3s(api, "تم تسجيل هروبك 🤣🤣", k); } catch {}
      try { await fcaBridge.removeUserCompat(BOT_ID, k); } catch {}
      clearDevilSession(k);
    }, 16 * 60 * 1000);
  }

  function startDevilLoop(tid, text, minSec, maxSec) {
    const k = String(tid || "");
    clearDevilSession(k);
    const s = { active: true, awaitingLeave: false, text: String(text), minSec: Number(minSec), maxSec: Number(maxSec), consecutiveBotMessages: 0, nextTimer: null, escapeTimer: null };
    devilSessions.set(k, s);
    const tick = async () => {
      const cur = devilSessions.get(k);
      if (!cur || !cur.active || cur.awaitingLeave) return;
      try { await sendWithTyping3s(api, cur.text, k); } catch {}
      const aft = devilSessions.get(k);
      if (!aft || !aft.active || aft.awaitingLeave) return;
      const delay = Math.min(aft.minSec, aft.maxSec) + Math.random() * Math.max(0.5, Math.abs(aft.maxSec - aft.minSec));
      aft.nextTimer = setTimeout(tick, Math.round(delay * 1000));
    };
    tick();
  }

  const ADD_TIMEOUT = 10000;
  const INFO_TIMEOUT = 8000;
  const MAX_ADDLOCK_ACCOUNTS = 5;

  function readAddLockConfigFile() {
    try {
      if (!fs.existsSync(ADDLOCK_DATA_FILE)) return {};
      const raw = fs.readFileSync(ADDLOCK_DATA_FILE, "utf8");
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed;
    } catch (error) {
      console.log("ADDLOCK", `تعذر قراءة ملف AddLock: ${error.message}`);
      return {};
    }
  }

  if (!global._addLockConfigV3 || typeof global._addLockConfigV3 !== "object") {
    global._addLockConfigV3 =
      global._addLockConfig && typeof global._addLockConfig === "object"
        ? global._addLockConfig
        : readAddLockConfigFile();
  }
  global._addLockConfig = global._addLockConfigV3;

  if (!global._addLockRuntimeV3) {
    global._addLockRuntimeV3 = new Map();
  }

  function loadAddLockConfig() {
    return global._addLockConfigV3;
  }

  function saveAddLockConfig(cfg) {
    global._addLockConfigV3 = cfg;
    global._addLockConfig = cfg;
    try {
      fs.writeFileSync(ADDLOCK_DATA_FILE, JSON.stringify(cfg, null, 2), "utf8");
    } catch (error) {
      console.log("ADDLOCK", `فشل حفظ AddLock: ${error.message}`);
    }
    try {
      const d = loadData();
      d.addLockGroups = cfg;
      const enMap = {};
      for (const [k, v] of Object.entries(cfg || {})) {
        enMap[k] = Boolean(v?.enabled);
      }
      d.addLockEnabled = enMap;
      saveData(d);
    } catch {}
  }

  function normalizeUID(value) {
    if (value && typeof value === "object") {
      value = value.id || value.userID || value.fbId || value.uid || "";
    }
    return String(value || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");
  }

  function uniqueIDs(values, maxItems = MAX_ADDLOCK_ACCOUNTS) {
    const out = [...new Set((Array.isArray(values) ? values : []).map(normalizeUID).filter(Boolean))];
    return typeof maxItems === "number" ? out.slice(-maxItems) : out;
  }

  function addLockErrorText(error) {
    return String(error?.message || error?.error || error || "");
  }

  function runtimeFor(tid) {
    const key = String(tid);
    let state = global._addLockRuntimeV3.get(key);
    if (!state) {
      state = { running: false, queue: 0, lastRun: 0 };
      global._addLockRuntimeV3.set(key, state);
    }
    return state;
  }

  function normalizeGroup(data) {
    if (!data || typeof data !== "object") {
      return { enabled: false, accounts: [], links: [], pending: 0, lastEventAt: 0, lastSuccessAt: 0 };
    }
    let accounts = [];
    if (Array.isArray(data.accounts)) accounts = uniqueIDs(data.accounts, MAX_ADDLOCK_ACCOUNTS);
    if (!accounts.length && Array.isArray(data.links)) accounts = uniqueIDs(data.links, MAX_ADDLOCK_ACCOUNTS);
    data.accounts = accounts;
    data.links = accounts.slice();
    data.enabled = Boolean(data.enabled);
    data.pending = 0;
    data.lastEventAt = Number(data.lastEventAt) || 0;
    data.lastSuccessAt = Number(data.lastSuccessAt) || 0;
    return data;
  }

  function normalizeAllConfig() {
    const cfg = loadAddLockConfig();
    let changed = false;
    for (const tid of Object.keys(cfg)) {
      const before = JSON.stringify(cfg[tid]);
      cfg[tid] = normalizeGroup(cfg[tid]);
      const after = JSON.stringify(cfg[tid]);
      if (before !== after) changed = true;
    }
    if (changed) saveAddLockConfig(cfg);
    return cfg;
  }

  async function listAllBotGroups(currentTid = "") {
    const map = new Map();
    const d = loadData();
    for (const g of Array.isArray(d?.botGroups) ? d.botGroups : []) {
      const id = String(g?.id || "").trim();
      if (/^\d{6,30}$/.test(id)) {
        map.set(id, { id, name: String(g?.name || id).trim() });
      }
    }
    for (const folder of [["INBOX"], ["PENDING"], ["OTHER"]]) {
      try {
        const threads = await getThreadListSafe(api, 60, null, folder);
        if (Array.isArray(threads)) {
          for (const t of threads) {
            if (t?.isGroup && t?.threadID) {
              const id = String(t.threadID).trim();
              map.set(id, { id, name: String(t.threadName || t.name || map.get(id)?.name || id).trim() });
            }
          }
        }
      } catch {}
    }
    const cur = String(currentTid || "").trim();
    if (/^\d{6,30}$/.test(cur) && !map.has(cur)) {
      map.set(cur, { id: cur, name: cur });
    }
    return [...map.values()];
  }

  function extractUID(raw) {
    const s = String(raw || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");
    if (/^\d{8,20}$/.test(s)) return s;
    const profile = s.match(/(?:https?:\/\/)?(?:www\.)?facebook\.com\/profile\.php\?[^#]*?(?:^|&)id=(\d{8,20})(?:&|#|$)/i);
    if (profile?.[1]) return profile[1];
    const queryID = s.match(/[?&]id=(\d{8,20})(?:[&#]|$)/i);
    if (queryID?.[1]) return queryID[1];
    const numericPath = s.match(/(?:https?:\/\/)?(?:www\.)?facebook\.com\/(\d{8,20})(?:[/?#]|$)/i);
    if (numericPath?.[1]) return numericPath[1];
    return null;
  }

  async function resolveFacebookUID(raw) {
    const direct = extractUID(raw);
    if (direct) return direct;
    let input = String(raw || "").trim().replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");
    if (/^@?[a-zA-Z0-9._-]+$/.test(input)) input = `https://www.facebook.com/${input.replace(/^@/, "")}`;
    const match = input.match(/(?:https?:\/\/)?(?:www\.)?facebook\.com\/([^/?#]+)/i);
    if (!match) return null;
    const username = match[1].replace(/^@/, "").trim();
    if (!username || ["profile.php", "groups", "pages", "events", "watch", "share", "sharer", "marketplace"].includes(username.toLowerCase())) {
      return null;
    }
    try {
      await humanDelay(600, 1300);
      const response = await axios.get(`https://www.facebook.com/${encodeURIComponent(username)}`, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36" },
        timeout: 8000,
        maxRedirects: 4
      });
      const html = String(response.data || "");
      for (const pattern of [/"userID"\s*:\s*"(\d+)"/i, /"USER_ID"\s*:\s*"(\d+)"/i, /"profile_id"\s*:\s*"(\d+)"/i, /"entity_id"\s*:\s*"(\d+)"/i, /"entity_id"\s*:\s*(\d+)/i]) {
        const found = html.match(pattern);
        if (found?.[1]) return found[1];
      }
    } catch {}
    return null;
  }

  function addLockAddUser(uid, tid) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        reject(new Error(`addUserToGroup timeout بعد ${ADD_TIMEOUT / 1000} ثانية`));
      }, ADD_TIMEOUT);
      const done = (error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      try {
        fcaBridge.addUserCompat(String(uid), String(tid)).then(() => done(null), done);
      } catch (error) {
        done(error);
      }
    });
  }

  function addLockThreadInfo(tid) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        reject(new Error(`getThreadInfo timeout بعد ${INFO_TIMEOUT / 1000} ثانية`));
      }, INFO_TIMEOUT);
      const done = (error, info) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(info || {});
      };
      try {
        getThreadInfoSafe(api, [String(tid)]).then((res) => done(null, (res && res[String(tid)]) || {}), done);
      } catch (error) {
        done(error);
      }
    });
  }

  function getParticipantIDs(info) {
    const list = info?.participantIDs || info?.participantIds || info?.participants;
    if (!Array.isArray(list)) throw new Error("Messenger لم يرجع قائمة أعضاء صالحة");
    return uniqueIDs(list, null);
  }

  async function isMemberConfirmed(tid, uid) {
    try {
      const info = await addLockThreadInfo(tid);
      return new Set(getParticipantIDs(info)).has(String(uid));
    } catch {
      return false;
    }
  }

  function isAlreadyMember(error) {
    return /already|already\s+(in|a)\s+group|exists|member|participant|موجود|مضاف|عضو/i.test(addLockErrorText(error));
  }

  function isGroupFull(error) {
    return /full|maximum|limit|too many|capacity|member.?limit|ممتل|الحد/i.test(addLockErrorText(error));
  }

  function removeConfirmedAccount(tid, uid) {
    const cfg = loadAddLockConfig();
    const key = String(tid);
    const data = cfg[key];
    if (!data) return false;
    const target = String(uid);
    const before = uniqueIDs(data.accounts, MAX_ADDLOCK_ACCOUNTS);
    const after = before.filter((id) => String(id) !== target);
    if (before.length === after.length) return false;
    data.accounts = after;
    data.links = after.slice();
    saveAddLockConfig(cfg);
    return true;
  }

  function rotateFailedAccount(tid, uid) {
    const cfg = loadAddLockConfig();
    const key = String(tid);
    const data = cfg[key];
    if (!data) return;
    const target = String(uid);
    const list = uniqueIDs(data.accounts, MAX_ADDLOCK_ACCOUNTS);
    const rest = list.filter((id) => String(id) !== target);
    if (rest.length !== list.length) rest.push(target);
    data.accounts = uniqueIDs(rest, MAX_ADDLOCK_ACCOUNTS);
    data.links = data.accounts.slice();
    saveAddLockConfig(cfg);
  }

  function queueLeaveEvent(tid) {
    const state = runtimeFor(tid);
    state.queue = Math.max(0, Number(state.queue || 0)) + 1;
    state.lastEventAt = Date.now();
    return state.queue;
  }

  function consumeLeaveEvent(tid) {
    const state = runtimeFor(tid);
    state.queue = Math.max(0, Number(state.queue || 0) - 1);
    return state.queue;
  }

  async function attemptAccount(tid, uid) {
    const key = String(tid);
    const candidate = String(uid);
    try {
      await addLockAddUser(candidate, key);
      await humanDelay(800, 1500);
      const confirmed = await isMemberConfirmed(key, candidate);
      if (confirmed) {
        removeConfirmedAccount(key, candidate);
        const cfg = loadAddLockConfig();
        if (cfg[key]) cfg[key].lastSuccessAt = Date.now();
        saveAddLockConfig(cfg);
        return { status: "success", uid: candidate };
      }
      return { status: "uncertain", uid: candidate };
    } catch (error) {
      const errMsg = addLockErrorText(error);
      if (/rate.?limit|temporarily blocked|too many|429|368|1545012|checkpoint/i.test(errMsg)) {
        triggerAccountSafetyCooldown(180000, errMsg.slice(0, 120));
      }
      if (isAlreadyMember(error)) {
        const confirmed = await isMemberConfirmed(key, candidate);
        if (confirmed) {
          removeConfirmedAccount(key, candidate);
          return { status: "success-existing", uid: candidate };
        }
        return { status: "uncertain", uid: candidate };
      }
      if (isGroupFull(error)) return { status: "full", uid: candidate };
      return { status: "failed", uid: candidate, error };
    }
  }

  async function runAddLockWorker(tid) {
    const key = String(tid);
    const state = runtimeFor(key);
    if (state.running || isAccountUnderSafetyProtection(api)) return;
    state.running = true;
    state.lastRun = Date.now();

    try {
      while (state.queue > 0) {
        if (isAccountUnderSafetyProtection(api)) {
          state.queue = 0;
          return;
        }
        const cfg = loadAddLockConfig();
        const data = cfg[key];
        if (!data?.enabled) {
          state.queue = 0;
          return;
        }
        normalizeGroup(data);
        const accounts = uniqueIDs(data.accounts, MAX_ADDLOCK_ACCOUNTS);
        if (!accounts.length) {
          state.queue = 0;
          return;
        }

        let handledOne = false;
        for (const candidate of accounts) {
          const latest = loadAddLockConfig()[key];
          if (!latest?.enabled) {
            state.queue = 0;
            return;
          }
          if (!uniqueIDs(latest.accounts, MAX_ADDLOCK_ACCOUNTS).includes(String(candidate))) continue;
          const result = await attemptAccount(key, candidate);
          if (result.status === "success" || result.status === "success-existing") {
            consumeLeaveEvent(key);
            handledOne = true;
            await humanDelay(1200, 2200);
            break;
          }
          if (result.status === "failed") {
            rotateFailedAccount(key, candidate);
            await humanDelay(900, 1600);
            continue;
          }
          consumeLeaveEvent(key);
          handledOne = true;
          break;
        }
        if (!handledOne) {
          state.queue = 0;
          return;
        }
      }
    } catch (error) {
      console.log("ADDLOCK", `Worker error ${key}: ${addLockErrorText(error)}`);
      state.queue = 0;
    } finally {
      state.running = false;
    }
  }

  function parseAddLockCommand(args, currentTid) {
    const first = String(args[0] || "").trim();
    const explicit = first.match(/^(?:group|groupid|g)\s*:\s*(\d{8,30})$/i);
    if (explicit) return { targetTid: explicit[1], values: args.slice(1), activateOnly: args.length === 1 };
    if (/^(?:group|groupid|g)$/i.test(first) && /^\d{8,30}$/.test(String(args[1] || ""))) {
      return { targetTid: String(args[1]), values: args.slice(2), activateOnly: args.length === 2 };
    }
    return { targetTid: String(currentTid), values: args.slice(), activateOnly: false };
  }

  const threadTitleCache = new Map(), groupControlStates = new Map();

  async function resolveGroupTitle(tid, ev) {
    const k = String(tid || "").trim(); if (!k) return "";
    const dir = String(ev?.threadName || ev?.groupName || "").trim();
    if (dir) { threadTitleCache.set(k, { name: dir, at: Date.now() }); return dir; }
    const c = threadTitleCache.get(k); if (c && Date.now() - c.at < 300000) return c.name;
    const known = (loadData()?.botGroups || []).find(g => g && String(g.id) === k && g.name);
    if (known?.name) { const n = String(known.name).trim(); threadTitleCache.set(k, { name: n, at: Date.now() }); return n; }
    if (isAccountUnderSafetyProtection(api)) return "";
    try {
      const fn = (await getThreadInfoSafe(api, [k]))?.[k]?.threadName;
      if (fn) { threadTitleCache.set(k, { name: String(fn).trim(), at: Date.now() }); return String(fn).trim(); }
    } catch {}
    return "";
  }

  async function extractCurrentAppState() {
    const g = typeof api.getAppState === "function" ? api.getAppState.bind(api) : (typeof api.getCookies === "function" ? api.getCookies.bind(api) : null);
    if (!g) return { ok: false, state: null, reason: "دالة الكوكيز غير متوفرة" };
    try {
      const raw = await new Promise((res, rej) => g.length >= 1 ? g((e, r) => e ? rej(e) : res(r)) : Promise.resolve(g()).then(res, rej));
      return Array.isArray(raw) && raw.length ? { ok: true, state: raw, reason: "" } : { ok: false, state: null, reason: "قائمة الكوكيز فارغة" };
    } catch (e) { return { ok: false, state: null, reason: e?.message || String(e) }; }
  }

  let appStateRenewInterval = null;
  async function renewAppStateCookies() {
    if (isAccountUnderSafetyProtection(api)) return { ok: false, reason: "وضع أمان الحساب نشط مؤقتاً" };
    const ex = await extractCurrentAppState();
    if (!ex.ok || !ex.state) return { ok: false, reason: ex.reason };
    try {
      fs.writeFileSync(SESSION_FILE, JSON.stringify(ex.state, null, 2));
      const lines = ["# Netscape HTTP Cookie File", ...ex.state.filter(c => c && c.key).map(c => {
        const dom = String(c.domain || ".facebook.com");
        return `${dom}\t${dom.startsWith(".") ? "TRUE" : "FALSE"}\t${c.path || "/"}\t${c.secure ? "TRUE" : "FALSE"}\t${Number(c.expirationDate) > 0 ? Math.floor(Number(c.expirationDate)) : Math.floor(Date.now() / 1000) + 2592000}\t${c.key}\t${c.value ?? ""}`;
      })];
      fs.writeFileSync(COOKIES_BACKUP_FILE, lines.join("\n") + "\n");
      return { ok: true, count: ex.state.length };
    } catch (e) { return { ok: false, reason: e?.message || String(e) }; }
  }

  function startAppStateAutoRenew() {
    if (appStateRenewInterval) clearInterval(appStateRenewInterval);
    appStateRenewInterval = setInterval(async () => {
      if (loadData().appstateAutoRenew === false) { stopAppStateAutoRenew(); return; }
      const r = await renewAppStateCookies();
      console.log(r.ok ? `🔄 تم تجديد الكوكيز كل 5 ساعات (${r.count})` : `⚠️ تعذر التجديد: ${r.reason}`);
    }, FIVE_HOURS_MS);
    appStateRenewInterval.unref?.();
  }
  function stopAppStateAutoRenew() { if (appStateRenewInterval) { clearInterval(appStateRenewInterval); appStateRenewInterval = null; } }

  const setGroupNameCompat = (n, tid) => fcaBridge.setGroupNameCompat(n, tid);
  const setNicknameCompat = (nick, tid, uid) => fcaBridge.setNicknameCompat(nick, tid, uid);

  const messageActivity = createMessageActivity({
    developerIds: config.DEV_IDS,
    react: async (mid, tid) => {
      if (isAccountUnderSafetyProtection(api)) return;
      if (typeof api.setMessageReactionMqtt === "function") await api.setMessageReactionMqtt("❤️", mid, tid);
    }
  });

  installThreadOperationGuard(api);
  const nickCmd = commands["nick"];
  if (nickCmd && typeof nickCmd.restoreProtection === "function") {
    for (const [tid, nk] of Object.entries(loadData().nicknameProtections || {})) {
      if (typeof nk === "string" && nk.trim()) nickCmd.restoreProtection(api, String(tid), nk, loadData, automicTimers, config, BOT_ID);
    }
  }
  try { restoreAngelOnStartup(api, automicTimers, BOT_ID); } catch {}

  let reportedOnline = true, nickRunning = false, discRunning = false, nameRunning = false, sessionErrorLogged = false;
  const nameLastAttempt = new Map();
  writeBotStatus(true);

  if (typeof api.on === "function") {
    for (const evName of ["checkpoint", "checkpoint_282", "checkpoint_956", "loginBlocked", "sessionExpired", "account_inactive"]) {
      api.on(evName, () => {
        reportedOnline = false;
        writeBotStatus(false);
        stopAppStateAutoRenew();
        triggerAccountSafetyCooldown(300000, evName);
      });
    }
  }
  setInterval(() => writeBotStatus(reportedOnline), 10000).unref?.();
  console.log("✅ يعمل | ID:", BOT_ID);
  installSendMessageCompat(api, trackMsg);
  const hostingInfo = { platform: os.platform(), arch: os.arch(), node: process.version };

  if (loadData().appstateAutoRenew !== false) {
    startAppStateAutoRenew();
  }

  async function discoverBotGroups() {
    if (discRunning || isAccountUnderSafetyProtection(api) || isQuietHours()) return false;
    discRunning = true;
    try {
      const d = loadData(), known = new Map((d.botGroups || []).map(g => [String(g.id), g]));
      for (const folder of [["INBOX"], ["PENDING"], ["OTHER"]]) {
        let cur = null;
        for (let p = 0; p < 5; p++) {
          const list = await getThreadListSafe(api, 40, cur, folder);
          if (!Array.isArray(list) || !list.length) break;
          for (const t of list) {
            if (t?.isGroup && t?.threadID) {
              const id = String(t.threadID), name = t.threadName || t.name || id;
              known.set(id, { id, name });
              threadTitleCache.set(id, { name, at: Date.now() });
            }
          }
          if (list.length < 40) break;
          const nxt = Number(list[list.length - 1].timestamp);
          if (!Number.isSafeInteger(nxt) || nxt <= 0 || nxt === cur) break;
          cur = nxt;
          await humanDelay(2500, 4800);
        }
      }
      d.botGroups = [...known.values()]; d.groupsUpdatedAt = new Date().toISOString(); saveData(d);
      return true;
    } catch { return false; } finally { discRunning = false; }
  }

  async function checkBotNicknames() {
    if (nickRunning || isAccountUnderSafetyProtection(api) || isQuietHours()) return;
    nickRunning = true;
    try {
      let latest = {}; try { latest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8")); } catch {}
      const s = latest.SESSIONS?.[SESSION_ID] || {}, leg = SESSION_ID === "1" ? latest : {};
      config.BOT_NICK = String(s.BOT_NICK || latest.BOT_NICK || config.BOT_NICK);
      config.DEV_NICK = String(s.DEV_NICK || leg.DEV_NICK || config.DEV_NICK);
      config.NICK_GUARD_ENABLED = Boolean(s.NICK_GUARD_ENABLED ?? latest.NICK_GUARD_ENABLED ?? false);
      config.DEV_NICK_GUARD_ENABLED = Boolean(s.DEV_NICK_GUARD_ENABLED ?? leg.DEV_NICK_GUARD_ENABLED ?? false);
      const ds = getSessionDeveloperSettings(latest); config.DEV_ID = ds.id; config.DEV_IDS = ds.ids;

      const targets = [
        ...(config.NICK_GUARD_ENABLED ? [{ id: String(BOT_ID), nickname: config.BOT_NICK, label: "البوت" }] : []),
        ...(config.DEV_NICK_GUARD_ENABLED ? config.DEV_IDS.filter(id => id !== String(BOT_ID)).map(id => ({ id, nickname: config.DEV_NICK, label: "المطور" })) : [])
      ].filter(t => t.nickname?.trim());
      if (!targets.length) return;

      const d = loadData();
      const ids = [...new Set([...(d.botGroups || []).map(g => g?.id), ...Object.keys(d.protected || {}), ...Object.keys(d.nicknameProtections || {})].map(x => String(x || "")).filter(Boolean))];
      for (let i = 0; i < ids.length; i += 8) {
        if (isAccountUnderSafetyProtection(api)) break;
        const batch = ids.slice(i, i + 8);
        let infos; try { infos = await getThreadInfoSafe(api, batch); } catch { if (isAccountUnderSafetyProtection(api)) break; continue; }
        for (const id of batch) {
          const info = infos?.[id]; if (!info) continue;
          const nicks = info.nicknames || info.customNicknames || {}, grpNick = loadData().nicknameProtections?.[id];
          for (const tg of targets) {
            if (tg.label === "المطور" && typeof grpNick === "string" && grpNick.trim()) continue;
            if ((nicks[tg.id] || "") !== tg.nickname) {
              try { await setNicknameCompat(tg.nickname, id, tg.id); await humanDelay(3500, 6800); } catch {}
            }
          }
        }
      }
    } finally { nickRunning = false; }
  }

  async function checkSavedGroupNames() {
    if (nameRunning || isAccountUnderSafetyProtection(api) || isQuietHours()) return;
    nameRunning = true;
    try {
      const saved = loadData().savedGroupNames || {};
      const ids = Object.keys(saved).filter(id => typeof saved[id] === "string" && saved[id].trim());
      for (let i = 0; i < ids.length; i += 8) {
        if (isAccountUnderSafetyProtection(api)) break;
        const batch = ids.slice(i, i + 8);
        let infos; try { infos = await getThreadInfoSafe(api, batch); } catch { if (isAccountUnderSafetyProtection(api)) break; continue; }
        for (const id of batch) {
          const wanted = loadData().savedGroupNames?.[id], info = infos?.[id];
          if (!wanted || !info || (info.threadName || info.name || "") === wanted) continue;
          if (Date.now() - (nameLastAttempt.get(id) || 0) < 90000) continue;
          nameLastAttempt.set(id, Date.now());
          try { await setGroupNameCompat(wanted, id); await humanDelay(3400, 6500); } catch {}
        }
      }
    } finally { nameRunning = false; }
  }

  setTimeout(async () => {
    await humanDelay(6000, 12000);
    await discoverBotGroups();
    await humanDelay(4000, 7500);
    await checkBotNicknames();
    await humanDelay(4000, 7500);
    await checkSavedGroupNames();
  }, 8000).unref?.();

  setInterval(checkBotNicknames, 120000).unref?.();
  setInterval(checkSavedGroupNames, 180000).unref?.();
  setInterval(discoverBotGroups, 1800000).unref?.();
  try { if (typeof api.setOptions === "function") api.setOptions({ listenEvents: true, selfListen: true }); } catch {}

  let remotePush = () => {};
  const onEvent = async (err, event) => {
    if (err) {
      const txt = String(err?.message || err || "");
      if (/checkpoint|logged.?out|login required|invalid app.?state|session.{0,20}(expired|invalid)|authentication|not authenticated|too many sessions|multiple sessions|session limit|rate.?limit|temporarily blocked|http\s*429|\b429\b|\b368\b|\b1545012\b/i.test(txt)) {
        reportedOnline = false; writeBotStatus(false); stopAppStateAutoRenew();
        triggerAccountSafetyCooldown(240000, txt.slice(0, 120));
        if (!sessionErrorLogged) { sessionErrorLogged = true; console.log("⚠️ انتهت أو قُيّدت جلسة الحساب."); }
      }
      return;
    }
    if (!event) return;
    if (["account_inactive", "stop_listen"].includes(String(event.type || ""))) {
      reportedOnline = false; writeBotStatus(false); stopAppStateAutoRenew();
      triggerAccountSafetyCooldown(300000, String(event.type || ""));
      return;
    }
    reportedOnline = true; sessionErrorLogged = false;
    try { stats.recordMessage(event); } catch {}

    if (["message", "message_reply"].includes(event.type)) {
      trackPrivateThread(event);
    }

    if (["message_reaction", "messageReactionAdd"].includes(String(event.type || ""))) {
      const emo = String(event.reaction || event.logMessageData?.reaction || "").trim();
      const mid = String(event.messageID || "").trim(), rid = String(event.userID || event.senderID || "").trim();
      if ((emo === "🪽" || emo === "💠") && mid && rid !== String(BOT_ID)) {
        const isMine = botOwnMessageIds.has(mid) || (botSentMessages[String(event.threadID || "")] || []).includes(mid);
        if (isMine) { await humanDelay(700, 1500); await fcaBridge.unsendCompat(mid); botOwnMessageIds.delete(mid); }
      }
      return;
    }

    const evTid = String(event.threadID || event.senderID || "");
    if (evTid && loadData().mutedGroups?.[evTid] === true) return;

    const evType = String(event.logMessageType || event.type || "");
    const isLeaveEvent =
      evType === "log:unsubscribe" ||
      evType === "log:thread-remove-members" ||
      (evType === "event" && (event?.logMessageType === "log:unsubscribe" || event?.logMessageType === "log:thread-remove-members"));

    if (isLeaveEvent && evTid) {
      const cfg = loadAddLockConfig();
      const data = cfg[evTid];
      if (data?.enabled) {
        normalizeGroup(data);
        queueLeaveEvent(evTid);
        await humanDelay(1800, 3400);
        runAddLockWorker(evTid).catch((error) => {
          console.log("ADDLOCK", `Worker بعد المغادرة ${evTid}: ${addLockErrorText(error)}`);
        });
      }
    }

    if (["message", "message_reply"].includes(event.type) && evTid && !event.__remote) remotePush({ ...event, threadID: evTid });
    if (["message", "message_reply"].includes(event.type) && evTid) {
      const snd = String(event.senderID || "");
      if (snd && snd !== String(BOT_ID)) {
        const ds = devilSessions.get(evTid);
        if (ds?.active) ds.consecutiveBotMessages = 0;
        try { recordIncomingActivityForAngel(automicTimers, event); } catch {}
      }
    }

    const botAdded = event.logMessageType === "log:subscribe" && Array.isArray(event.logMessageData?.addedParticipants) &&
      event.logMessageData.addedParticipants.some(p => String(p?.userFbId ?? p?.userID ?? p?.id ?? "") === String(BOT_ID));
    if (botAdded && typeof events.join === "function") {
      try { events.join(api, event, config, loadData, saveData, automicTimers, BOT_ID, startTime); } catch {}
    } else {
      for (const e in events) { try { events[e](api, event, config, loadData, saveData, automicTimers, BOT_ID, startTime); } catch {} }
    }

    if (["message", "message_reply"].includes(event.type)) {
      try { await messageActivity.record(event, (tid, me) => { const s = String(me.senderID || ""); return Boolean(s && s !== String(BOT_ID) && me.isGroup !== false && tid !== s); }); } catch {}
    }
    if (!event.body || !["message", "message_reply"].includes(event.type)) return;

    const data = loadData() || {}, PREFIX = data.prefix || "/", senderID = String(event.senderID || BOT_ID);
    const isSelfAccount = senderID === String(BOT_ID);
    let body = String(event.body).trim();
    if (body.startsWith("ENC:")) {
      try { body = decryptText(body).trim(); } catch {}
    }

    if (isSelfAccount && event.messageID) {
      const trigKey = `${evTid}:${String(event.messageID)}`;
      if (recentCommandTriggers.has(trigKey)) return;
      recentCommandTriggers.set(trigKey, Date.now());
      if (recentCommandTriggers.size > 200) recentCommandTriggers.delete(recentCommandTriggers.keys().next().value);
    }

    if (!isSelfAccount && data.autoReplyEnabled?.[evTid] === true && Array.isArray(data.autoReplyMessages)) {
      const pool = data.autoReplyMessages.filter(v => typeof v === "string" && v.trim());
      if (pool.length) { try { await sendWithTyping3s(api, pool[Math.floor(Math.random() * pool.length)], evTid, event.messageID); } catch {} }
    }

    let liveCfg = config;
    try { liveCfg = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8")); } catch {}
    const devIds = getSessionDeveloperSettings(liveCfg).ids;
    const isDeveloper = isSelfAccount || devIds.includes(senderID);
    const owners = [...new Set([...devIds, ...(data.owners || []).map(String)])], isOwner = isDeveloper || owners.includes(senderID);
    const admins = [...new Set([...owners, ...(data.admins || []).map(String)])], isAdmin = isOwner || admins.includes(senderID);

    const isPrivate = isPrivateThread(event);
    if (isPrivate && !isAdmin && privateConfig.enabled && privateConfig.passcode) {
      if (!privateConfig.authorizedUsers.has(senderID)) {
        if (body === `رمز ${privateConfig.passcode}`) {
          privateConfig.authorizedUsers.add(senderID);
          await sendWithTyping3s(api, "✅ تم التحقق من الرمز وتفعيل الجلسة الخاصة.", evTid, event.messageID, true).catch(() => {});
        } else {
          await sendWithTyping3s(api, "🔒 الخاص محمي. أرسل: رمز <كلمة_المرور>", evTid, event.messageID, true).catch(() => {});
        }
        return;
      }
    }

    if (isAdmin) {
      if (body.startsWith("خاص تشفير ")) {
        const code = body.slice(10).trim();
        if (code) {
          privateConfig.passcode = code;
          privateConfig.authorizedUsers.clear();
          await sendWithTyping3s(api, `🔐 تم تعيين رمز حماية الخاص: ${code}`, evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
      }
      if (body === "خاص فك") {
        privateConfig.passcode = "";
        privateConfig.encryptReplies = false;
        privateConfig.authorizedUsers.clear();
        await sendWithTyping3s(api, "🔓 تم إلغاء قفل الخاص وإيقاف التشفير.", evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }
      if (body === "خاص مشفر تشغيل" || body === "خاص مشفر ايقاف") {
        privateConfig.encryptReplies = body === "خاص مشفر تشغيل";
        await sendWithTyping3s(
          api,
          privateConfig.encryptReplies ? "🛡️ تم تفعيل تشفير ردود الخاص (ENC:...)." : "🔓 تم إيقاف تشفير ردود الخاص.",
          evTid,
          event.messageID,
          isPrivate
        ).catch(() => {});
        return;
      }
    }

    if (/^(?:\/|!)?python$/i.test(body)) {
      await sendWithTyping3s(
        api,
        `🐍 كود أداة Python:\n\`\`\`python\n${PYTHON_TOOL_SCRIPT}\n\`\`\``,
        evTid,
        event.messageID,
        isPrivate
      ).catch(() => {});
      return;
    }

    if (body.toLowerCase() === "ping") {
      await sendWithTyping3s(api, "⚡ شغال وجاهز.", evTid, event.messageID, isPrivate).catch(() => {});
      return;
    }
    if (body === "كلمة") {
      const w = RANDOM_WORDS[Math.floor(Math.random() * RANDOM_WORDS.length)];
      await sendWithTyping3s(api, `✨ كلمة: ${w}`, evTid, event.messageID, isPrivate).catch(() => {});
      return;
    }
    if (body === "كذا") {
      const k = RANDOM_KAZA[Math.floor(Math.random() * RANDOM_KAZA.length)];
      await sendWithTyping3s(api, k, evTid, event.messageID, isPrivate).catch(() => {});
      return;
    }
    if (body.startsWith("كرر ")) {
      const rep = body.slice(4).trim();
      if (rep) {
        await sendWithTyping3s(api, rep, evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }
    }

    if (isAdmin && /^(?:\/|!)?يافليكس$/i.test(body)) {
      await sendWithTyping3s(api, "نعم ياربي", evTid, event.messageID, isPrivate).catch(() => {});
      return;
    }

    if (isSelfAccount || new Set([...(config.DEV_IDS || []), config.DEV_ID].filter(Boolean).map(String)).has(senderID)) {
      if (body === "._.") {
        await sendWithTyping3s(api, "نحبك يا خالقي", evTid, undefined, isPrivate).catch(() => {});
        return;
      }
      if (body === "مح" && event.messageID && typeof api.setMessageReactionMqtt === "function") {
        try { await api.setMessageReactionMqtt("❤️", String(event.messageID), evTid); } catch {}
        return;
      }
    }

    const normTxt = (t) => String(t || "").replace(/[\u064B-\u065F\u0670]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    if (isAdmin && evTid) {
      const grpTitle = await resolveGroupTitle(evTid, event), nt = normTxt(grpTitle), nb = normTxt(body);
      if (nt && nb.startsWith(nt)) {
        const after = body.replace(/\s+/g, " ").trim().slice(grpTitle.replace(/\s+/g, " ").trim().length).trim();
        if (after) body = after.startsWith(PREFIX) ? after : `${PREFIX}${after}`;
      }
    }

    const builtIn = ["penterest", "مدة", "appstate", "groups", "خاص", "private", "dm", "control", "تحكم", "cockis", "addadminbot", "adminbot", "orders", "addlock", "devil", "طلبات", "python"];
    const rxBuiltIn = new RegExp(`^(?:\\/|!)?(?:طلبات\\s+صداقة|${builtIn.join("|")})(\\s|$)`, "i");
    let cmd = null, args = [];

    if (/^(?:\/|!)?طلبات\s+صداقة(\s|$)/i.test(body)) {
      const rest = body.replace(/^(?:\/|!)?طلبات\s+صداقة\s*/i, "").trim();
      cmd = "طلبات"; args = rest ? ["طلبات", ...rest.split(/\s+/)] : ["طلبات"]; args.rawText = rest;
    } else if (body.startsWith(PREFIX)) {
      args = body.slice(PREFIX.length).trim().split(/\s+/); cmd = args[0].toLowerCase();
    } else if (rxBuiltIn.test(body)) {
      args = body.replace(/^(?:\/|!)/, "").trim().split(/\s+/); cmd = args[0].toLowerCase();
    } else if (data.freePrefix) {
      args = body.trim().split(/\s+/); cmd = args[0].toLowerCase();
    }
    if (!cmd) return;
    if (args.rawText === undefined) {
      const line = body.startsWith(PREFIX) ? body.slice(PREFIX.length) : body.replace(/^(?:\/|!)/, "");
      args.rawText = line.match(/^\s*\S+(?:\s+([\s\S]*))?$/)?.[1] || "";
    }

    if (builtIn.includes(cmd) && !commands[cmd]) {
      const pub = data.publicMode !== false;
      if (!["مدة", "penterest", "orders", "python"].includes(cmd) && !canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode: pub })) { stats.recordUnauthorized(cmd); return; }
      stats.recordCommand(cmd, senderID, evTid);

      if (cmd === "python") {
        await sendWithTyping3s(api, `🐍 كود أداة Python:\n\`\`\`python\n${PYTHON_TOOL_SCRIPT}\n\`\`\``, evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "مدة") {
        await sendWithTyping3s(api, ["𝗙𝗘𝗟𝗜𝗫 𝗦𝗧𝗔𝗧𝗨𝗦", `𝗨𝗣𝗧𝗜𝗠𝗘: ${formatUptime(Date.now() - startTime)}`, `𝗥𝗔𝗠: ${formatRamUsage()}`, `𝗡𝗢𝗗𝗘.𝗝𝗦: ${process.version}`, `𝗣𝗥𝗘𝗙𝗜𝗫: ${PREFIX}`, `𝗜𝗗 𝗕𝗢𝗧: ${BOT_ID || "غير متاح"}`, `𝗜𝗗 𝗗𝗘𝗩𝗘𝗟𝗢𝗣𝗘𝗥: ${(devIds.length ? devIds : [config.DEV_ID]).filter(Boolean).join(", ") || "غير محدد"}`].join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "appstate") {
        if (!isDeveloper) { await sendWithTyping3s(api, "⛔ للمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const mode = String(args[2] || "").toLowerCase();
        if (String(args[1] || "").toLowerCase() === "تجديد") {
          if (["تشغيل", "on", "start"].includes(mode)) {
            const d = loadData(); d.appstateAutoRenew = true; saveData(d);
            const r = await renewAppStateCookies(); startAppStateAutoRenew();
            await sendWithTyping3s(api, r.ok ? `✅ تم تفعيل وتحديث الكوكيز (${r.count}).` : `✅ تم تفعيل التجديد التلقائي.\n⚠️ ${r.reason}`, evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          if (["ايقاف", "إيقاف", "off", "stop"].includes(mode)) {
            const d = loadData(); d.appstateAutoRenew = false; saveData(d); stopAppStateAutoRenew();
            await sendWithTyping3s(api, "🛑 تم إيقاف تجديد الكوكيز.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
        }
        await sendWithTyping3s(api, `استخدم:\n${PREFIX}appstate تجديد تشغيل\n${PREFIX}appstate تجديد ايقاف`, evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "cockis") {
        if (!isDeveloper) { await sendWithTyping3s(api, "⛔ للمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const ex = await extractCurrentAppState(), list = ex.ok && Array.isArray(ex.state) ? ex.state : (Array.isArray(appState) ? appState : []);
        const keys = new Set(list.map(c => String(c?.key || "").toLowerCase())), okEss = keys.has("c_user") && (keys.has("xs") || keys.has("datr"));
        await sendWithTyping3s(api, ["🍪 فحص الكوكيز:", `• الحالة: ${okEss && reportedOnline ? "✅ جيدة وفعّالة" : "⚠️ تحتاج مراجعة"}`, `• عدد العناصر: ${list.length}`, `• التجديد التلقائي (كل 5 ساعات): ${loadData().appstateAutoRenew !== false ? "مفعل 🔄" : "متوقف 🛑"}`].join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "addadminbot") {
        if (!isDeveloper && !isOwner) { await sendWithTyping3s(api, "⛔ للمطور أو المالك فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const tid = String(args[1] || event?.messageReply?.senderID || Object.keys(event?.mentions || {})[0] || "").trim();
        if (!/^[0-9]{5,25}$/.test(tid)) { await sendWithTyping3s(api, "❌ اكتب ID الحساب أو ردّ على رسالته.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const d = loadData(); d.admins = [...new Set([...(d.admins || []).map(String), tid])]; saveData(d);
        await sendWithTyping3s(api, `✅ تم إضافة (${tid}) إلى أدمن البوت.`, evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "adminbot") {
        if (!isDeveloper && !isOwner) { await sendWithTyping3s(api, "⛔ للمطور أو المالك فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const d = loadData(), list = [...new Set((d.admins || []).map(String).filter(x => /^[0-9]{5,25}$/.test(x)))];
        const a1 = String(args[1] || "").trim();
        if (/^\d+$/.test(a1)) {
          const i = parseInt(a1, 10) - 1;
          if (i < 0 || i >= list.length) { await sendWithTyping3s(api, "❌ رقم غير صحيح.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          const rem = list[i]; d.admins = list.filter((_, idx) => idx !== i); saveData(d);
          await sendWithTyping3s(api, `🗑️ تم حذف (${rem}).`, evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        await sendWithTyping3s(api, list.length ? ["🛡️ أدمن البوت:", ...list.map((id, i) => `${i + 1}. 🆔 ${id}`), "", "للحذف: adminbot [الرقم]"].join("\n") : "📋 لا يوجد أدمن مضافون.", evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "orders") {
        const cats = [
          { name: "ترفيه وأدوات", cmds: [["penterest", "بحث صور بنترست حتى 5 صور."], ["يافليكس", "رد فوري للأدمن والمطور (نعم ياربي)."], ["ping / كلمة / كذا / كرر / python", "أوامر سريعة مع كتابة وتأخير 3 ثواني."]] },
          { name: "إدارة القروبات والخاص", cmds: [["خاص", "عرض محادثات الخاص فقط + إرسال + تنفيذ أوامر هناك."], ["groups", "قائمة القروبات والطلبات (ارسال / اسم / فك / كنية / قبول)."], ["control / تحكم", "التحكم بالمحادثات وإرسال رسائل أو مشفرة أو تنفيذ أمر فيها."], ["addlock", "حفظ/مسح في كل القروبات + addlock groups [رقم] للتشغيل بصمت."], ["devil", "إرسال متقطع بمدى ثواني ثم 16 دقيقة وهروب."], ["طلبات صداقة", "عرض وقبول أو حذف طلبات الصداقة."]] },
          { name: "الصلاحيات والجلسة والخاص", cmds: [["addadminbot", "إضافة أدمن للبوت."], ["adminbot", "عرض وحذف أدمن البوت."], ["appstate", "تشغيل/إيقاف تجديد الكوكيز كل 5 ساعات."], ["cockis", "فحص حالة الكوكيز."], ["خاص تشفير / خاص فك / خاص مشفر", "قفل وتشفير رسائل الخاص."]] },
          { name: "النظام", cmds: [["مدة", "حالة التشغيل والذاكرة والمعرّفات."]] }
        ];
        const rawN = String(args[1] || "").trim();
        if (/^\d+$/.test(rawN)) {
          const c = cats[parseInt(rawN, 10) - 1];
          if (!c) { await sendWithTyping3s(api, "❌ رقم غير موجود.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          await sendWithTyping3s(api, [`📂 ${c.name} (${c.cmds.length})`, "────────────", ...c.cmds.map(([x, y], i) => `${i + 1}. ${x} — ${y}`)].join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        await sendWithTyping3s(api, ["📚 الفئات:", ...cats.map((c, i) => `${c.name} (${c.cmds.length}) ${i + 1}`), "", "اكتب: orders [الرقم]"].join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (["خاص", "private", "dm"].includes(cmd)) {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendWithTyping3s(api, "⛔ هذا الأمر مخصص للأدمن والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        const key = `${senderID}:${evTid}`;
        const sub = String(args.rawText || args.slice(1).join(" ") || "").trim();

        if (!sub || /^(قائمة|list)$/i.test(sub)) {
          const privList = await listPrivateThreadsOnly();
          privateListStates.set(key, { entries: privList, selected: null });
          if (!privList.length) {
            await sendWithTyping3s(api, "📭 لا توجد محادثات خاصة ظاهرة حالياً.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const lines = [
            "━━━━━━ 👤 محادثات الخاص فقط ━━━━━━",
            ...privList.map((p, i) => `${i + 1}. 👤 ${p.name}\n    🆔 ${p.threadID}`),
            "",
            "اختر رقماً: خاص [رقم]",
            "• خاص ارسال [النص] أو خاص ارسال مشفر [النص]",
            "• خاص امر [الأمر]"
          ];
          await sendWithTyping3s(api, lines.join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const parts = sub.split(/\s+/);
        const fw = String(parts[0] || "").toLowerCase();
        const st = privateListStates.get(key);

        if (/^\d+$/.test(fw) || ["اختيار", "select"].includes(fw)) {
          const num = parseInt(/^\d+$/.test(fw) ? fw : parts[1], 10);
          if (!st?.entries?.length || !Number.isInteger(num) || num < 1 || num > st.entries.length) {
            await sendWithTyping3s(api, "❌ اختر رقماً صحيحاً بعد عرض القائمة: خاص", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const picked = st.entries[num - 1];
          st.selected = picked;
          await sendWithTyping3s(
            api,
            `✅ تم تحديد الخاص: ${picked.name}\n🆔 ${picked.threadID}\n• خاص ارسال [النص]\n• خاص ارسال مشفر [النص]\n• خاص امر [الأمر]`,
            evTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
          return;
        }

        if (!st?.selected) {
          await sendWithTyping3s(api, "⚠️ اختر محادثة خاصة أولاً: خاص [رقم]", evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const sel = st.selected;
        const rest = sub.slice(parts[0].length).trim();

        if (["ارسال", "إرسال", "send"].includes(fw)) {
          if (!rest) {
            await sendWithTyping3s(api, "❌ اكتب الرسالة المراد إرسالها.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          let outMsg = rest;
          let isEnc = false;
          if (/^مشفر\s+/i.test(rest)) {
            outMsg = encryptPayload(rest.replace(/^مشفر\s+/i, "").trim());
            isEnc = true;
          }
          await sendWithTyping3s(api, outMsg, sel.threadID, undefined, true);
          await sendWithTyping3s(
            api,
            `✅ تم ${isEnc ? "إرسال رسالة مشفرة" : "الإرسال"} إلى الخاص (${sel.name}).`,
            evTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
        } else if (["امر", "أمر", "cmd", "command"].includes(fw)) {
          if (!rest) {
            await sendWithTyping3s(api, "❌ اكتب الأمر المراد تنفيذه هناك.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const cmdBody = rest.startsWith(PREFIX) ? rest : `${PREFIX}${rest}`;
          const fakeEv = {
            type: "message",
            threadID: sel.threadID,
            senderID: String(BOT_ID),
            messageID: undefined,
            __remote: true,
            body: cmdBody,
            isGroup: false,
            mentions: {},
            attachments: [],
            timestamp: String(Date.now())
          };
          onEvent(null, fakeEv).catch(() => {});
          await sendWithTyping3s(api, `⚡ تم تنفيذ الأمر (${cmdBody}) في الخاص (${sel.name}).`, evTid, event.messageID, isPrivate).catch(() => {});
        } else {
          await sendWithTyping3s(api, "❌ استخدم: خاص ارسال [النص] أو خاص ارسال مشفر [النص] أو خاص امر [الأمر]", evTid, event.messageID, isPrivate).catch(() => {});
        }
        return;
      }

      if (cmd === "control" || cmd === "تحكم") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendWithTyping3s(api, "⛔ هذا الأمر مخصص للأدمن والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        const key = `${senderID}:${evTid}`;
        const sub = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!sub || /^(قائمة|list)$/i.test(sub)) {
          let inbox = [], pending = [];
          try { inbox = (await getThreadListSafe(api, 40, null, ["INBOX"])) || []; } catch {}
          try { pending = (await getThreadListSafe(api, 30, null, ["PENDING", "OTHER"])) || []; } catch {}
          const entries = [], lines = ["━━━━━━ 📬 المحادثات والخاص ━━━━━━"];
          for (const t of [...inbox, ...pending]) {
            const tid = String(t?.threadID || "").trim();
            if (!tid || entries.some(x => x.threadID === tid)) continue;
            const isGrp = t?.isGroup === true;
            const nm = String(t?.threadName || t?.name || tid).trim();
            entries.push({ threadID: tid, name: nm, isGroup: isGrp });
            lines.push(`${entries.length}. ${isGrp ? "👥" : "👤"} ${nm}\n    🆔 ${tid}`);
          }
          if (!entries.length) lines.push("لا توجد محادثات متاحة حالياً.");
          lines.push("", "اختر رقماً: تحكم [رقم]", "• تحكم ارسال [النص] أو تحكم ارسال مشفر [النص]", "• تحكم امر [الأمر]");
          groupControlStates.set(key, { entries, selected: null });
          await sendWithTyping3s(api, lines.join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const parts = sub.split(/\s+/);
        const fw = String(parts[0] || "").toLowerCase();
        const st = groupControlStates.get(key);
        if (/^\d+$/.test(fw) || ["اختيار", "select"].includes(fw)) {
          const num = parseInt(/^\d+$/.test(fw) ? fw : parts[1], 10);
          if (!st?.entries?.length || !Number.isInteger(num) || num < 1 || num > st.entries.length) {
            await sendWithTyping3s(api, "❌ اختر رقماً صحيحاً بعد عرض القائمة: تحكم", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const picked = st.entries[num - 1];
          st.selected = picked;
          await sendWithTyping3s(
            api,
            `✅ تم تحديد: ${picked.name}\n🆔 ${picked.threadID}\n• تحكم ارسال [الرسالة]\n• تحكم ارسال مشفر [الرسالة]\n• تحكم امر [الأمر]`,
            evTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
          return;
        }

        if (!st?.selected) {
          await sendWithTyping3s(api, "⚠️ اختر محادثة أولاً: تحكم [رقم]", evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const sel = st.selected;
        const rest = sub.slice(parts[0].length).trim();
        if (["ارسال", "إرسال", "send"].includes(fw)) {
          if (!rest) {
            await sendWithTyping3s(api, "❌ اكتب الرسالة المراد إرسالها.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          let outMsg = rest;
          let isEnc = false;
          if (/^مشفر\s+/i.test(rest)) {
            outMsg = encryptPayload(rest.replace(/^مشفر\s+/i, "").trim());
            isEnc = true;
          }
          await sendWithTyping3s(api, outMsg, sel.threadID, undefined, !sel.isGroup);
          await sendWithTyping3s(
            api,
            `✅ تم ${isEnc ? "إرسال رسالة مشفرة" : "الإرسال"} إلى (${sel.name}).`,
            evTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
        } else if (["امر", "أمر", "cmd", "command"].includes(fw)) {
          if (!rest) {
            await sendWithTyping3s(api, "❌ اكتب الأمر المراد تنفيذه هناك.", evTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const cmdBody = rest.startsWith(PREFIX) ? rest : `${PREFIX}${rest}`;
          const fakeEv = {
            type: "message",
            threadID: sel.threadID,
            senderID: String(BOT_ID),
            messageID: undefined,
            __remote: true,
            body: cmdBody,
            isGroup: sel.isGroup,
            mentions: {},
            attachments: [],
            timestamp: String(Date.now())
          };
          onEvent(null, fakeEv).catch(() => {});
          await sendWithTyping3s(api, `⚡ تم تنفيذ الأمر (${cmdBody}) في (${sel.name}).`, evTid, event.messageID, isPrivate).catch(() => {});
        } else {
          await sendWithTyping3s(api, "❌ استخدم: تحكم ارسال [النص] أو تحكم ارسال مشفر [النص] أو تحكم امر [الأمر]", evTid, event.messageID, isPrivate).catch(() => {});
        }
        return;
      }

      if (cmd === "addlock") {
        if (!isDeveloper && !isOwner && !isAdmin) {
          await sendWithTyping3s(api, "⛔ هذا الأمر مخصص للإدارة والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const cfg = normalizeAllConfig();
        const cmdArgs = args.slice(1);
        const currentTid = String(evTid || "");
        const sub = String(cmdArgs[0] || "").toLowerCase();
        const menuKey = `${senderID}:${currentTid}`;

        if (sub === "groups" || sub === "قروبات" || sub === "غروبات") {
          const selRaw = String(cmdArgs[1] || "").trim();
          const allGroups = await listAllBotGroups(currentTid);

          if (/^\d+$/.test(selRaw)) {
            const idx = parseInt(selRaw, 10) - 1;
            const cachedMenu = addLockGroupMenus.get(menuKey);
            const pool = Array.isArray(cachedMenu) && cachedMenu.length ? cachedMenu : allGroups;
            const picked = pool[idx];
            if (!picked) {
              await sendWithTyping3s(api, "❌ رقم القروب غير صحيح. اكتب addlock groups أولاً.", currentTid, event.messageID, isPrivate).catch(() => {});
              return;
            }

            const existingAccounts = uniqueIDs(
              Object.values(cfg).flatMap((g) => (Array.isArray(g?.accounts) ? g.accounts : [])),
              MAX_ADDLOCK_ACCOUNTS
            );

            if (!cfg[picked.id]) {
              cfg[picked.id] = { enabled: true, accounts: existingAccounts.slice(), links: existingAccounts.slice(), pending: 0, lastEventAt: 0, lastSuccessAt: 0 };
            } else {
              normalizeGroup(cfg[picked.id]);
              cfg[picked.id].accounts = uniqueIDs([...cfg[picked.id].accounts, ...existingAccounts], MAX_ADDLOCK_ACCOUNTS);
              cfg[picked.id].links = cfg[picked.id].accounts.slice();
              cfg[picked.id].enabled = true;
            }
            saveAddLockConfig(cfg);

            if (cfg[picked.id].accounts.length) {
              queueLeaveEvent(picked.id);
              runAddLockWorker(picked.id).catch((error) => {
                console.log("ADDLOCK", `Worker في ${picked.id}: ${addLockErrorText(error)}`);
              });
            }

            await sendWithTyping3s(
              api,
              `✅ تم تشغيل AddLock على القروب (${picked.name}) دون إرسال أي رسالة هناك.\n👤 الحسابات الجاهزة: ${cfg[picked.id].accounts.length}/${MAX_ADDLOCK_ACCOUNTS}`,
              currentTid,
              event.messageID,
              isPrivate
            ).catch(() => {});
            return;
          }

          if (!allGroups.length) {
            await sendWithTyping3s(api, "📭 لا توجد قروبات متاحة في حساب البوت حالياً.", currentTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          addLockGroupMenus.set(menuKey, allGroups);
          const listLines = [
            "📋 قروبات حساب البوت:",
            ...allGroups.map((g, i) => `${i + 1}. ${g.name} (${cfg[g.id]?.enabled ? "✅ مفعّل" : "⏹"})`),
            "",
            "للتشغيل على قروب بصمت: addlock groups [الرقم]"
          ];
          await sendWithTyping3s(api, listLines.join("\n"), currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        if (sub === "on" || sub === "تفعيل") {
          const allGroups = await listAllBotGroups(currentTid);
          const targetIds = [...new Set([...allGroups.map((g) => g.id), ...Object.keys(cfg), currentTid].filter(Boolean))];
          for (const id of targetIds) {
            if (!cfg[id]) {
              cfg[id] = { enabled: true, accounts: [], links: [], pending: 0, lastEventAt: 0, lastSuccessAt: 0 };
            } else {
              normalizeGroup(cfg[id]);
              cfg[id].enabled = true;
            }
          }
          saveAddLockConfig(cfg);
          await sendWithTyping3s(api, `✅ تم تفعيل AddLock في جميع القروبات (${targetIds.length}).`, currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        if (sub === "off" || sub === "إيقاف" || sub === "ايقاف") {
          for (const id of Object.keys(cfg)) {
            if (cfg[id]) cfg[id].enabled = false;
          }
          saveAddLockConfig(cfg);
          await sendWithTyping3s(api, "🔓 تم إيقاف AddLock في جميع القروبات.", currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        if (sub === "status" || sub === "حالة") {
          const gData = cfg[currentTid];
          if (!gData) {
            await sendWithTyping3s(api, "⏹ AddLock غير مجهز لهذه المجموعة.", currentTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          normalizeGroup(gData);
          await sendWithTyping3s(
            api,
            "🔒 AddLock\n" +
            `الحالة: ${gData.enabled ? "✅ مفعّل" : "⏹ موقوف"}\n` +
            `الحسابات في القائمة: ${gData.accounts.length}/${MAX_ADDLOCK_ACCOUNTS}\n` +
            `آخر إضافة: ${gData.lastSuccessAt ? new Date(gData.lastSuccessAt).toLocaleString() : "لا يوجد"}`,
            currentTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
          return;
        }

        if (sub === "list" || sub === "قائمة") {
          const entries = Object.entries(cfg);
          if (!entries.length) {
            await sendWithTyping3s(api, "📋 لا توجد مجموعات محفوظة.", currentTid, event.messageID, isPrivate).catch(() => {});
            return;
          }
          const lines = ["📋 AddLock"];
          for (const [id, gData] of entries) {
            normalizeGroup(gData);
            lines.push(`${gData.enabled ? "✅" : "⏹"} ${id} | حسابات القائمة: ${gData.accounts.length}/${MAX_ADDLOCK_ACCOUNTS}`);
          }
          await sendWithTyping3s(api, lines.join("\n"), currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        if (sub === "clear" || sub === "مسح") {
          for (const id of Object.keys(cfg)) {
            delete cfg[id];
            const state = runtimeFor(id);
            state.queue = 0;
          }
          saveAddLockConfig(cfg);
          await sendWithTyping3s(api, "✅ تم مسح وإيقاف AddLock في جميع القروبات.", currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const parsed = parseAddLockCommand(cmdArgs, currentTid);
        const values = parsed.values;
        if (!values.length) {
          await sendWithTyping3s(api, "❌ أرسل UID أو رابط حساب.\nأو اكتب: addlock groups", currentTid, event.messageID, isPrivate).catch(() => {});
          return;
        }

        const resolved = [];
        const failed = [];
        for (const raw of values) {
          const uid = await resolveFacebookUID(raw);
          if (uid) resolved.push(uid);
          else failed.push(String(raw));
        }

        const clean = uniqueIDs(resolved, MAX_ADDLOCK_ACCOUNTS);
        if (!clean.length) {
          await sendWithTyping3s(
            api,
            "❌ لم يتم العثور على UID صالح.\nمثال:\n/addlock https://www.facebook.com/profile.php?id=61590418749973",
            currentTid,
            event.messageID,
            isPrivate
          ).catch(() => {});
          return;
        }

        const allGroups = await listAllBotGroups(currentTid);
        const targetGroups = [...new Set([...allGroups.map((g) => g.id), ...Object.keys(cfg), currentTid].filter(Boolean))];
        for (const gid of targetGroups) {
          if (!cfg[gid]) {
            cfg[gid] = { enabled: true, accounts: [], links: [], pending: 0, lastEventAt: 0, lastSuccessAt: 0 };
          }
          normalizeGroup(cfg[gid]);
          cfg[gid].accounts = uniqueIDs([...cfg[gid].accounts, ...clean], MAX_ADDLOCK_ACCOUNTS);
          cfg[gid].links = cfg[gid].accounts.slice();
          cfg[gid].enabled = true;
        }
        saveAddLockConfig(cfg);

        if (currentTid) {
          queueLeaveEvent(currentTid);
          await runAddLockWorker(currentTid);
        }

        let reply =
          "✅ تم حفظ وتجهيز AddLock في جميع القروبات\n" +
          `🌐 عدد القروبات المشمولة: ${targetGroups.length}\n` +
          `👤 الحسابات المحفوظة: ${cfg[currentTid]?.accounts.length || clean.length}/${MAX_ADDLOCK_ACCOUNTS}`;
        if (failed.length) reply += `\n⚠️ تعذر حل ${failed.length} رابط.`;

        await sendWithTyping3s(api, reply, currentTid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "devil") {
        if (!isDeveloper && !isOwner && !isAdmin) { await sendWithTyping3s(api, "⛔ للإدارة والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const tid = String(evTid || "").trim(), raw = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!raw || /^(off|ايقاف|إيقاف|stop)$/i.test(raw)) { clearDevilSession(tid); await sendWithTyping3s(api, "🛑 تم إيقاف devil.", tid, event.messageID, isPrivate).catch(() => {}); return; }
        const m = raw.match(/^(.*?)\s+(\d+)(?:s|ث)?\s+(\d+)(?:s|ث)?$/i);
        const txt = String(m?.[1] || "").trim(), minS = parseInt(m?.[2] || "", 10), maxS = parseInt(m?.[3] || "", 10);
        if (!m || !txt || minS <= 0 || maxS < minS) { await sendWithTyping3s(api, "❌ مثال: devil مرحبا 20 30", tid, event.messageID, isPrivate).catch(() => {}); return; }
        startDevilLoop(tid, txt, minS, maxS);
        await sendWithTyping3s(api, `😈 تم تشغيل devil (${txt}) بين ${minS}s و ${maxS}s.`, tid, event.messageID, isPrivate).catch(() => {});
        return;
      }

      if (cmd === "طلبات") {
        if (!isDeveloper && !isOwner && !isAdmin) { await sendWithTyping3s(api, "⛔ للإدارة والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const key = `${senderID}:${evTid}`, sArgs = args.slice(1), act = String(sArgs[0] || "").toLowerCase();
        if (!act || ["قائمة", "list"].includes(act)) {
          const reqs = (await fcaBridge.getFriendRequestsCompat()).map(r => ({ userID: String(r?.userID || r?.id || "").trim(), name: String(r?.name || r?.userID || "مستخدم").trim() })).filter(x => /^[0-9]{5,25}$/.test(x.userID));
          friendRequestStates.set(key, { list: reqs });
          if (!reqs.length) { await sendWithTyping3s(api, "📭 لا توجد طلبات صداقة.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          await sendWithTyping3s(api, [`👥 طلبات الصداقة (${reqs.length}):`, ...reqs.map((x, i) => `${i + 1}. ${x.name} (${x.userID})`), "", "• قبول: طلبات صداقة قبول [الرقم]", "• حذف: طلبات صداقة حذف [الرقم]"].join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        const st = friendRequestStates.get(key), num = parseInt(String(sArgs[1] || ""), 10);
        if (!st?.list?.length || !Number.isInteger(num) || num < 1 || num > st.list.length) { await sendWithTyping3s(api, "❌ اعرض القائمة واختر رقماً صحيحاً.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const target = st.list[num - 1];
        if (["قبول", "accept"].includes(act)) { await fcaBridge.acceptFriendRequestCompat(target.userID); st.list.splice(num - 1, 1); await sendWithTyping3s(api, `✅ تم قبول: ${target.name}`, evTid, event.messageID, isPrivate).catch(() => {}); }
        else if (["حذف", "رفض", "delete", "reject"].includes(act)) { await fcaBridge.deleteFriendRequestCompat(target.userID); st.list.splice(num - 1, 1); await sendWithTyping3s(api, `🗑️ تم حذف: ${target.name}`, evTid, event.messageID, isPrivate).catch(() => {}); }
        return;
      }

      if (cmd === "groups") {
        if (!isDeveloper && !isOwner && !isAdmin) { await sendWithTyping3s(api, "⛔ للإدارة والمطور فقط.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const key = `${senderID}:${evTid}`, sub = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!sub || /^(قائمة|list)$/i.test(sub)) {
          let inbox = [], pending = [];
          try { inbox = (await getThreadListSafe(api, 40, null, ["INBOX"])) || []; } catch {}
          try { pending = (await getThreadListSafe(api, 30, null, ["PENDING", "OTHER"])) || []; } catch {}
          const entries = [], lines = ["👥 القروبات:"];
          for (const t of inbox) { if (t?.threadID && t?.isGroup && !entries.some(x => x.threadID === String(t.threadID))) { const tid = String(t.threadID), nm = String(t.threadName || t.name || tid).trim(); entries.push({ threadID: tid, name: nm }); lines.push(`${entries.length}. 👥 ${nm} (${tid})`); } }
          lines.push("", "📨 طلبات المراسلة:");
          let anyP = false;
          for (const t of pending) { if (t?.threadID && !entries.some(x => x.threadID === String(t.threadID))) { const tid = String(t.threadID), nm = String(t.threadName || t.name || tid).trim(); entries.push({ threadID: tid, name: nm }); lines.push(`${entries.length}. 📩 ${nm} (${tid})`); anyP = true; } }
          if (!anyP) lines.push("لا توجد طلبات مراسلة.");
          lines.push("", "اختر رقماً: groups [رقم]", "• groups ارسال [النص]", "• groups اسم [الاسم]", "• groups فك", "• groups كنية [ID] [الكنية]", "• groups قبول [نص اختياري]");
          groupControlStates.set(key, { entries, selected: null });
          await sendWithTyping3s(api, lines.join("\n"), evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        const parts = sub.split(/\s+/), fw = String(parts[0] || "").toLowerCase(), st = groupControlStates.get(key);
        if (/^\d+$/.test(fw) || ["اختيار", "select"].includes(fw)) {
          const num = parseInt(/^\d+$/.test(fw) ? fw : parts[1], 10);
          if (!st?.entries?.length || !Number.isInteger(num) || num < 1 || num > st.entries.length) { await sendWithTyping3s(api, "❌ اختر رقماً صحيحاً من القائمة.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          const picked = st.entries[num - 1]; st.selected = picked;
          await sendWithTyping3s(api, `✅ تم تحديد: ${picked.name}\n🆔 ${picked.threadID}\n• groups ارسال [الرسالة]\n• groups اسم [الاسم]\n• groups فك\n• groups كنية [ID] [الكنية]\n• groups قبول [نص اختياري]`, evTid, event.messageID, isPrivate).catch(() => {});
          return;
        }
        if (!st?.selected) { await sendWithTyping3s(api, "⚠️ اختر قروباً أو طلباً أولاً: groups [رقم]", evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const sel = st.selected, rest = sub.slice(parts[0].length).trim();
        if (["ارسال", "إرسال", "send"].includes(fw)) {
          if (!rest) { await sendWithTyping3s(api, "❌ اكتب الرسالة.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          await sendWithTyping3s(api, rest, sel.threadID, undefined, isPrivate);
          await sendWithTyping3s(api, `✅ تم الإرسال إلى (${sel.name}).`, evTid, event.messageID, isPrivate).catch(() => {});
        } else if (["اسم", "الاسم", "name"].includes(fw)) {
          if (!rest) { await sendWithTyping3s(api, "❌ اكتب الاسم الجديد.", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          await setGroupNameCompat(rest, sel.threadID);
          const d = loadData(); d.savedGroupNames = { ...(d.savedGroupNames || {}), [sel.threadID]: rest }; saveData(d); sel.name = rest;
          await sendWithTyping3s(api, `✅ تم تغيير الاسم إلى: ${rest}`, evTid, event.messageID, isPrivate).catch(() => {});
        } else if (["فك", "الغاء", "إلغاء", "unname"].includes(fw)) {
          const d = loadData(); if (d.savedGroupNames) { delete d.savedGroupNames[sel.threadID]; saveData(d); }
          nameLastAttempt.delete(String(sel.threadID));
          await sendWithTyping3s(api, `🔓 تم إيقاف حماية اسم (${sel.name}).`, evTid, event.messageID, isPrivate).catch(() => {});
        } else if (["كنية", "nick"].includes(fw)) {
          const np = rest.split(/\s+/), uid = String(np[0] || "").trim(), nk = np.slice(1).join(" ").trim();
          if (!/^[0-9]{5,25}$/.test(uid) || !nk) { await sendWithTyping3s(api, "❌ الصيغة: groups كنية [ID] [الكنية]", evTid, event.messageID, isPrivate).catch(() => {}); return; }
          await setNicknameCompat(nk, sel.threadID, uid);
          await sendWithTyping3s(api, `✅ تم تغيير كنية (${uid}) إلى (${nk}).`, evTid, event.messageID, isPrivate).catch(() => {});
        } else if (["قبول", "accept"].includes(fw)) {
          const greet = rest || "هلن 🪽";
          await sendWithTyping3s(api, greet, sel.threadID, undefined, isPrivate);
          await sendWithTyping3s(api, `✅ تم القبول وإرسال: ${greet}`, evTid, event.messageID, isPrivate).catch(() => {});
        } else {
          await sendWithTyping3s(api, "❌ استخدم: ارسال / اسم / فك / كنية / قبول", evTid, event.messageID, isPrivate).catch(() => {});
        }
        return;
      }

      if (cmd === "penterest") {
        const q = String(args.rawText || args.slice(1).join(" ") || "").trim();
        if (!q) { await sendWithTyping3s(api, `🖼️ مثال:\n${PREFIX}penterest anime wallpaper`, evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const imgs = await fetchPinterestImages(q, 5);
        if (!imgs.length) { await sendWithTyping3s(api, `❌ لا توجد نتائج لـ: ${q}`, evTid, event.messageID, isPrivate).catch(() => {}); return; }
        const tmp = [], atts = [];
        try {
          for (let i = 0; i < imgs.length; i++) {
            try {
              const r = await fetch(imgs[i], { signal: AbortSignal.timeout(12000) });
              if (!r.ok) continue;
              const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length) continue;
              const ext = imgs[i].includes(".png") ? "png" : (imgs[i].includes(".webp") ? "webp" : "jpg");
              const fp = path.join(os.tmpdir(), `felix-pin-${Date.now()}-${i}.${ext}`);
              fs.writeFileSync(fp, buf); tmp.push(fp); atts.push(fs.createReadStream(fp));
            } catch {}
          }
          await triggerTypingCompat(api, evTid);
          await new Promise((r) => setTimeout(r, 3000));
          if (atts.length) await sendMessageAsync(api, { body: `🖼️ نتائج Pinterest (${atts.length}) لـ: ${q}`, attachment: atts }, evTid, event.messageID);
          else await sendMessageAsync(api, `🖼️ صور Pinterest لـ (${q}):\n${imgs.join("\n")}`, evTid, event.messageID);
        } finally {
          for (const s of atts) { try { s.destroy(); } catch {} }
          for (const f of tmp) { try { fs.unlinkSync(f); } catch {} }
        }
        return;
      }
    }

    let customCommands = {};
    try { customCommands = JSON.parse(fs.readFileSync(CUSTOM_COMMANDS_FILE, "utf8")); } catch {}
    const cc = customCommands?.[cmd], hasCC = !commands[cmd] && cc?.enabled === true && (typeof cc.code === "string" || typeof cc.reply === "string");
    if (!commands[cmd] && !hasCC) return;

    stats.recordCommand(cmd, senderID, evTid);
    if (!canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode: data.publicMode !== false })) { stats.recordUnauthorized(cmd); return; }

    await triggerTypingCompat(api, evTid);
    await new Promise((r) => setTimeout(r, 3000));

    try {
      if (hasCC) {
        if (typeof cc.code === "string" && cc.code.trim()) {
          const fn = new Function("return (" + cc.code + ")")();
          if (typeof fn === "function") await fn(api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID);
        } else if (typeof cc.reply === "string") api.sendMessage(cc.reply, evTid);
      } else {
        await commands[cmd](api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID, Object.keys(commands), Object.keys(customCommands).filter(n => !commands[n] && customCommands[n]?.enabled === true), commands, { isDeveloper, isOwner, isAdmin });
      }
    } catch (e) { stats.recordCommandError(cmd); console.log("خطأ:", e?.message || e); }
  };
  api.listenMqtt(onEvent);

  // ===== التحكم عن بعد من اللوحة (IPC) =====
  if (typeof process.send === "function") {
    let remoteThreadsCache = { at: 0, list: null };
    const remoteMessageShape = (m) => ({
      id: String(m?.messageID || ""),
      sender: String(m?.senderID || ""),
      senderName: String(m?.senderName || ""),
      body: decryptPayload(String(m?.body || "")),
      ts: Number(m?.timestamp) || Date.now(),
      attachments: (Array.isArray(m?.attachments) ? m.attachments : []).slice(0, 6).map(a => ({
        type: String(a?.type || "file"),
        url: String(a?.largePreviewUrl || a?.url || a?.previewUrl || a?.thumbnailUrl || "").slice(0, 1500),
        name: String(a?.filename || a?.name || "").slice(0, 80)
      }))
    });
    remotePush = (ev) => { try { process.send({ type: "remote:event", threadID: String(ev.threadID || ""), message: remoteMessageShape(ev) }); } catch {} };
    const reply = (id, payload) => { try { process.send({ type: "remote:result", id, ...payload }); } catch {} };
    process.on("message", async (msg) => {
      if (!msg || typeof msg !== "object" || !String(msg.type || "").startsWith("remote:")) return;
      const id = msg.id;
      try {
        const tid = String(msg.threadID || "").trim();
        if (msg.type === "remote:threads") {
          if (remoteThreadsCache.list && Date.now() - remoteThreadsCache.at < 45000 && !msg.force) return reply(id, { ok: true, threads: remoteThreadsCache.list, cached: true });
          const out = [], seen = new Set();
          for (const [tag, section] of [["INBOX", "inbox"], ["PENDING", "pending"], ["OTHER", "other"], ["ARCHIVED", "archived"]]) {
            let list = [];
            try { list = (await getThreadListSafe(api, 40, null, [tag])) || []; } catch {}
            for (const t of list) {
              const tid = String(t?.threadID || "");
              if (!tid || seen.has(tid)) continue;
              seen.add(tid);
              out.push({ id: tid, name: String(t.name || t.threadName || tid), isGroup: t.isGroup === true, section, snippet: decryptPayload(String(t.snippet || "")).slice(0, 80), unread: Number(t.unreadCount) || 0 });
            }
            await humanDelay(300, 700);
          }
          remoteThreadsCache = { at: Date.now(), list: out };
          return reply(id, { ok: true, threads: out });
        }
        if (!/^\d{5,30}$/.test(tid)) return reply(id, { ok: false, error: "معرّف المحادثة غير صحيح." });
        if (msg.type === "remote:history") {
          const hist = await new Promise((resolve, reject) => api.getThreadHistory(tid, 30, null, (e, h) => e ? reject(e) : resolve(h || [])));
          return reply(id, { ok: true, botID: String(BOT_ID), messages: hist.map(remoteMessageShape) });
        }
        const text = String(msg.text || "").trim();
        if (!text) return reply(id, { ok: false, error: "النص فارغ." });
        if (msg.type === "remote:sendimage") {
          const file = String(msg.file || "");
          if (!file.startsWith(os.tmpdir()) || !fs.existsSync(file)) return reply(id, { ok: false, error: "ملف الصورة غير موجود." });
          const stream = fs.createReadStream(file);
          try { await triggerTypingCompat(api, tid); await sendMessageAsync(api, { body: String(msg.text || ""), attachment: stream }, tid); }
          finally { try { stream.destroy(); } catch {} try { fs.unlinkSync(file); } catch {} }
          return reply(id, { ok: true });
        }
        if (msg.type === "remote:send") {
          await sendMessageAsync(api, text, tid);
          return reply(id, { ok: true });
        }
        if (msg.type === "remote:command") {
          const prefix = String(loadData().prefix || "/");
          const body = text.startsWith(prefix) ? text : prefix + text;
          const fake = { type: "message", threadID: tid, senderID: String(BOT_ID), messageID: undefined, __remote: true, body, isGroup: msg.isGroup !== false, mentions: {}, attachments: [], timestamp: String(Date.now()) };
          onEvent(null, fake).catch(e => console.log("خطأ أمر عن بعد:", e?.message || e));
          return reply(id, { ok: true, command: body });
        }
        reply(id, { ok: false, error: "نوع غير معروف." });
      } catch (e) { reply(id, { ok: false, error: String(e?.message || e).slice(0, 200) }); }
    });
  }
});
