
const { invoke } = require("../FELIX/felix-command-utils");

function deleteAfterSixSeconds(api, sent) {
  const messageID = sent && sent.messageID;
  if (!messageID) return;

  setTimeout(() => {
    invoke(api, "unsendMessage", [String(messageID)]).catch(error => {
      console.log("Could not auto-delete confirmation:", error.message || error);
    });
  }, 6000);
}


async function sendAndDelete(api, message, threadID) {
  const sent = await api.sendMessage(message, threadID);
  deleteAfterSixSeconds(api, sent);
  return sent;
}

const command = async (api, event, args, startTime, loadData, saveData) => {
  const threadID = String(event.threadID || "");
  if (!threadID) return;

  const action = String(args[1] || "").trim().toLowerCase();
  const data = loadData() || {};
  const prefix = String(data.prefix || "/");

  if (!data.savedGroupNames || typeof data.savedGroupNames !== "object" || Array.isArray(data.savedGroupNames)) data.savedGroupNames = {};

  if (["off", "stop"].includes(action)) {
    delete data.savedGroupNames[threadID];
    saveData(data);

    return api.sendMessage(
      "🛑 Group name protection stopped.\nSaved group name removed.",
      threadID
    );
  }

  const newName = args.slice(1).join(" ").trim();

  if (!newName) {
    return api.sendMessage(
      "🛡️ Group name protection\n\n" +
      "✏️ Set and protect a group name:\n" +
      `${prefix}nm [new name]\n\n` +
      "🛑 Stop protection:\n" +
      `${prefix}nm off\n\n` +
      `🔤 English command: ${prefix}nm\n` +
      "🛡️ The saved name is automatically restored if it changes.",
      threadID
    );
  }

  data.savedGroupNames[threadID] = newName;
  saveData(data);

  // التغيير الأول بصمت: لا تظهر أي رسالة خطأ إن فشل، والحماية تعيد المحاولة.
  try { await api.gcname(newName, threadID); } catch (e) {}
  if (event.messageID) try { await api.setMessageReactionMqtt?.("✅", String(event.messageID), threadID); } catch (e) {}
};


command.aliases = [];
module.exports = command;
