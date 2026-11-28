"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("engine command handles message, interval, start, status, stop and clear", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "felix-engine-test-"));
  const oldDir = process.env.FELIX_DATA_DIR;
  const oldSession = process.env.FELIX_SESSION_ID;
  process.env.FELIX_DATA_DIR = dir;
  process.env.FELIX_SESSION_ID = "1";
  const resolved = require.resolve("../../commands/engine");
  delete require.cache[resolved];
  const engine = require("../../commands/engine");
  const messages = [];
  const api = { sendMessage(message, threadID, callback) { messages.push({ message, threadID }); callback?.(null, { messageID: "x" }); } };
  const event = { threadID: "987654321" };
  const invoke = (line, rawText) => engine(api, event, Object.assign(line.split(/\s+/), { rawText }));
  try {
    await invoke("engine message Hello world", "message Hello world");
    await invoke("engine interval 2s", "interval 2s");
    await invoke("engine start", "start");
    assert.ok(engine._test.active.has(event.threadID));
    await invoke("engine status", "status");
    assert.match(messages.at(-1).message, /Hello world/);
    await invoke("engine stop", "stop");
    assert.equal(engine._test.active.has(event.threadID), false);
    await invoke("engine clear", "clear");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "felix-engine.json"), "utf8"));
    assert.equal(saved[event.threadID], undefined);
  } finally {
    for (const id of [...engine._test.active.keys()]) engine._test.stop(id);
    delete require.cache[resolved];
    if (oldDir === undefined) delete process.env.FELIX_DATA_DIR; else process.env.FELIX_DATA_DIR = oldDir;
    if (oldSession === undefined) delete process.env.FELIX_SESSION_ID; else process.env.FELIX_SESSION_ID = oldSession;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
