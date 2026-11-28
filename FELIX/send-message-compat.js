"use strict";

function installSendMessageCompat(api, onSent = () => {}) {
  if (!api || typeof api.sendMessage !== "function") {
    throw new TypeError("FCA sendMessage is unavailable");
  }
  if (api.sendMessage.__felixSendCompat) return api.sendMessage;

  const original = api.sendMessage.bind(api);
  const wrapped = function sendMessageCompat(message, threadID, third, fourth) {
    const userCallback = typeof third === "function" ? third : (typeof fourth === "function" ? fourth : null);
    const rawReplyID = typeof third === "function" ? fourth : (third ?? fourth);
    const replyToMessage = rawReplyID == null ? undefined : String(rawReplyID);

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, info) => {
        if (settled) return;
        settled = true;
        if (!error && info?.messageID) {
          try { onSent(String(threadID), String(info.messageID)); } catch {}
        }
        if (userCallback) {
          try { userCallback(error || null, info); } catch (callbackError) {
            if (!error) error = callbackError;
          }
        }
        if (error) reject(error);
        else resolve(info);
      };

      try {
        const result = original(message, String(threadID), finish, replyToMessage);
        if (result && typeof result.then === "function") {
          result.then(info => finish(null, info), error => finish(error));
        } else if (result !== undefined) {
          finish(null, result);
        }
      } catch (error) {
        finish(error);
      }
    });
  };
  Object.defineProperty(wrapped, "__felixSendCompat", { value: true });
  api.sendMessage = wrapped;
  return wrapped;
}

module.exports = installSendMessageCompat;
