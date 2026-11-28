"use strict";
const { send, invoke } = require("../FELIX/felix-command-utils");

async function command(api, event, args) {
  const value = args.slice(1).join(" ").trim();
  const clear = value.toLowerCase() === "clear";
  if (!value) return send(api, event, "Usage: /setbio [text] or /setbio clear");
  if (typeof api.changeBio !== "function") return send(api, event, "Bio changes are not supported by the current FCA library.");
  try {
    await invoke(api, "changeBio", [clear ? "" : value]);
    return send(api, event, clear ? "Bot bio cleared." : "Bot bio updated.");
  } catch (error) {
    return send(api, event, `Bio update failed: ${String(error.message || error).slice(0, 160)}`);
  }
}
command.aliases = ["bio", "changebio", "botbio"];
module.exports = command;
