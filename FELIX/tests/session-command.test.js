"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const session = require("../../commands/session");

test("session sends an image attachment and removes its temporary copy after callback", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "felix-session-test-"));
  const oldDataDir = process.env.FELIX_DATA_DIR;
  process.env.FELIX_DATA_DIR = dir;
  try {
    const now = Date.now();
    fs.writeFileSync(path.join(dir, "felix-panel-status.json"), JSON.stringify({
      online: true, timestamp: now, uptimeSeconds: 3600,
      startedAt: new Date(now - 3600000).toISOString(),
      system: { systemUptimeSeconds: 7200, cpuModel: "Test CPU", logicalCores: 8, architecture: "x64", node: "v24", platform: "Linux", totalMemoryMb: 16000, loadAverage: [0.2, 0.3, 0.4], protectionLayers: [{ name: "تشفير الجلسة", enabled: true }] },
      sessions: [{ id: "1", running: true }, { id: "2", running: false }]
    }));
    let captured;
    let imageBuffer = Buffer.alloc(0);
    const api = { sendMessage(payload, threadID, callback, replyTo) {
      captured = { payload, threadID, replyTo };
      assert.equal(fs.existsSync(path.join(dir, "session-cache")) , true);
      assert.equal(payload.attachment.length, 1);
      const stream = payload.attachment[0];
      assert.equal(typeof stream.pipe, "function");
      const chunks = [];
      stream.on("data", chunk => chunks.push(chunk));
      stream.on("end", () => { imageBuffer = Buffer.concat(chunks); callback(null, { messageID: "sent-image" }); });
      stream.resume();
    }};
    await session(api, { threadID: "12345", messageID: "reply-1" }, ["session"], Date.now() - 5000, () => ({}), () => {}, {}, { BOT_NAME: "FELIX" });
    assert.equal(captured.threadID, "12345");
    assert.match(captured.payload.body, /مدة تشغيل الواجهة: 1 ساعة/);
    assert.match(captured.payload.body, /مدة تشغيل النظام: 2 ساعة/);
    assert.doesNotMatch(captured.payload.body, /مدة تشغيل البوت/);
    assert.match(captured.payload.body, /وقت التقاط الصورة/);
    assert.equal(imageBuffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(fs.existsSync(path.join(dir, "session-cache")) ? fs.readdirSync(path.join(dir, "session-cache")).length : 0, 0);
  } finally {
    if (oldDataDir === undefined) delete process.env.FELIX_DATA_DIR;
    else process.env.FELIX_DATA_DIR = oldDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session removes temporary image after send failure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "felix-session-fail-"));
  const oldDataDir = process.env.FELIX_DATA_DIR;
  process.env.FELIX_DATA_DIR = dir;
  try {
    const api = { sendMessage(payload, threadID, callback) { callback(new Error("simulated send failure")); } };
    await session(api, { threadID: "12345" }, ["session"], Date.now(), () => ({}), () => {}, {}, {});
    assert.equal(fs.existsSync(path.join(dir, "session-cache")) ? fs.readdirSync(path.join(dir, "session-cache")).length : 0, 0);
  } finally {
    if (oldDataDir === undefined) delete process.env.FELIX_DATA_DIR;
    else process.env.FELIX_DATA_DIR = oldDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session image is a freshly rendered PNG and changes with each capture", async () => {
  const { renderSessionCard, buildSvg } = require("../session-image");
  const base = { online: true, panelOnline: true, panelUptime: "2H 3M", systemUptime: "3 أيام", system: { cpuModel: "Test CPU", logicalCores: 8, architecture: "x64", node: "V24", platform: "LINUX", totalMemoryMb: 16000, loadAverage: [0.2, 0.3, 0.4], protectionLayers: [{ name: "كلمة مرور قوية", enabled: true }, { name: "تقييد الدخول", enabled: false }] }, messages: 123, commands: 45, activeUsers: 6, activeGroups: 3, errors: 1, memoryMB: "88.4", sessions: [{ id: "1", running: true }, { id: "2", running: false }] };
  const svg = buildSvg({ ...base, capturedAt: "2026-11-28 12:00:00" });
  assert.match(svg, /مدة تشغيل الواجهة/);
  assert.match(svg, /حالة الجلستين/);
  assert.match(svg, /مدة تشغيل النظام/);
  assert.match(svg, /طبقات حماية FELIX/);
  assert.match(svg, /Test CPU/);
  assert.match(svg, /الأنوية المنطقية: 8/);
  assert.match(svg, /تقييد الدخول · غير مفعّلة/);
  assert.doesNotMatch(svg, /مدة تشغيل البوت/);
  const png1 = await renderSessionCard({ ...base, capturedAt: "2026-11-28 12:00:00" });
  const png2 = await renderSessionCard({ ...base, capturedAt: "2026-11-28 12:00:02", messages: 124 });
  assert.equal(png1.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(png1.length > 5000);
  assert.notDeepEqual(png1, png2, "a new timestamp and current stats produce a new image");
});


test("statistics are stored separately for the two FELIX sessions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "felix-stats-sessions-"));
  try {
    for (const id of ["1", "2"]) {
      const result = spawnSync(process.execPath, ["-e", `const s=require(${JSON.stringify(path.resolve(__dirname, "../stats"))});s.recordCommand("session-${id}","user-${id}","chat-${id}");s.save();`], {
        encoding: "utf8",
        env: { ...process.env, FELIX_DATA_DIR: dir, FELIX_SESSION_ID: id }
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    }
    const first = JSON.parse(fs.readFileSync(path.join(dir, "felix-stats.json"), "utf8"));
    const second = JSON.parse(fs.readFileSync(path.join(dir, "felix-stats2.json"), "utf8"));
    assert.ok(first.commands["session-1"]);
    assert.equal(first.commands["session-2"], undefined);
    assert.ok(second.commands["session-2"]);
    assert.equal(second.commands["session-1"], undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
