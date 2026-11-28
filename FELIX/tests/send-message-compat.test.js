"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const install = require("../send-message-compat");

test("send compatibility passes callback and reply ID in native FCA positions", async () => {
  const calls = [];
  const tracked = [];
  const api = {
    sendMessage(message, threadID, callback, replyToMessage) {
      calls.push({ message, threadID, callbackType: typeof callback, replyToMessage });
      callback(null, { messageID: "sent-1" });
      return Promise.resolve({ messageID: "sent-1" });
    }
  };
  install(api, (thread, id) => tracked.push([thread, id]));
  const result = await api.sendMessage("hello", "thread-1", "reply-1");
  assert.equal(result.messageID, "sent-1");
  assert.equal(calls[0].callbackType, "function");
  assert.equal(calls[0].replyToMessage, "reply-1");
  assert.deepEqual(tracked, [["thread-1", "sent-1"]]);
});

test("send compatibility preserves caller callbacks and calls them once", async () => {
  let callbackCalls = 0;
  const api = {
    sendMessage(message, threadID, callback, replyToMessage) {
      setImmediate(() => callback(null, { messageID: "sent-2" }));
      return new Promise(resolve => setTimeout(() => resolve({ messageID: "sent-2" }), 5));
    }
  };
  install(api);
  const info = await api.sendMessage("hello", "thread-2", (error, value) => {
    assert.ifError(error);
    assert.equal(value.messageID, "sent-2");
    callbackCalls++;
  }, "reply-2");
  assert.equal(info.messageID, "sent-2");
  assert.equal(callbackCalls, 1);
});

test("send compatibility rejects FCA errors and reports them to callbacks", async () => {
  const expected = new Error("send failed");
  let callbackError;
  const api = { sendMessage(message, threadID, callback) { callback(expected); return Promise.reject(expected); } };
  install(api);
  await assert.rejects(api.sendMessage("hello", "thread-3", error => { callbackError = error; }), /send failed/);
  assert.equal(callbackError, expected);
});
