"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const MAX_DURATION_SECONDS = 8 * 60;
const MAX_FILE_BYTES = 19 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 120000;

function getFelixDir() {
  return __dirname;
}

function getRootDir() {
  return path.resolve(getFelixDir(), "..");
}

function getDataDir() {
  return path.resolve(process.env.FELIX_DATA_DIR || getRootDir());
}

function getYtDlpPath() {
  return String(process.env.YTDLP_PATH || "yt-dlp").trim() || "yt-dlp";
}

function resolveCookiesFile() {
  const candidates = [
    process.env.YTDLP_COOKIES_FILE,
    process.env.COOKIES_FILE,
    path.join(getDataDir(), "cockis.txt"),
    path.join(getFelixDir(), "cockis.txt"),
    path.join(getRootDir(), "cockis.txt"),
    path.join(getDataDir(), "cookies.txt"),
    path.join(getFelixDir(), "cookies.txt"),
    path.join(getRootDir(), "cookies.txt")
  ]
    .map(p => String(p || "").trim())
    .filter(Boolean);

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {}
  }

  return "";
}

function sanitizeYtDlpError(rawError, code) {
  const text = String(rawError || "").trim();
  if (/sign in to confirm you.?re not a bot/i.test(text)) {
    return "يوتيوب يطلب تأكيد الحساب على عنوان السيرفر (أضف ملف cockis.txt لتجاوز الحظر).";
  }
  if (/http error 429|too many requests/i.test(text)) {
    return "تم تجاوز حد الطلبات مؤقتاً على يوتيوب، حاول لاحقاً.";
  }
  if (/video unavailable|private video|this video is not available/i.test(text)) {
    return "هذا المقطع غير متاح أو خاص على يوتيوب.";
  }
  return text.slice(-300) || `yt-dlp انتهى بالرمز ${code}.`;
}

function sendMessage(api, payload, threadID, replyToMessageID) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(info);
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة استجابة ماسنجر.")), 60000);
    try {
      const result = api.sendMessage(
        payload,
        String(threadID),
        (error, info) => finish(error, info),
        replyToMessageID == null ? undefined : String(replyToMessageID)
      );
      if (result && typeof result.then === "function") result.then(info => finish(null, info), finish);
    } catch (error) {
      finish(error);
    }
  });
}

function tryUnsend(api, messageID) {
  if (!messageID || typeof api?.unsendMessage !== "function") return;
  try {
    const result = api.unsendMessage(String(messageID));
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch {}
}

function runYtDlp(url, outputTemplate, options = {}) {
  const binary = options.binary || getYtDlpPath();
  const timeoutMs = Number(options.timeoutMs) || PROCESS_TIMEOUT_MS;
  const cookiesFile = options.cookiesFile !== undefined ? options.cookiesFile : resolveCookiesFile();
  const proxyUrl = String(options.proxy || process.env.YTDLP_PROXY || "").trim();

  const args = [
    url,
    "--no-playlist",
    "--no-progress",
    "--no-warnings",
    "--no-part",
    "--extract-audio",
    "--audio-format", "mp3",
    "--audio-quality", "5",
    "--format", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
    "--output", outputTemplate,
    "--socket-timeout", "25",
    "--retries", "2",
    "--fragment-retries", "2",
    "--max-filesize", `${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}M`
  ];

  if (cookiesFile) {
    args.push("--cookies", cookiesFile);
  }

  if (proxyUrl) {
    args.push("--proxy", proxyUrl);
  }

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }

    let stderr = "";
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve();
    };

    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish(new Error("تجاوز تنزيل الصوت الحد الزمني."));
    }, timeoutMs);

    child.stderr.on("data", chunk => {
      if (stderr.length < 10000) stderr += chunk.toString();
    });

    child.once("error", error => finish(new Error(`لم أجد yt-dlp على الخادم: ${error.message}`)));
    child.once("close", code => {
      if (code === 0) finish();
      else finish(new Error(sanitizeYtDlpError(stderr, code)));
    });
  });
}

async function loadSearch() {
  const loaded = require("yt-search");
  return typeof loaded === "function" ? loaded : loaded?.default;
}

