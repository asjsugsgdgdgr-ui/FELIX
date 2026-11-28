module.exports = {
  config: {
    name: "زواج",
    version: "1.0.0",
    hasPermssion: 0,
    credits: "Felix",
    description: "يجمعك مع فتاة عشوائية من المجموعة",
    commandCategory: "fun",
    usages: "زواج",
    cooldowns: 10,
    aliases: ["زوجني", "marry"]
  },

  run: async function ({ api, event }) {
    const { threadID, messageID, senderID } = event;

    try {
      // 1. جلب قائمة أعضاء المجموعة
      const threadInfo = await api.getThreadInfo(threadID);

      // فلترة الأعضاء: استبعاد البوت نفسه، واستبعاد المستخدم الحالي، واستبعاد الحسابات المحذوفة
      const members = threadInfo.userInfo.filter(user =>
        user.id !== senderID &&
        user.id !== api.getCurrentUserID() &&
        user.name !== "Facebook User"
      );

      if (members.length === 0) {
        return api.sendMessage("⚠️ لا يوجد أعضاء آخرون في المجموعة حالياً!", threadID, messageID);
      }

      // 2. اختيار عضو عشوائي
      const randomMember = members[Math.floor(Math.random() * members.length)];

      // 3. توليد نسبة توافق عشوائية
      const compatibility = Math.floor(Math.random() * 100) + 1; // من 1 إلى 100

      let status = "";
      let emoji = "";
      if (compatibility >= 90) {
        status = "توأم روحك! 😍";
        emoji = "💖";
      } else if (compatibility >= 70) {
        status = "تفاهم ممتاز جداً! 💕";
        emoji = "💘";
      } else if (compatibility >= 50) {
        status = "علاقة جيدة، تحتاج بعض العمل 💑";
        emoji = "💛";
      } else if (compatibility >= 30) {
        status = "صداقة أفضل من الحب 😅";
        emoji = "💔";
      } else {
        status = "اهرب فوراً! 🏃‍♂️💨";
        emoji = "🚫";
      }

      // شكل شريط النسبة
      const filled = Math.round(compatibility / 10);
      const empty = 10 - filled;
      const bar = "█".repeat(filled) + "░".repeat(empty);

      // 4. بناء الرسالة
      const message = `💍 **تم عقد القران!** 💍
━━━━━━━━━━━━━━━
👤 أنت: ${threadInfo.userInfo.find(u => u.id === senderID)?.name || "أنت"}
💖 الشريك: ${randomMember.name}
━━━━━━━━━━━━━━━
📊 **نسبة التوافق:**
[ ${bar} ] ${compatibility}%
${emoji} ${status}
━━━━━━━━━━━━━━━
𝐅𝐄𝐋𝐈𝐗 「🇩🇪」`;

      // إرسال الرسالة مع منشن للشريك
      return api.sendMessage({
        body: message,
        mentions: [{
          tag: randomMember.name,
          id: randomMember.id
        }]
      }, threadID, messageID);

    } catch (error) {
      console.error(error);
      return api.sendMessage("❌ حدث خطأ أثناء محاولة الزواج، جرب لاحقاً.", threadID, messageID);
    }
  }
};