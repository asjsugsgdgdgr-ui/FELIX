"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const commandsDir = path.resolve(__dirname, "../../commands");

test("active command files use English identifiers only", () => {
  const files = fs.readdirSync(commandsDir).filter(name => name.endsWith(".js"));
  assert.ok(files.includes("nm.js"));
  assert.ok(files.includes("nick.js"));
  assert.ok(files.includes("angel.js"));
  assert.ok(files.includes("autoreply.js"));
  for (const name of files) assert.match(name, /^[a-z][a-z0-9-]*\.js$/i, name);
  for (const removed of ["جلسة.js", "محرك.js", "بيس.js"]) assert.equal(files.includes(removed), false);
});

test("help output contains the English command names", async () => {
  const help = require("../../commands/help");
  const output = [];
  await help({ sendMessage: value => output.push(String(value)) }, { threadID: "t" }, [], 0, () => ({ prefix: "/" }), null, null, null, null, null, null,
    ["owner", "nm", "nick", "angel", "autoreply", "ping", "chats", "status", "restore"], []);
  const value = output.join("\n");
  for (const command of ["/owner", "/nm", "/nick", "/angel", "/autoreply", "/ping", "/chats", "/status", "/restore"]) assert.match(value, new RegExp(command.replace("/", "\\/")));
});
