"use strict";

module.exports = async (api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID, builtInCommandNames, customCommandNames, commands, access = {}) => {
  const threadID = String(event?.threadID || "");
  if (access.isDeveloper !== true) {
    if (threadID) await api.sendMessage("⛔ This command is developer-only.", threadID);
    return false;
  }

  const data = loadData() || {};
  data.publicMode = true;
  saveData(data);

  if (threadID) {
    await api.sendMessage(`🔓 ${config?.BOT_NAME || "FELIX"} is now open to everyone.`, threadID);
  }
  return true;
};

module.exports.aliases = [];
