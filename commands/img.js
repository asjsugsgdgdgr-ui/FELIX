const axios = require("axios");
const fs    = require("fs");
const path  = require("path");
const yts   = require("yt-search"); // للبحث عن اسم في يوتيوب وجلب الغلاف كصورة

const CACHE_DIR = path.join(__dirname, "cache");

if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

function cleanFile(p) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
}

module.exports = {
    config: {
        name: "img",
        version: "1.0.0",
        hasPermssion: 0,
        credits: "Felix",
        description: "بحث وتحميل صورة",
        commandCategory: "Media",
        usages: "[اسم الصورة]",
        cooldowns: 10,
        aliases: ["صورة", "image"]
    },

    run: async function ({ api, event, args }) {
        const { threadID, messageID } = event;
        const query = args.join(" ").trim();

        if (!query) return api.sendMessage(
            "❌ اكتب ما تريد البحث عنه.\nمثال: img cat",
            threadID, messageID
        );

        let waitMsgID = null;
        try {
            const wi = await new Promise((res, rej) =>
                api.sendMessage(`🔍 جاري البحث عن صورة: ${query}...`, threadID, (e, i) => e ? rej(e) : res(i), messageID)
            );
            waitMsgID = wi.messageID;
        } catch {}

        let imageURL = "";

        try {
            // نستخدم يوتيوب لجلب صورة الغلاف (Thumbnail) كحل مبدئي
            // يمكنك تغيير هذا الجزء لاستخدام Google Images API لاحقاً
            const result = await yts(query);
            const video  = (result.videos || [])[0];
            if (!video) throw new Error("No results");

            imageURL = video.thumbnail;
        } catch {
            try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}
            return api.sendMessage("❌ لم يتم العثور على صورة.", threadID, messageID);
        }

        const tmpBase = path.join(CACHE_DIR, `img_${Date.now()}.jpg`);

        try {
            if (waitMsgID) { api.unsendMessage(waitMsgID); waitMsgID = null; }

            // تحميل الصورة من الرابط
            const response = await axios({
                method: "GET",
                url: imageURL,
                responseType: "stream"
            });

            const writer = fs.createWriteStream(tmpBase);
            response.data.pipe(writer);

            await new Promise((resolve, reject) => {
                writer.on("finish", resolve);
                writer.on("error", reject);
            });

        } catch (err) {
            try { if (waitMsgID) api.unsendMessage(waitMsgID); } catch {}
            cleanFile(tmpBase);
            return api.sendMessage("❌ تعذر تحميل الصورة.", threadID, messageID);
        }

        if (!fs.existsSync(tmpBase)) {
            return api.sendMessage(`❌ الملف لم يُوجد بعد التحميل.`, threadID, messageID);
        }

        try {
            await api.sendMessage({
                body: `🖼️ صورة: ${query}`,
                attachment: [fs.createReadStream(tmpBase)]
            }, threadID, messageID);
        } catch {
            api.sendMessage("❌ فشل إرسال الصورة.", threadID, messageID);
        }

        // حذف الصورة بعد 15 ثانية
        setTimeout(() => cleanFile(tmpBase), 15000);
    }
};