async function musicCommand(api, event, args) {
  const threadID = String(event?.threadID || "");
  const messageID = event?.messageID == null ? undefined : String(event.messageID);
  const query = String(args?.rawText || args?.slice?.(1)?.join(" ") || "").trim();
  if (!threadID) return;
  if (!query) {
    return sendMessage(api, "🎵 اكتب اسم الأغنية.\nمثال: /mu Faded Alan Walker\nالاختصار العربي: /أغنية", threadID, messageID).catch(() => {});
  }

  let waitMessageID = null;
  let outputFile = "";
  let tempStem = "";
  let fallbackUrl = "";
  try {
    const waiting = await sendMessage(api, `🔎 أبحث عن الأغنية: ${query}`, threadID, messageID);
    waitMessageID = waiting?.messageID || null;

    const search = await loadSearch();
    if (typeof search !== "function") throw new Error("مكتبة البحث غير جاهزة.");
    const result = await search(query);
    const videos = Array.isArray(result?.videos) ? result.videos : [];
    const video = videos.find(item => item?.url && Number(item.seconds) > 0 && Number(item.seconds) <= MAX_DURATION_SECONDS);
    if (!video) {
      throw new Error(videos.length ? "لم أجد نسخة صوتية أقصر من 8 دقائق." : "لم يتم العثور على نتائج.");
    }
    fallbackUrl = String(video.url || "");

    tryUnsend(api, waitMessageID);
    waitMessageID = null;
    const downloading = await sendMessage(api, `⬇️ تم العثور عليها: ${String(video.title || query).slice(0, 100)}\nجارٍ تجهيز الملف الصوتي...`, threadID, messageID);
    waitMessageID = downloading?.messageID || null;

    const cacheDir = path.join(getDataDir(), "media-cache");
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const safeId = String(video.videoId || video.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || String(Date.now());
    const stem = `felix-song-${process.pid}-${Date.now()}-${safeId}`;
    tempStem = stem;
    const outputTemplate = path.join(cacheDir, `${stem}.%(ext)s`);

    await runYtDlp(video.url, outputTemplate);
    const candidates = fs.readdirSync(cacheDir)
      .filter(name => name.startsWith(stem) && /\.(mp3|m4a|opus|webm|wav)$/i.test(name))
      .map(name => path.join(cacheDir, name));
    outputFile = candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || "";
    if (!outputFile || !fs.existsSync(outputFile)) throw new Error("لم يظهر الملف الصوتي بعد انتهاء التحويل.");
    const stat = fs.statSync(outputFile);
    if (!stat.size || stat.size > MAX_FILE_BYTES) throw new Error("حجم الملف الصوتي أكبر من حد الإرسال المسموح.");

    tryUnsend(api, waitMessageID);
    waitMessageID = null;
    const title = String(video.title || query).slice(0, 180);
    const channel = String(video.author?.name || video.author || "YouTube").slice(0, 100);
    const seconds = Math.max(0, Number(video.seconds) || 0);
    const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const stream = fs.createReadStream(outputFile);
    try {
      await sendMessage(api, {
        body: `🎵 ${title}\n🎤 ${channel}\n⏱️ ${duration}\n\nFELIX MUSIC`,
        attachment: [stream]
      }, threadID, messageID);
    } finally {
      stream.destroy();
    }
  } catch (error) {
    tryUnsend(api, waitMessageID);
    waitMessageID = null;
    const message = `❌ تعذر إرسال الملف الصوتي: ${String(error?.message || error).slice(0, 300)}` +
      (fallbackUrl ? `\nيمكنك فتح نتيجة البحث من هنا:\n${fallbackUrl}` : "");
    try { await sendMessage(api, message, threadID, messageID); } catch (sendError) {
      console.log("[FELIX MUSIC ERROR]", sendError?.message || sendError);
    }
  } finally {
    tryUnsend(api, waitMessageID);
    const cacheDir = path.join(getDataDir(), "media-cache");
    if (tempStem && fs.existsSync(cacheDir)) {
      for (const name of fs.readdirSync(cacheDir)) {
        if (!name.startsWith(tempStem)) continue;
        try { await fs.promises.rm(path.join(cacheDir, name), { force: true }); } catch (error) {
          console.log("[FELIX MUSIC CLEANUP]", error?.message || error);
        }
      }
    } else if (outputFile) {
      try { await fs.promises.rm(outputFile, { force: true }); } catch (error) {
        console.log("[FELIX MUSIC CLEANUP]", error?.message || error);
      }
    }
  }
}

musicCommand.aliases = ["اغنية", "أغنية", "song", "music"];
musicCommand._test = { sendMessage, runYtDlp, getDataDir, getYtDlpPath, resolveCookiesFile, MAX_DURATION_SECONDS, MAX_FILE_BYTES };
module.exports = musicCommand;
