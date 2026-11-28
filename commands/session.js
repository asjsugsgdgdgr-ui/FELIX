"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const stats = require("../FELIX/stats");
const { renderSessionCard, durationLabel } = require("../FELIX/session-image");

const ROOT = path.resolve(__dirname, "..");
function getDataDir() { return path.resolve(process.env.FELIX_DATA_DIR || ROOT); }
function getCacheDir() { return path.join(getDataDir(), "session-cache"); }

function formatDuration(ms) {
  return durationLabel(Math.floor(Math.max(0, Number(ms) || 0) / 1000));
}

function readPanelStatus(now = Date.now()) {
  const file = path.join(getDataDir(), "felix-panel-status.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const timestamp = Number(data.timestamp || 0);
    const fresh = timestamp > 0 && now >= timestamp && now - timestamp <= 15000;
    const online = data.online === true && fresh;
    const uptimeSeconds = online
      ? Math.max(0, Number(data.uptimeSeconds) + Math.floor((now - timestamp) / 1000))
      : 0;
    return {
      online,
      stale: !fresh,
      uptimeSeconds,
      uptime: online ? formatDuration(uptimeSeconds * 1000) : "غير متاح",
      startedAt: data.startedAt || null,
      timestamp,
      sessions: Array.isArray(data.sessions) ? data.sessions : [],
      system: data.system && typeof data.system === "object" ? data.system : {}
    };
  } catch {
    return { online: false, stale: true, uptimeSeconds: 0, uptime: "غير متاح", sessions: [], system: {} };
  }
}

function cairoTime(date = new Date()) {
  return new Intl.DateTimeFormat("ar-EG", {
    timeZone: "Africa/Cairo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true
  }).format(date);
}

function sendWithAttachment(api, payload, threadID, replyToMessageID, filePath) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const stream = fs.createReadStream(filePath);
    const timeout = setTimeout(() => finish(new Error("انتهت مهلة إرسال صورة الجلسة.")), 60000);
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      stream.destroy();
      error ? reject(error) : resolve(info);
    };
    stream.once("error", finish);
    try {
      const result = api.sendMessage(
        { ...payload, attachment: [stream] },
        String(threadID),
        (error, info) => finish(error, info),
        replyToMessageID == null ? undefined : String(replyToMessageID)
      );
      if (result && typeof result.then === "function") {
        result.then(info => finish(null, info), error => finish(error));
      }
    } catch (error) {
      finish(error);
    }
  });
}

async function session(api, event, args, startTime, loadData, saveData, timers, config) {
  const threadID = String(event?.threadID || "");
  if (!threadID) return;
  let tempFile = "";
  try {
    const dataDir = getDataDir();
    const cacheDir = getCacheDir();
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    tempFile = path.join(cacheDir, `session-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);

    const now = Date.now();
    const panel = readPanelStatus(now);
    const summary = stats.summary("all") || {};
    const systemUptimeSeconds = Math.max(0, Number(panel.system.systemUptimeSeconds) || 0);
    const systemUptime = systemUptimeSeconds ? formatDuration(systemUptimeSeconds * 1000) : "غير متاح";
    const botName = String(config?.BOT_NAME || config?.BOT_NICK || "FELIX");
    const sessionId = String(process.env.FELIX_SESSION_ID || "1");
    const memory = process.memoryUsage();
    const memoryMB = (memory.rss / 1024 / 1024).toFixed(1);
    const capturedAt = cairoTime(new Date(now));
    const image = await renderSessionCard({
      sessionId,
      botName,
      online: true,
      panelOnline: panel.online,
      panelUptime: panel.uptime,
      systemUptime,
      system: panel.system,
      sessions: panel.sessions,
      capturedAt,
      messages: Number(summary.messages) || 0,
      commands: Number(summary.commands) || 0,
      activeUsers: Number(summary.activeUsers) || 0,
      activeGroups: Number(summary.activeGroups) || 0,
      errors: Number(summary.commandErrors) || 0,
      memoryMB,
      node: process.version,
      platform: `${os.platform()} ${os.arch()}`
    });
    await fs.promises.writeFile(tempFile, image, { mode: 0o600, flag: "wx" });

    const caption = [
      `👑 ${botName} — FELIX LIVE STATUS`,
      `🖥️ الواجهة: ${panel.online ? "متصلة" : "غير متاحة / لم يصل تحديث حديث"}`,
      `⏱️ مدة تشغيل الواجهة: ${panel.uptime}`,
      `🤖 حالة البوت: يعمل الآن · الجلسة ${sessionId}`,
      `🖥️ مدة تشغيل النظام: ${systemUptime}`,
      `💬 الرسائل: ${Number(summary.messages) || 0}`,
      `⚡ الأوامر: ${Number(summary.commands) || 0}`,
      `👥 المستخدمون النشطون: ${Number(summary.activeUsers) || 0}`,
      `🌐 المجموعات النشطة: ${Number(summary.activeGroups) || 0}`,
      `🧠 الذاكرة: ${memoryMB} MB`,
      `🕒 وقت التقاط الصورة: ${capturedAt}`
    ].join("\n");

    await sendWithAttachment(api, { body: caption }, threadID, event?.messageID, tempFile);
  } catch (error) {
    try { await api.sendMessage(`❌ تعذر إنشاء أو إرسال صورة الحالة: ${error?.message || error}`, threadID, event?.messageID); } catch {}
  } finally {
    if (tempFile) {
      try { await fs.promises.rm(tempFile, { force: true }); } catch (error) {
        console.error("[SESSION IMAGE CLEANUP]", error?.message || error);
      }
    }
  }
}

session.aliases = ["جلسة", "جلسه", "session"];
session._test = { formatDuration, readPanelStatus, sendWithAttachment, cairoTime };
module.exports = session;
