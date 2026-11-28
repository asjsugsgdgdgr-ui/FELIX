module.exports = {
  config: {
    name: "kick",
    version: "1.0.0",
    hasPermssion: 1, // 1 = أدمن مجموعة
    credits: "Felix",
    description: "طرد عضو من المجموعة",
    commandCategory: "admin",
    usages: "[بالرد على العضو]",
    cooldowns: 5
  },
  run: async function ({ api, event, args }) {
    const { threadID, messageID, type, messageReply, mentions } = event;
    let targetID;

    if (type === "message_reply") {
      targetID = messageReply.senderID;
    } else if (Object.keys(mentions).length > 0) {
      targetID = Object.keys(mentions)[0];
    } else if (args[0]) {
      targetID = args[0];
    }

    if (!targetID) return api.sendMessage("⚠️ يرجى الرد على رسالة الشخص أو كتابة آيديه.", threadID, messageID);

    try {
      await api.removeUserFromGroup(targetID, threadID);
      // لا حاجة لإرسال رسالة لأن البوت سيطرده
    } catch (e) {
      return api.sendMessage("❌ فشل الطرد. تأكد من أن البوت أدمن وأن الآيدي صحيح.", threadID, messageID);
    }
  }
};