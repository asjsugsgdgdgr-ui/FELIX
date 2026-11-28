"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) { if (request === "axios") return {}; return originalLoad.call(this, request, parent, isMain); };
const command = require("../../commands/nick");
Module._load = originalLoad;

test("nickname protection excludes every developer account and the bot", () => {
  const skipped = command.getSkipped({ DEV_ID: "111111", DEV_IDS: ["111111", "222222"] }, "999999");
  assert.equal(skipped.has("111111"), true);
  assert.equal(skipped.has("222222"), true);
  assert.equal(skipped.has("999999"), true);
  assert.equal(skipped.has("333333"), false);
});
