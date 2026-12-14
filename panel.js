"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || ROOT);
fs.mkdirSync(DATA_DIR, { recursive: true });
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
if (!fs.existsSync(CONFIG_FILE)) {
  const exampleConfig = path.join(ROOT, "config.example.json");
  try {
    if (fs.existsSync(exampleConfig)) {
      fs.copyFileSync(exampleConfig, CONFIG_FILE, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(CONFIG_FILE, 0o600);
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PASSWORD = String(process.env.PANEL_PASSWORD || "");
const SESSION_IDS = ["1", "2"];
const PANEL_STARTED_AT = Date.now();
const PANEL_STATUS_FILE = path.join(DATA_DIR, "felix-panel-status.json");
let panelStatusTimer = null;
const COOKIE_NAME = "felix_panel";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const processes = new Map();
const output = new Map(SESSION_IDS.map(id => [id, []]));
const authSessions = new Map();
const loginAttempts = new Map();

if (Buffer.byteLength(PASSWORD, "utf8") < 12) {
  console.error("[PANEL] Set PANEL_PASSWORD to a private value of at least 12 bytes before starting.");
  process.exit(1);
}

function sessionPaths(id) {
  const suffix = id === "1" ? "" : id;
  return {
    appState: path.join(DATA_DIR, `appState${suffix}.json`),
    status: path.join(DATA_DIR, `bot-status${suffix}.json`),
    stats: path.join(DATA_DIR, `felix-stats${suffix}.json`),
    data: path.join(DATA_DIR, `data${suffix}.json`)
  };
}

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

function safeId(value) {
  const id = String(value || "");
  return SESSION_IDS.includes(id) ? id : null;
}

function pushLog(id, stream, value) {
  const lines = output.get(id);
  const text = String(value).replace(/\u001b\[[0-9;]*m/g, "").trimEnd();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    lines.push({ time: new Date().toISOString(), stream, text: line.slice(0, 1200) });
  }
  if (lines.length > 500) lines.splice(0, lines.length - 500);
}

function appendStream(id, stream, readable) {
  let pending = "";
  readable.setEncoding("utf8");
  readable.on("data", chunk => {
    pending += chunk;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() || "";
    for (const line of parts) pushLog(id, stream, line);
    if (pending.length > 5000) {
      pushLog(id, stream, pending.slice(0, 5000));
      pending = "";
    }
  });
  readable.on("end", () => {
    if (pending) pushLog(id, stream, pending);
  });
}

function validateAppState(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("ضع محتوى ملف appState أولاً.");
  }
  if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) {
    throw new Error("حجم ملف الجلسة أكبر من 1 ميغابايت.");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("محتوى appState ليس JSON صالحاً.");
  }
  const validArray = Array.isArray(parsed) && parsed.length > 0;
  const validObject = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length > 0;
  if (!validArray && !validObject) {
    throw new Error("ملف appState فارغ أو بصيغة غير مدعومة.");
  }
  return parsed;
}

function readStats(id) {
  const stats = readJson(sessionPaths(id).stats, {});
  const totals = stats && typeof stats.totals === "object" ? stats.totals : {};
  return {
    messages: Number(totals.messages) || 0,
    commands: Number(totals.commands) || 0,
    groups: Object.keys(stats.groups || {}).length,
    users: Object.keys(stats.users || {}).length
  };
}

function getStatus(id) {
  const child = processes.get(id);
  const paths = sessionPaths(id);
  const diskStatus = readJson(paths.status, {});
  const isRunning = Boolean(child && child.exitCode === null && child.signalCode === null);
  const startedAt = isRunning ? child.startedAt : null;
  const stats = readStats(id);
  return {
    id,
    running: isRunning,
    stopping: Boolean(isRunning && child.killed),
    pid: isRunning ? child.pid : null,
    botId: isRunning ? String(diskStatus.botId || "") : "",
    startedAt,
    uptimeSeconds: isRunning ? Math.max(0, Math.floor((Date.now() - child.startedMs) / 1000)) : 0,
    appStateExists: fs.existsSync(paths.appState),
    stats,
    recentLogs: (output.get(id) || []).slice(-4)
  };
}

function buildPanelStatus(online = true) {
  const now = Date.now();
  const uptimeSeconds = Math.max(0, Math.floor((now - PANEL_STARTED_AT) / 1000));
  const memoryMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const cpuList = os.cpus() || [];
  const cpuModel = cpuList[0]?.model || "غير معروف";
  const logicalCores = Math.max(1, cpuList.length || Number(os.availableParallelism?.()) || 1);
  const systemUptimeSeconds = Math.max(0, Math.floor(os.uptime()));
  const protectionLayers = [
    { id: "password", name: "كلمة مرور قوية", enabled: Buffer.byteLength(PASSWORD, "utf8") >= 12 },
    { id: "session", name: "جلسة دخول عشوائية", enabled: true },
    { id: "bruteforce", name: "تقييد محاولات الدخول", enabled: true },
    { id: "cookie", name: "HttpOnly + SameSite", enabled: true },
    { id: "headers", name: "رؤوس أمان HTTP", enabled: true },
    { id: "csp", name: "سياسة CSP للواجهة", enabled: true },
    { id: "bodylimit", name: "حد حجم الطلبات", enabled: MAX_BODY_BYTES > 0 },
    { id: "path", name: "منع اجتياز مسارات الملفات", enabled: true }
  ];
  return {
    service: "felix-panel",
    online: online === true,
    pid: process.pid,
    startedAt: new Date(PANEL_STARTED_AT).toISOString(),
    timestamp: now,
    uptimeSeconds,
    system: {
      node: process.version,
      platform: `${os.type()} ${os.release()}`,
      architecture: os.arch(),
      cpuModel,
      logicalCores,
      loadAverage: os.loadavg().map(value => Number(value.toFixed(2))),
      memoryMb,
      totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
      systemUptimeSeconds,
      uptimeSeconds,
      protectionLayers
    },
    sessions: SESSION_IDS.map(id => {
      const status = getStatus(id);
      return {
        id: status.id,
        running: status.running,
        stopping: status.stopping,
        uptimeSeconds: status.uptimeSeconds,
        startedAt: status.startedAt,
        stats: status.stats
      };
    })
  };
}

function persistPanelStatus(online = true) {
  const status = buildPanelStatus(online);
  try { writeJsonAtomic(PANEL_STATUS_FILE, status); }
  catch (error) { console.error("[PANEL STATUS]", error?.message || error); }
  return status;
}

function getSessionConfig(id) {
  const config = readJson(path.join(DATA_DIR, "config.json"), {});
  const session = config.SESSIONS && config.SESSIONS[id] && typeof config.SESSIONS[id] === "object"
    ? config.SESSIONS[id]
    : {};
  const baseIds = Array.isArray(config.DEV_IDS) ? config.DEV_IDS : [config.DEV_ID].filter(Boolean);
  const ids = Array.isArray(session.DEV_IDS)
    ? session.DEV_IDS
    : (session.DEV_ID ? [session.DEV_ID] : (id === "1" ? baseIds : []));
  return {
    botName: String(session.BOT_NAME || config.BOT_NAME || "FELIX"),
    developerIds: [...new Set(ids.map(String).filter(value => /^[0-9]{5,25}$/.test(value)))],
    developerNick: String(session.DEV_NICK || (id === "1" ? config.DEV_NICK : "") || ""),
    developerNicknameGuard: (session.DEV_NICK_GUARD_ENABLED ?? (id === "1" ? config.DEV_NICK_GUARD_ENABLED : undefined)) !== false
  };
}

function saveSessionConfig(id, body) {
  const configFile = path.join(DATA_DIR, "config.json");
  const config = readJson(configFile, {});
  if (!config.SESSIONS || typeof config.SESSIONS !== "object" || Array.isArray(config.SESSIONS)) config.SESSIONS = {};
  const current = config.SESSIONS[id] && typeof config.SESSIONS[id] === "object" ? config.SESSIONS[id] : {};

  const botName = String(body.botName ?? current.BOT_NAME ?? "").trim().slice(0, 80);
  const developerNick = String(body.developerNick ?? current.DEV_NICK ?? "").trim().slice(0, 100);
  const rawIds = Array.isArray(body.developerIds) ? body.developerIds : String(body.developerIds || "").split(/[\s,;]+/);
  const developerIds = [...new Set(rawIds.map(value => String(value).trim()).filter(Boolean))];
  if (developerIds.some(value => !/^[0-9]{5,25}$/.test(value))) {
    throw new Error("كل معرّفات المطورين يجب أن تكون أرقام فيسبوك من 5 إلى 25 رقماً.");
  }
  if (developerIds.length > 10) throw new Error("الحد الأقصى 10 معرّفات للمطورين لكل جلسة.");

  Object.assign(current, {
    BOT_NAME: botName || "FELIX",
    DEV_IDS: developerIds,
    DEV_ID: developerIds[0] || "",
    DEV_NICK: developerNick,
    NICK_GUARD_ENABLED: false,
    DEV_NICK_GUARD_ENABLED: body.developerNicknameGuard !== false
  });
  config.SESSIONS[id] = current;
  writeJsonAtomic(configFile, config);
  return getSessionConfig(id);
}

const restartHistory = new Map();
// ذاكرة الرسائل في اللوحة: تُملأ من أحداث البوت الحية، فلا نسأل فيسبوك إلا مرة عند فتح المحادثة.
const remoteBuffers = new Map();
function remoteBuffer(sessionId, threadID) {
  const key = `${sessionId}:${threadID}`;
  if (!remoteBuffers.has(key)) remoteBuffers.set(key, { primed: false, messages: [] });
  if (remoteBuffers.size > 80) remoteBuffers.delete(remoteBuffers.keys().next().value);
  return remoteBuffers.get(key);
}
function addRemoteMessage(sessionId, threadID, message) {
  const buf = remoteBuffer(sessionId, threadID);
  if (message.id && buf.messages.some(m => m.id === message.id)) return;
  buf.messages.push(message);
  if (buf.messages.length > 80) buf.messages.shift();
}
const lastRemoteSend = new Map();
const lastStartAt = new Map();
const remoteWaiters = new Map();
let remoteSeq = 0;
function remoteCall(sessionId, payload, timeoutMs = 45000) {
  const child = processes.get(sessionId);
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.connected) {
    return Promise.reject(new Error(`الجلسة ${sessionId} غير شغالة. شغّلها أولاً.`));
  }
  const id = `${Date.now()}-${++remoteSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { remoteWaiters.delete(id); reject(new Error("انتهت مهلة الرد من البوت.")); }, timeoutMs);
    remoteWaiters.set(id, { resolve, timer });
    child.send({ ...payload, id }, error => { if (error) { clearTimeout(timer); remoteWaiters.delete(id); reject(error); } });
  }).then(result => { if (!result.ok) throw new Error(result.error || "فشل التنفيذ."); return result; });
}

function startSession(id) {
  const current = processes.get(id);
  if (current && current.exitCode === null && current.signalCode === null) {
    throw new Error(`الجلسة ${id} تعمل بالفعل أو يجري إيقافها.`);
  }
  const lastStart = lastStartAt.get(id) || 0;
  if (Date.now() - lastStart < 30000) {
    throw new Error(`انتظر ${Math.ceil((30000 - (Date.now() - lastStart)) / 1000)} ثانية قبل إعادة تشغيل الجلسة ${id}؛ تسجيل الدخول المتكرر قد يسبب حظر الحساب.`);
  }
  lastStartAt.set(id, Date.now());
  const appStatePath = sessionPaths(id).appState;
  if (!fs.existsSync(appStatePath)) {
    throw new Error(`ملف جلسة ${id} غير موجود. ارفع appState أولاً.`);
  }
  validateAppState(fs.readFileSync(appStatePath, "utf8"));

  const child = spawn(process.execPath, [path.join(ROOT, "FELIX", "index.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      FELIX_SESSION_ID: id,
      FELIX_DATA_DIR: DATA_DIR
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true
  });
  child.on("message", msg => {
    if (msg && msg.type === "remote:event" && msg.threadID && msg.message) {
      addRemoteMessage(id, msg.threadID, msg.message);
      return;
    }
    if (msg && msg.type === "remote:result") {
      const waiter = remoteWaiters.get(msg.id);
      if (waiter) { remoteWaiters.delete(msg.id); clearTimeout(waiter.timer); waiter.resolve(msg); }
    }
  });
  child.startedMs = Date.now();
  child.startedAt = new Date(child.startedMs).toISOString();
  processes.set(id, child);
  pushLog(id, "panel", `تم تشغيل عملية الجلسة ${id} (PID ${child.pid || "..."}).`);
  appendStream(id, "stdout", child.stdout);
  appendStream(id, "stderr", child.stderr);
  child.on("error", error => pushLog(id, "error", `تعذر تشغيل العملية: ${error.message}`));
  child.on("exit", (code, signal) => {
    pushLog(id, "panel", `توقفت الجلسة. code=${code ?? "null"}, signal=${signal || "-"}`);
    if (processes.get(id) === child) processes.delete(id);
    // إعادة تشغيل تلقائية بحذر: كل تسجيل دخول جديد قد يسبب حظر/تقييد الحساب،
    // لذلك التأخير لا يقل عن دقيقتين، والحد 3 محاولات في الساعة، ثم نتوقف وننتظر المستخدم.
    if (!child.stopRequested && code !== 0) {
      const now = Date.now();
      const history = (restartHistory.get(id) || []).filter(t => now - t < 3600000);
      if (history.length >= 3) {
        pushLog(id, "panel", `توقفت الجلسة ${id} أكثر من مرة؛ أوقفت إعادة التشغيل التلقائية لحماية الحساب. شغّلها يدوياً بعد التأكد من الكوكيز.`);
        return;
      }
      history.push(now);
      restartHistory.set(id, history);
      const delay = 120000 * history.length;
      pushLog(id, "panel", `إعادة تشغيل تلقائية للجلسة ${id} بعد ${Math.round(delay / 1000)} ثانية.`);
      setTimeout(() => { if (!processes.get(id)) { try { startSession(id); } catch (e) { pushLog(id, "error", e.message); } } }, delay).unref?.();
    }
  });
  return getStatus(id);
}

function stopSession(id) {
  const child = processes.get(id);
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`الجلسة ${id} متوقفة بالفعل.`);
  }
  child.stopRequested = true;
  if (child.killed) return { stopping: true, id, alreadyStopping: true };
  child.kill("SIGTERM");
  pushLog(id, "panel", `تم إرسال أمر إيقاف للجلسة ${id}.`);
  const killer = setTimeout(() => {
    if (processes.get(id) === child && child.exitCode === null) {
      child.kill("SIGKILL");
      pushLog(id, "panel", `تم إنهاء الجلسة ${id} بالقوة بعد انتهاء المهلة.`);
    }
  }, 8000);
  killer.unref();
  return { stopping: true, id };
}

function parseCookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

function getAuthSession(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const item = authSessions.get(token);
  if (!item || item.expires < Date.now()) {
    authSessions.delete(token);
    return null;
  }
  item.expires = Date.now() + SESSION_TTL_MS;
  return token;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    ...headers
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("حجم الطلب أكبر من الحد المسموح."));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); }
      catch { reject(new Error("بيانات الطلب غير صالحة.")); }
    });
    req.on("error", reject);
  });
}

function checkExecutable(command, args = ["--version"]) {
  return new Promise(resolve => {
    let child;
    let output = "";
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child?.kill("SIGKILL"); } catch {}
      finish({ installed: false, version: "انتهت مهلة الفحص" });
    }, 4000);
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      child.stdout.on("data", chunk => { if (output.length < 300) output += chunk.toString(); });
      child.stderr.on("data", chunk => { if (output.length < 300) output += chunk.toString(); });
      child.once("error", () => finish({ installed: false, version: "غير مثبت" }));
      child.once("close", code => finish({ installed: code === 0, version: code === 0 ? output.trim().split(/\r?\n/)[0].slice(0, 100) : "غير جاهز" }));
    } catch {
      finish({ installed: false, version: "غير مثبت" });
    }
  });
}

function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const file = path.resolve(PUBLIC_DIR, `.${requested}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== path.join(PUBLIC_DIR, "index.html")) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  fs.readFile(file, (error, content) => {
    if (error) { res.writeHead(404); res.end("Not found"); return; }
    const ext = path.extname(file).toLowerCase();
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
    res.writeHead(200, {
      "Content-Type": types[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'"
    });
    res.end(content);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === "/health") return sendJson(res, 200, { ok: true, service: "felix-panel", uptimeSeconds: Math.floor(process.uptime()) });
  if (!pathname.startsWith("/api/")) return serveStatic(req, res, pathname);

  if (pathname === "/api/login" && req.method === "POST") {
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
    const recent = (loginAttempts.get(ip) || []).filter(time => Date.now() - time < 15 * 60 * 1000);
    if (recent.length >= 8) return sendJson(res, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
    const body = await readBody(req);
    if (!safeEqual(body.password || "", PASSWORD)) {
      recent.push(Date.now()); loginAttempts.set(ip, recent);
      return sendJson(res, 401, { error: "كلمة المرور غير صحيحة." });
    }
    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString("hex");
    authSessions.set(token, { expires: Date.now() + SESSION_TTL_MS });
    const secure = req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted;
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`
    });
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) authSessions.delete(token);
    return sendJson(res, 200, { ok: true }, { "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
  }

  const token = getAuthSession(req);
  if (!token) return sendJson(res, 401, { error: "انتهت الجلسة. سجّل الدخول مجدداً." });

  if (pathname === "/api/status" && req.method === "GET") {
    const panel = persistPanelStatus(true);
    const sessions = SESSION_IDS.map(getStatus);
    const totals = sessions.reduce((acc, item) => ({
      messages: acc.messages + item.stats.messages,
      commands: acc.commands + item.stats.commands
    }), { messages: 0, commands: 0 });
    return sendJson(res, 200, { sessions, totals, system: panel.system, panel });
  }

  if (pathname.startsWith("/api/remote/")) {
    const action = pathname.slice("/api/remote/".length);
    const q = url.searchParams;
    const body = req.method === "POST" ? await readBody(req) : {};
    const sessionId = String(body.session || q.get("session") || "1");
    if (!SESSION_IDS.includes(sessionId)) return sendJson(res, 400, { error: "جلسة غير معروفة." });
    const threadID = String(body.threadID || q.get("threadID") || "").trim();
    const text = String(body.text || "").slice(0, 4000);
    try {
      if (action === "threads" && req.method === "GET") return sendJson(res, 200, await remoteCall(sessionId, { type: "remote:threads", force: q.get("force") === "1" }));
      if (action === "history" && req.method === "GET") {
        const buf = remoteBuffer(sessionId, threadID);
        if (!buf.primed) {
          const result = await remoteCall(sessionId, { type: "remote:history", threadID });
          const live = buf.messages;
          buf.messages = result.messages.filter(m => !live.some(l => l.id && l.id === m.id)).concat(live).sort((a, b) => a.ts - b.ts);
          buf.primed = true;
          buf.botID = result.botID;
        }
        return sendJson(res, 200, { ok: true, botID: buf.botID || "", messages: buf.messages });
      }
      if ((action === "send" || action === "sendimage" || action === "command") && req.method === "POST") {
        // حد أدنى 1.5 ثانية بين الإرسالات من اللوحة لحماية الحساب من الحظر.
        const last = lastRemoteSend.get(sessionId) || 0;
        if (Date.now() - last < 1500) return sendJson(res, 429, { error: "أرسل ببطء: انتظر ثانية ونصف بين الرسائل." });
        lastRemoteSend.set(sessionId, Date.now());
      }
      if (action === "send" && req.method === "POST") return sendJson(res, 200, await remoteCall(sessionId, { type: "remote:send", threadID, text }));
      if (action === "sendimage" && req.method === "POST") {
        const match = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ""));
        if (!match) return sendJson(res, 400, { error: "صورة غير صالحة." });
        const file = path.join(os.tmpdir(), `felix-up-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${match[1] === "jpeg" ? "jpg" : match[1]}`);
        fs.writeFileSync(file, Buffer.from(match[2], "base64"), { mode: 0o600 });
        try { return sendJson(res, 200, await remoteCall(sessionId, { type: "remote:sendimage", threadID, text, file })); }
        catch (error) { try { fs.unlinkSync(file); } catch {} throw error; }
      }
      if (action === "command" && req.method === "POST") return sendJson(res, 200, await remoteCall(sessionId, { type: "remote:command", threadID, text, isGroup: body.isGroup !== false }));
      if (action === "img" && req.method === "GET") {
        let target;
        try { target = new URL(q.get("url") || ""); } catch { return sendJson(res, 400, { error: "رابط غير صالح." }); }
        if (target.protocol !== "https:" || !/(^|\.)(fbcdn\.net|facebook\.com|fbsbx\.com)$/i.test(target.hostname)) return sendJson(res, 400, { error: "مصدر الصورة غير مسموح." });
        const upstream = await fetch(target, { signal: AbortSignal.timeout(15000) });
        const type = String(upstream.headers.get("content-type") || "");
        if (!upstream.ok || !type.startsWith("image/")) return sendJson(res, 404, { error: "الصورة غير متاحة." });
        const buffer = Buffer.from(await upstream.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) return sendJson(res, 400, { error: "الصورة كبيرة." });
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
        return res.end(buffer);
      }
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
    return sendJson(res, 404, { error: "غير موجود." });
  }

  if (pathname === "/api/music/status" && req.method === "GET") {
    const ytdlp = await checkExecutable(process.env.YTDLP_PATH || "yt-dlp");
    const ffmpeg = await checkExecutable("ffmpeg", ["-version"]);
    let searchLibrary = { installed: false, version: "غير مثبت" };
    try {
      require.resolve("yt-search", { paths: [ROOT] });
      searchLibrary = { installed: true, version: "yt-search dependency loaded" };
    } catch {}
    return sendJson(res, 200, {
      searchLibrary,
      ytdlp,
      ffmpeg,
      ready: searchLibrary.installed && ytdlp.installed && ffmpeg.installed
    });
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([12])(?:\/(start|stop|restart|appstate|config|logs))?$/);
  if (sessionMatch) {
    const id = safeId(sessionMatch[1]);
    const action = sessionMatch[2] || "";
    if (!action && req.method === "GET") return sendJson(res, 200, getStatus(id));
    if (action === "config" && req.method === "GET") return sendJson(res, 200, getSessionConfig(id));
    if (action === "logs" && req.method === "GET") {
      const count = Math.min(250, Math.max(1, Number(url.searchParams.get("limit")) || 120));
      return sendJson(res, 200, { logs: output.get(id).slice(-count) });
    }
    if (action === "start" && req.method === "POST") {
      const status = startSession(id);
      return sendJson(res, 200, { ok: true, status });
    }
    if (action === "stop" && req.method === "POST") {
      return sendJson(res, 200, { ok: true, ...stopSession(id) });
    }
    if (action === "restart" && req.method === "POST") {
      const child = processes.get(id);
      if (child && child.exitCode === null && child.signalCode === null) {
        child.stopRequested = true;
        if (!child.killed) child.kill("SIGTERM");
        const waitForExit = timeoutMs => new Promise(resolve => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
          const timer = setTimeout(() => resolve(false), timeoutMs);
          child.once("exit", () => { clearTimeout(timer); resolve(true); });
        });
        let exited = await waitForExit(5000);
        if (!exited) {
          child.kill("SIGKILL");
          exited = await waitForExit(2000);
        }
        if (!exited) throw new Error(`تعذر إيقاف الجلسة ${id} لإعادة تشغيلها بأمان.`);
      }
      if (processes.get(id) === child) processes.delete(id);
      const status = startSession(id);
      return sendJson(res, 200, { ok: true, status });
    }
    if (action === "appstate" && req.method === "POST") {
      if (getStatus(id).running) return sendJson(res, 409, { error: "أوقف الجلسة قبل استبدال ملف تسجيل الدخول." });
      const body = await readBody(req);
      const raw = String(body.appState || "");
      validateAppState(raw);
      const target = sessionPaths(id).appState;
      const temp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temp, raw.trim() + "\n", { mode: 0o600 });
      fs.renameSync(temp, target);
      pushLog(id, "panel", "تم حفظ ملف appState الجديد بأمان.");
      return sendJson(res, 200, { ok: true, status: getStatus(id) });
    }
    if (action === "config" && req.method === "POST") {
      const body = await readBody(req);
      const config = saveSessionConfig(id, body);
      pushLog(id, "panel", "تم حفظ إعدادات الجلسة.");
      return sendJson(res, 200, { ok: true, config });
    }
  }

  return sendJson(res, 404, { error: "المسار غير موجود." });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch(error => {
    console.error("[PANEL]", error.message);
    if (!res.headersSent) sendJson(res, 400, { error: error.message || "حدث خطأ غير متوقع." });
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[PANEL] FELIX control panel listening on ${HOST}:${PORT}`);
  persistPanelStatus(true);
  panelStatusTimer = setInterval(() => persistPanelStatus(true), 2000);
  panelStatusTimer.unref?.();
  if (String(process.env.AUTO_START_SESSIONS || "true").toLowerCase() !== "false") {
    // لا نسجل دخول الجلستين في نفس اللحظة: فاصل 60 ثانية بينهما.
    SESSION_IDS.filter(id => fs.existsSync(sessionPaths(id).appState)).forEach((id, index) => {
      const timer = setTimeout(() => {
        try { if (!processes.get(id)) startSession(id); }
        catch (error) { pushLog(id, "panel", `تعذر التشغيل التلقائي: ${error.message}`); }
      }, index * 60000);
      timer.unref?.();
    });
  }
});

function shutdown() {
  if (panelStatusTimer) clearInterval(panelStatusTimer);
  persistPanelStatus(false);
  for (const [id, child] of processes) {
    pushLog(id, "panel", "إيقاف البوت بسبب إغلاق لوحة التحكم.");
    child.stopRequested = true;
    try { child.kill("SIGTERM"); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 9000).unref();
}
process.on("uncaughtException", e => console.error("[PANEL] uncaught:", e?.message || e));
process.on("unhandledRejection", e => console.error("[PANEL] rejection:", e?.message || e));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
