"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const musicCommand = require("../music-command");

test("music command searches, sends the audio attachment, and cleans temporary audio", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "felix-music-test-"));
  const bin = path.join(dir, "fake-yt-dlp");
  fs.writeFileSync(bin, `#!/bin/sh\nout=\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "--output" ]; then shift; out="$1"; fi\n  shift\ndone\nout=$(printf '%s' "$out" | sed 's/%(ext)s/mp3/')\nprintf 'FAKE-MP3-DATA' > "$out"\n`, { mode: 0o700 });
  fs.chmodSync(bin, 0o700);
  const oldDataDir = process.env.FELIX_DATA_DIR;
  const oldYtdlpPath = process.env.YTDLP_PATH;
  const originalLoad = Module._load;
  process.env.FELIX_DATA_DIR = dir;
  process.env.YTDLP_PATH = bin;
  let searches = 0;
  Module._load = function(request, parent, isMain) {
    if (request === "yt-search") return async query => {
      searches++;
      assert.equal(query, "Test Song");
      return { videos: [{ videoId: "abc123", url: "https://youtube.com/watch?v=abc123", title: "Test Song", seconds: 150, author: { name: "Tester" } }] };
    };
    return originalLoad.call(this, request, parent, isMain);
  };
  const sent = [];
  const api = {
    sendMessage(payload, threadID, callback, replyTo) {
      sent.push({ payload, threadID, replyTo });
      if (payload && typeof payload === "object" && Array.isArray(payload.attachment)) {
        const stream = payload.attachment[0];
        const chunks = [];
        stream.on("data", chunk => chunks.push(chunk));
        stream.on("end", () => {
          assert.ok(Buffer.concat(chunks).length > 0);
          callback(null, { messageID: "audio-message" });
        });
        stream.resume();
      } else {
        callback(null, { messageID: `message-${sent.length}` });
      }
      return undefined;
    },
    unsendMessage() {}
  };
  try {
    await musicCommand(api, { threadID: "123456789", messageID: "reply-id" }, Object.assign(["mu", "Test", "Song"], { rawText: "Test Song" }));
    assert.equal(searches, 1);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].threadID, "123456789");
    assert.match(sent[2].payload.body, /Test Song/);
    const cacheDir = path.join(dir, "media-cache");
    assert.equal(fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).length : 0, 0);
  } finally {
    Module._load = originalLoad;
    if (oldDataDir === undefined) delete process.env.FELIX_DATA_DIR; else process.env.FELIX_DATA_DIR = oldDataDir;
    if (oldYtdlpPath === undefined) delete process.env.YTDLP_PATH; else process.env.YTDLP_PATH = oldYtdlpPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
