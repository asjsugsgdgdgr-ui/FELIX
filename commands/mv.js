const { spawn } = require("child_process");
const yts        = require("yt-search");
const fs         = require("fs");
const path       = require("path");

const CACHE_DIR  = path.join(path.resolve(process.env.FELIX_DATA_DIR || path.resolve(__dirname, "..")), "media-cache");
const YTDLP      = process.env.YTDLP_PATH || "yt-dlp";
const MAX_MINS   = 15; // تم رفع الحد إلى 15 دقيقة للفيديوهات (يمكنك تعديله)

if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

function cleanFile(p) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
}

function secToTime(s) {
    const m = Math.floor(s / 60), sec = s % 60;
    return `${m}:${String(sec).padStart(2, "0")}`;
}

function downloadVideo(url, outPath) {
    return new Promise((resolve, reject) => {
        const args = [
            url,
            "--format", "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best", // أفضل جودة mp4
            "--output", outPath,
            "--no-playlist",
            "--socket-timeout", "30",
            "--retries", "3"
        ];

        const proc = spawn(YTDLP, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let stderr = "";
        let settled = false;
        const timeout = setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} finish(new Error("Timeout")); }, 300000);
        const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timeout); error ? reject(error) : resolve(value); };
        proc.stderr.on("data", d => { if (stderr.length < 5000) stderr += d.toString(); });
        proc.on("close", code => {
            // الفيديو قد يُحفظ بصيغة mp4
            const finalPath = outPath.endsWith(".mp4") ? outPath : outPath + ".mp4";
            if (code === 0 && (fs.existsSync(outPath) || fs.existsSync(finalPath))) {
                finish(null, fs.existsSync(outPath) ? outPath : finalPath);
            } else {
                finish(new Error(`yt-dlp exited ${code}: ${stderr.slice(-300)}`));
            }
        });
        proc.on("error", finish);
    });
}

module.exports = {
    config: {
        name: "mv", // اختصار movie/video
        version: "3.0.0",
        hasPermssion: 0,
        credits: "Van",
        description: "بحث وتحميل فيديو من يوتيوب",
        commandCategory: "Media",
        usages: "[اسم الفيديو]",
        cooldowns: 20,
        aliases: ["فيديو"]
    },

    run: async function ({ api, event, args }) {
        const { threadID, messageID } = event;
        const query = args.join(" ").trim();

        if (!query) return api.sendMessage(
            "❌ اكتب اسم الفيديو.\nمثال: mv faded",
            threadID, messageID
        );

        let waitMsgID = null;
        try {
            const wi = await new Promise((res, rej) =>
                api.sendMessage(`🔍 جاري البحث: ${query}...`, threadID, (e, i) => e ? rej(e) : res(i), messageID)
            );
            waitMsgID = wi.messageID;
        } catch {}

        let videoURL = "", videoTitle = query, videoDuration = 0, videoChannel = "";

        try {
            const result = await yts(query);
            const videos = (result.videos || []).filter(v => v.seconds > 0 && v.seconds <= MAX_MINS * 60);
            const video  = videos[0] || (result.videos || [])[0];
            if (!video) throw new Error("No results");

            videoURL      = video.url;
            videoTitle    = video.title  || query;
            videoChannel  = video.author && video.author.name ? video.author.name : "";
            videoDuration = video.seconds || 0;
        } catch {
            try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}
            return api.sendMessage("❌ لم يتم العثور على نتائج.", threadID, messageID);
        }

        if (videoDuration > MAX_MINS * 60) {
            try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}
            return api.sendMessage(
                `❌ الفيديو طويل جداً (${secToTime(videoDuration)}). الحد الأقصى ${MAX_MINS} دقيقة.`,
                threadID, messageID
            );
        }

        try {
            if (waitMsgID) { api.unsendMessage(waitMsgID); waitMsgID = null; }
            const wi2 = await new Promise((res, rej) =>
                api.sendMessage(`⬇️ جاري تحميل الفيديو: ${videoTitle}`, threadID, (e, i) => e ? rej(e) : res(i), messageID)
            );
            waitMsgID = wi2.messageID;
        } catch {}

        const tmpBase = path.join(CACHE_DIR, `mv_${Date.now()}.mp4`);
        let finalPath = null;

        try {
            finalPath = await downloadVideo(videoURL, tmpBase);
        } catch (err) {
            try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}
            return api.sendMessage(
                `❌ تعذر تحميل الفيديو: "${videoTitle}"\nجرّب اسمًا آخر أو فيديو أقصر.`,
                threadID, messageID
            );
        }

        try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}

        if (!finalPath || !fs.existsSync(finalPath)) {
            cleanFile(tmpBase);
            return api.sendMessage(`❌ الملف لم يُوجد بعد التحميل.`, threadID, messageID);
        }

        const stream = fs.createReadStream(finalPath);
        try {
            await new Promise((resolve, reject) => {
                let settled = false;
                const finish = error => { if (settled) return; settled = true; clearTimeout(timer); stream.destroy(); error ? reject(error) : resolve(); };
                const timer = setTimeout(() => finish(new Error("Upload timeout")), 120000);
                stream.once("error", finish);
                try {
                    const result = api.sendMessage({
                        body: `🎬 ${videoTitle}\n🎤 ${videoChannel}\n⏱ ${secToTime(videoDuration)}`,
                        attachment: [stream]
                    }, threadID, error => finish(error), messageID);
                    if (result?.then) result.then(() => finish(), finish);
                } catch (error) { finish(error); }
            });
        } catch {
            try { await api.sendMessage("❌ فشل إرسال الفيديو (قد يكون حجمه كبيراً جداً لماسنجر).", threadID); } catch {}
        } finally {
            cleanFile(finalPath);
        }
    }
};