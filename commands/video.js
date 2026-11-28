"use strict";
const videoBase = require("./mv");
const run = videoBase?.run;
async function video(api, event, args = [], startTime, loadData, saveData, timers, config, hosting, sent, botID) {
  if (typeof run !== "function") return api.sendMessage("أمر الفيديو غير متاح.", event.threadID);
  const queryArgs = Array.isArray(args) ? args.slice(1) : [];
  return run({ api, event, args: queryArgs, startTime, loadData, saveData, timers, config, hosting, sent, botID });
}
video.aliases = ["yt", "youtube"];
module.exports = video;
