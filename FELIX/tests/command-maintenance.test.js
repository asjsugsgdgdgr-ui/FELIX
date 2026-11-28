"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const commandModule = require("../../commands/command");
const commandAccess = require("../command-access");
const modules = require("../command-modules");
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) { if (request === "axios") return {}; if (request === "yt-search") return async () => ({ videos: [] }); return originalLoad.call(this, request, parent, isMain); };

test("all active command files load successfully and command names are English", () => {
  const active = {};
  const result = commandModule.loadCommands(active, path.resolve(__dirname, "../../commands"));
  assert.ok(result.commandCount >= 35);
  for (const name of Object.keys(active)) assert.match(name, /^[a-z][a-z0-9-]*$/i, name);
  assert.equal(typeof active.session, "function");
  assert.equal(typeof active.engine, "function");
  assert.equal(typeof active.mu, "function");
  assert.equal(active["أغنية"], active.mu);
  assert.equal(active["اغنية"], active.mu);
  assert.equal(active.bis, undefined);
  assert.equal(fs.existsSync(path.resolve(__dirname, "../../commands/download.js")), false);
  Module._load = originalLoad;
});

test("closed mode denies non-developers, including admins and owners", () => {
  assert.equal(commandAccess.canExecuteCommand({ cmd: "help", isDeveloper: false, isOwner: true, isAdmin: true, publicMode: false }), false);
});

test("public mode still protects developer and owner commands", () => {
  assert.equal(commandAccess.canExecuteCommand({ cmd: "nm", isDeveloper: false, isOwner: true, isAdmin: true, publicMode: true }), false);
  assert.equal(commandAccess.canExecuteCommand({ cmd: "addadmin", isDeveloper: false, isOwner: false, isAdmin: true, publicMode: true }), false);
  assert.equal(commandAccess.canExecuteCommand({ cmd: "addadmin", isDeveloper: false, isOwner: true, isAdmin: true, publicMode: true }), true);
  assert.equal(commandAccess.canExecuteCommand({ cmd: "leave", isDeveloper: false, isOwner: true, isAdmin: true, publicMode: true }), false);
  assert.equal(commandAccess.canExecuteCommand({ cmd: "محرك", isDeveloper: false, isOwner: false, isAdmin: false, publicMode: true }), false);
});

test("angel accepts Arabic seconds/minutes suffixes and English equivalents", () => {
  assert.equal(modules.parseInterval("5ث"), 5000);
  assert.equal(modules.parseInterval("2د"), 120000);
  assert.equal(modules.parseInterval("10s"), 10000);
  assert.equal(modules.parseInterval("3m"), 180000);
  assert.equal(modules.parseInterval("0ث"), null);
  assert.equal(modules.parseInterval("-1s"), null);
});

test("FELIX web panel and two-session interface are included in the full package", () => {
  const root = path.resolve(__dirname, "../..");
  assert.equal(fs.existsSync(path.join(root, "panel.js")), true);
  assert.equal(fs.existsSync(path.join(root, "public", "index.html")), true);
  assert.equal(fs.existsSync(path.join(root, "FELIX", "panel.js")), false);
});

test("legacy command reply IDs are translated to the FCA replyToMessage argument", async () => {
  const tempDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "felix-legacy-cmd-"));
  const source = `module.exports = { config: { aliases: ["legacy-alias"] }, onStart: async ({ api, event }) => api.sendMessage("hello", event.threadID, event.messageID) };`;
  fs.writeFileSync(path.join(tempDir, "legacy.js"), source);
  try {
    const target = {};
    commandModule.loadCommands(target, tempDir);
    const calls = [];
    const api = { sendMessage(payload, threadID, callback, replyTo) { calls.push({ payload, threadID, callback, replyTo }); return Promise.resolve({ messageID: "sent" }); } };
    await target.legacy(api, { threadID: "chat-1", messageID: "reply-1" }, ["legacy"], 0, () => ({}), () => {}, {}, {});
    assert.equal(calls[0].payload, "hello");
    assert.equal(calls[0].threadID, "chat-1");
    assert.equal(calls[0].callback, undefined);
    assert.equal(calls[0].replyTo, "reply-1");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
