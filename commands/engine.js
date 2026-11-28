"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseInterval, longTimeout } = require("../FELIX/command-modules");

const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || path.resolve(__dirname, ".."));
const DATA_FILE = path.join(DATA_DIR, `felix-engine${process.env.FELIX_SESSION_ID === "2" ? "2" : ""}.json`);
const active = new Map();

function readAll() {
  try {
    const value = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
function saveAll(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temp = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temp, DATA_FILE);
}
function stop(threadID) {
  const job = active.get(threadID);
  if (job) { job.stopped = true; job.timer?.clear(); active.delete(threadID); }
  return Boolean(job);
}
function send(api, threadID, message, replyTo) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error, info) => { if (done) return; done = true; clearTimeout(timeout); error ? reject(error) : resolve(info); };
    const timeout = setTimeout(() => finish(new Error("Message send timed out")), 30000);
    try {
      const result = api.sendMessage(message, threadID, (error, info) => finish(error, info), replyTo);
      if (result?.then) result.then(info => finish(null, info), finish);
    } catch (error) { finish(error); }
  });
}
function normalizeRaw(args) {
  let raw = typeof args?.rawText === "string" ? args.rawText.trim() : args.slice(1).join(" ").trim();
  if (/^(engine|محرك)(\s|$)/i.test(raw)) raw = raw.replace(/^(engine|محرك)\s*/i, "").trim();
  return raw;
}

async function engine(api, event, args = []) {
  const threadID = String(event?.threadID || "");
  if (!threadID) return;
  const data = readAll();
  const item = data[threadID] && typeof data[threadID] === "object" ? data[threadID] : { text: "", intervalMs: 0 };
  data[threadID] = item;
  const raw = normalizeRaw(args);
  const [action, ...rest] = raw.split(/\s+/);
  const value = rest.join(" ").trim();
  const cmd = String(action || "help").toLowerCase();

  if (["رسالة", "message", "نص"].includes(cmd)) {
    if (!value) return send(api, threadID, "اكتب النص بعد message. مثال: /engine message مرحباً");
    item.text = raw.slice(action.length).trim();
    saveAll(data);
    return send(api, threadID, `تم حفظ الرسالة:\n${item.text}`);
  }
  if (["وقت", "interval", "time"].includes(cmd)) {
    const interval = parseInterval(value);
    if (!interval || interval < 1000) return send(api, threadID, "صيغة الوقت غير صحيحة. أمثلة: 30s أو 5m أو 2د (الحد الأدنى ثانية واحدة).");
    item.intervalMs = interval;
    saveAll(data);
    const old = active.get(threadID);
    if (old && item.text) {
      stop(threadID);
      schedule(api, threadID, item);
    }
    return send(api, threadID, `تم ضبط الفاصل: ${Math.round(interval / 1000)} ثانية.`);
  }
  if (["تشغيل", "start", "on"].includes(cmd)) {
    if (!item.text) return send(api, threadID, "لا توجد رسالة محفوظة. استخدم /engine message [text].");
    if (!Number.isFinite(item.intervalMs) || item.intervalMs < 1000) return send(api, threadID, "حدد الفاصل أولاً: /engine interval 30s.");
    stop(threadID);
    schedule(api, threadID, item);
    return send(api, threadID, `تم تشغيل المحرك. سيرسل الرسالة كل ${Math.round(item.intervalMs / 1000)} ثانية.`);
  }
  if (["ايقاف", "إيقاف", "stop", "off"].includes(cmd)) {
    const wasRunning = stop(threadID);
    return send(api, threadID, wasRunning ? "تم إيقاف المحرك. الإعدادات محفوظة." : "المحرك متوقف بالفعل.");
  }
  if (["حذف", "clear", "delete"].includes(cmd)) {
    stop(threadID);
    delete data[threadID];
    saveAll(data);
    return send(api, threadID, "تم حذف رسالة المحرك وإعداداته.");
  }
  if (["حالة", "status"].includes(cmd)) {
    return send(api, threadID, `حالة المحرك: ${active.has(threadID) ? "يعمل" : "متوقف"}\nالرسالة: ${item.text || "غير محفوظة"}\nالفاصل: ${item.intervalMs ? `${Math.round(item.intervalMs / 1000)} ثانية` : "غير مضبوط"}`);
  }
  return send(api, threadID, "أوامر المحرك:\n/engine message [text]\n/engine interval 30s\n/engine start\n/engine stop\n/engine status\n/engine clear");
}
function schedule(api, threadID, item) {
  const job = { stopped: false, timer: null };
  active.set(threadID, job);
  const tick = () => {
    if (job.stopped || active.get(threadID) !== job) return;
    job.timer = longTimeout(async () => {
      if (job.stopped || active.get(threadID) !== job) return;
      try { await send(api, threadID, item.text); }
      catch (error) { console.error("[FELIX ENGINE]", error?.message || error); }
      tick();
    }, item.intervalMs);
  };
  tick();
}
engine.aliases = ["محرك"];
engine._test = { readAll, saveAll, normalizeRaw, active, stop, parseInterval };
module.exports = engine;
