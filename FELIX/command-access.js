"use strict";

const DEVELOPER_ONLY_COMMANDS = new Set([
  "nm", "nick", "setbio", "bio", "changebio", "botbio",
  "setavatar", "avatar", "changeavatar", "botavatar",
  "command", "cmd",
  "open", "close", "addowner", "delowner", "out", "leave"
]);

const OWNER_ONLY_COMMANDS = new Set(["addadmin", "deladmin", "send", "restore"]);
const ADMIN_ONLY_COMMANDS = new Set([
  "setprefix", "reset", "angel", "autoreply", "admins", "admin", "adminlist", "ادمن", "engine", "محرك",
  "status", "settings", "logs", "backup"
]);

function canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin, publicMode }) {
  const name = String(cmd || "").toLowerCase();
  if (isDeveloper === true) return true;
  if (publicMode !== true) return false;
  if (DEVELOPER_ONLY_COMMANDS.has(name)) return false;
  if (OWNER_ONLY_COMMANDS.has(name)) return isOwner === true;
  if (ADMIN_ONLY_COMMANDS.has(name)) return isAdmin === true || isOwner === true;
  return true;
}

module.exports = {
  canExecuteCommand,
  DEVELOPER_ONLY_COMMANDS,
  OWNER_ONLY_COMMANDS,
  ADMIN_ONLY_COMMANDS
};
