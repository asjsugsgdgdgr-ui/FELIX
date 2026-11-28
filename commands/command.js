"use strict";

const fs = require("node:fs");
const path = require("node:path");

function loadCommands(target, commandDir = __dirname) {
  if (!target || typeof target !== "object") throw new Error("Active command table is unavailable");
  const files = fs.readdirSync(commandDir)
    .filter(file => file.endsWith(".js"))
    .sort((a, b) => a.localeCompare(b, "en"));

  const staged = {};
  const canonicalNames = new Set();
  const pendingAliases = [];

  for (const file of files) {
    const commandName = path.basename(file, ".js").trim().toLowerCase();
    if (!commandName) continue;
    if (canonicalNames.has(commandName)) throw new Error(`Duplicate command name:  ${commandName}`);
    const resolved = require.resolve(path.join(commandDir, file));
    delete require.cache[resolved];
    const exported = require(resolved);
    let handler = exported;
    if (exported && typeof exported === "object" && (typeof exported.onStart === "function" || typeof exported.run === "function" || typeof exported.onChat === "function")) {
      const legacy = exported;
      handler = function legacyCommandAdapter(api, event, args, startTime, loadData, saveData, timers, config) {
        const legacyApi = new Proxy(api, {
          get(target, property) {
            if (property === "sendMessage") {
              return (payload, threadID, third, fourth) => {
                if (typeof third === "function") return target.sendMessage(payload, threadID, third, fourth);
                const replyTo = (typeof third === "string" || typeof third === "number") ? third : fourth;
                return target.sendMessage(payload, threadID, undefined, replyTo);
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
        });
        const context = { api: legacyApi, event, args: Array.isArray(args) ? args.slice(1) : [], startTime, loadData, saveData, timers, config };
        if (typeof legacy.onStart === "function") return legacy.onStart(context);
        if (typeof legacy.run === "function") return legacy.run(context);
        return legacy.onChat(context);
      };
      handler.aliases = Array.isArray(legacy.config?.aliases) ? legacy.config.aliases : [];
    }
    if (typeof handler !== "function") throw new Error(`Command ${commandName} does not export a function, onStart, run, or onChat handler`);
    canonicalNames.add(commandName);
    staged[commandName] = handler;
    for (const alias of Array.isArray(handler.aliases) ? handler.aliases : []) {
      const aliasName = String(alias || "").trim().toLowerCase();
      if (aliasName) pendingAliases.push({ aliasName, handler, commandName });
    }
  }

  const aliasOwners = new Map();
  for (const { aliasName, handler, commandName } of pendingAliases) {
    if (canonicalNames.has(aliasName) && staged[aliasName] !== handler) {
      throw new Error(`Alias ${aliasName} conflicts with a canonical command`);
    }
    if (aliasOwners.has(aliasName) && aliasOwners.get(aliasName) !== handler) {
      throw new Error(`Alias ${aliasName} is assigned to more than one command`);
    }
    aliasOwners.set(aliasName, handler);
  }

  for (const [aliasName, handler] of aliasOwners) {
    if (!Object.prototype.hasOwnProperty.call(staged, aliasName)) {
      Object.defineProperty(staged, aliasName, {
        value: handler,
        enumerable: false,
        configurable: true,
        writable: true
      });
    }
  }

  // Commit only after every module and alias has passed validation.
  for (const key of Reflect.ownKeys(target)) delete target[key];
  for (const key of Reflect.ownKeys(staged)) {
    Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(staged, key));
  }

  return {
    commandCount: canonicalNames.size,
    aliasCount: aliasOwners.size,
    files: files.length
  };
}

async function command(api, event, args, _startTime, _loadData, _saveData,
  _timers, _config, _hosting, _sent, _botID, _builtIn = [], _custom = [], liveCommands) {
  if (String(args[1] || "").trim().toLowerCase() !== "load") {
    return api.sendMessage("Usage: /command load", event.threadID);
  }
  try {
    const result = loadCommands(liveCommands, __dirname);
    return api.sendMessage(
      `Commands validated and reloaded: ${result.commandCount} commands and ${result.aliasCount} aliases. No commands were executed during validation.`,
      event.threadID
    );
  } catch (error) {
    return api.sendMessage(
      `Command reload failed; active commands were kept.\nReason: ${String(error?.message || error).slice(0, 220)}`,
      event.threadID
    );
  }
}

command.aliases = ["cmd"];
module.exports = command;
module.exports.loadCommands = loadCommands;
