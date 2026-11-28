"use strict";

const sections = [
  ["👑 OWNER COMMANDS", [
    ["owner", "Show the primary owner/developer name and ID, plus any additional owners."],
    ["addowner [ID]", "Grant owner privileges to another Facebook account. Only the primary developer can do this."],
    ["delowner [ID]", "Remove an additional owner and revoke that account's owner privileges. The primary developer cannot be removed."],
    ["addadmin [ID]", "Add a bot administrator who can help manage permitted bot commands."],
    ["deladmin [ID]", "Remove an administrator and revoke their admin privileges."],
    ["admins", "Show the owner and administrator IDs registered for this bot."],
    ["setprefix [symbol]", "Change the character used at the start of commands, for example /setprefix !."],
    ["reset", "Reset this chat's group-specific protections and automation to their defaults. Global owners, admins and the prefix are kept."]
  ]],
  ["🤖 AUTOMATION COMMANDS", [
    ["nm [text]", "Save and protect a group name. The bot restores the saved name if someone changes it. Use /nm off to stop name protection."],
    ["nm off", "Stop group-name protection and remove the saved name."],
    ["nick [text]", "Set the chosen nickname for group members and keep restoring it automatically. The bot and developer accounts are excluded. Use /nick off to stop."],
    ["nick off", "Stop nickname protection and remove the saved nickname; current nicknames are not changed by the stop command."],
    ["angel [text] [min] [max]", "Send the chosen text repeatedly at random intervals between the minimum and maximum. Add ث for seconds or د for minutes, for example /angel Hello 10ث 2د. Also accepts s and m."],
    ["angel off", "Stop the random message sender in the current chat."],
    ["engine", "Manage the repeating-message engine: /engine message [text], /engine interval 30s, /engine start, /engine stop, /engine status, /engine clear."],
    ["autoreply [text 1 | text 2]", "Developer-only: save one or more reply texts separated by |. The bot randomly chooses one reply for each incoming message in chats where auto-reply is enabled."],
    ["autoreply on", "Enable random auto-replies in the current chat. A random saved reply is sent for every incoming message, including commands."],
    ["autoreply off", "Disable automatic replies in the current chat."],
    ["autoreply list", "Show the reply texts currently saved by the developer."],
    ["autoreply clear", "Developer-only: delete all saved auto-reply texts."],
    ["setavatar", "Change the bot's profile picture by replying to an image with this command, or by attaching an image."],
    ["out", "Make the bot leave the current group. This command is developer-only."]
  ]],
  ["💬 INTERACTION COMMANDS", [
    ["help", "Display the command list and explain how to use each command."],
    ["ping", "Measure the bot's response time and check whether it is responding."],
    ["info", "Show general information about the current chat, including its name, ID, type and member count."],
    ["id", "Show the current chat ID and your user ID, or the ID of a mentioned/provided user."],
    ["profile [ID]", "Show the selected user's profile information. You can provide a user ID or mention the user."],
    ["say [text]", "Make the bot send the exact text you provide."],
    ["time", "Show the current date and time in the Africa/Cairo time zone."],
    ["uptime", "Show how long the bot has been running, along with system and runtime statistics."],
    ["mu [song name]", "Search YouTube, prepare the audio as an MP3, and send it as a Messenger audio attachment. Arabic aliases: أغنية / اغنية."]
  ]],
  ["📋 CHAT MANAGEMENT COMMANDS", [
    ["chats", "List the conversations and groups returned by the bot's Facebook account."],
    ["chatinfo [ID]", "Show information about the current conversation, or provide a chat ID to inspect another conversation."],
    ["send [ID] [text]", "Send a text message to the specified conversation ID. Restricted to owners and the primary developer."],
    ["chathelp", "Display a short guide to the conversation-management commands."]
  ]],
  ["⚙️ BOT SETTINGS COMMANDS", [
    ["status", "Show whether the bot is online, its uptime, activity totals and active timers."],
    ["session", "Generate and send a fresh FELIX session-status PNG as an image attachment; the temporary file is deleted after sending."],
    ["settings", "Display the current bot settings, including prefix, public mode, nickname protection and auto-reply state."],
    ["prefix", "Show the command prefix currently in use."],
    ["logs", "Show command activity, error and unauthorized-command statistics."],
    ["backup", "Save a backup of the bot's settings and current configuration."],
    ["restore [file]", "Restore the latest settings backup, or specify a backup filename."],
    ["open", "Allow everyone to use public commands. Developer-only."],
    ["close", "Restrict command use to the primary developer. Developer-only."],
    ["setbio [text]", "Change the bot account's profile bio, or clear it with /setbio clear."],
    ["unsend", "Delete a bot message by replying to that message with this command."],
    ["command load", "Reload and validate command files without restarting the bot."]
  ]]
];

module.exports = (api, event, args, start, loadData, saveData, timers, config, hosting, sent, botID, builtins = [], custom = []) => {
  const prefix = String((loadData() || {}).prefix || "/");
  const available = new Set([...builtins, ...custom].map(String));
  const botName = String(config?.BOT_NAME || "𝐅̷̸̳̿𝐄̷̸̴̸̵̴̶̵̺̱̰𝐋̷̸̧̰̦̰𝐈̷̸̚𝐗̷̸̳̿ 『🇩🇪』");
  const lines = [`🪽━━━━━━━━━━ FELIX ━━━━━━━━━━👑`, "                    COMMAND GUIDE", "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"];
  for (const [title, entries] of sections) {
    const active = entries.filter(([name]) => available.has(name.split(/[\s/]/, 1)[0]));
    if (!active.length) continue;
    lines.push("", title, "────────────────────────────────────────");
    for (const [name, description] of active) lines.push(`${prefix}${name} — ${description}`);
  }
  const documented = sections.flatMap(([, entries]) => entries.map(([name]) => name.split(/[\s/]/, 1)[0]));
  const extra = [...new Set(custom)].filter(name => !documented.includes(name)).sort();
  if (extra.length) lines.push("", "CUSTOM COMMANDS", ...extra.map(name => `${prefix}${name}`));
  lines.push("", "DEVELOPER", `Name: ${config?.DEV_NAME || "FELIX DEVELOPER"}`, `Facebook: ${config?.DEV_PROFILE_URL || "غير محدد"}`);
  lines.push("", "MUSIC: /mu [song name] searches YouTube and sends an MP3 audio attachment. The server needs yt-dlp and FFmpeg.", "ENGINE: configure a message and interval before starting its repeated sends.", "ANGEL units: ث = seconds; د = minutes (s and m are also accepted).", "AUTO-REPLY: add reply choices separated by |, then enable it in a chat with /autoreply on. One random reply is sent for every incoming message.");
  return api.sendMessage(lines.join("\n"), event.threadID);
};
