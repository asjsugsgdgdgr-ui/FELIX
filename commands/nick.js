"use strict";
const { getThreadInfoSafe } = require("../FELIX/thread-info-guard");


const { invoke } = require("../FELIX/felix-command-utils");

function deleteAfterSixSeconds(api, sent) {
  const messageID = sent && sent.messageID;
  if (!messageID) return;

  setTimeout(() => {
    invoke(api, "unsendMessage", [String(messageID)]).catch(error => {
      console.log("Could not auto-delete confirmation:", error.message || error);
    });
  }, 6000);
}

const DELAY = 1800;
const INTERVAL = 3000;
const CACHE_MAX_AGE_MS = 10 * 60 * 1000;

function setNicknameAsync(api, nickname, threadID, userID) {
  const method = [api.nickname, api.changeNickname, api.setNickname].find(fn => typeof fn === "function");
  if (!method) return Promise.reject(new Error("The installed FCA library does not provide a nickname-change method"));

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout = null;
    const done = error => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    timeout = setTimeout(() => done(new Error("Nickname change timed out after 30 seconds")), 30000);

    try {
      const result = method.call(api, nickname, String(threadID), String(userID), done);
      if (result && typeof result.then === "function") {
        result.then(() => done(), done);
      } else if (method.length < 4) {
        done();
      }
    } catch (error) {
      done(error);
    }
  });
}

function timerKey(threadID) {
  return "nik_" + threadID;
}

function getSkipped(config, BOT_ID) {
  // Keep the bot and every configured developer outside group-wide nickname changes.
  const developers = [
    ...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []),
    config?.DEV_ID
  ].map(value => String(value || "")).filter(Boolean);
  return new Set([String(BOT_ID || ""), ...developers].filter(Boolean));
}

function startProtection(api, threadID, nickname, loadData, automicTimers, config, BOT_ID) {
  const key = timerKey(threadID);

  if (automicTimers[key]) {
    clearInterval(automicTimers[key]);
    delete automicTimers[key];
  }

  let busy = false;
  const skip = getSkipped(config, BOT_ID);

  automicTimers[key] = setInterval(async () => {
    if (busy) return;
    busy = true;

    try {
      const info = await getThreadInfoSafe(api, threadID);
      const nicknames = info.nicknames || info.customNicknames || {};

      for (const uid of (info.participantIDs || [])) {
        if (skip.has(String(uid))) continue;

        if (String(nicknames[uid] || "") === nickname) continue;

        try {
          await setNicknameAsync(api, nickname, threadID, uid);
        } catch {}
      }
    } catch (e) {
      console.log("Nickname protection error:", e.message);
    } finally {
      busy = false;
    }
  }, INTERVAL);
}

module.exports = async (api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID) => {
  const threadID = String(event.threadID || "");
  if (!threadID) return;

  const data = loadData() || {};
  const prefix = String(data.prefix || "/");
  if (!data.nicknameProtections || typeof data.nicknameProtections !== "object" || Array.isArray(data.nicknameProtections)) {
    data.nicknameProtections = {};
  }
  if (!data.nicknameMemberCache || typeof data.nicknameMemberCache !== "object" || Array.isArray(data.nicknameMemberCache)) {
    data.nicknameMemberCache = {};
  }

  const action = String(args[1] || "").trim().toLowerCase();
  const key = timerKey(threadID);

  if (["off", "stop"].includes(action)) {
    if (automicTimers[key]) {
      clearInterval(automicTimers[key]);
      delete automicTimers[key];
    }

    delete data.nicknameProtections[threadID];
    saveData(data);

    return api.sendMessage(
      "🛑 Nickname protection stopped.\n🗑️ Saved nickname removed.\n👥 Current nicknames were not changed.",
      threadID
    );
  }

  const nickname = args.slice(1).join(" ").trim();

  if (!nickname) {
    return api.sendMessage(
      "👥 🛡️ Nickname protection\n\n" +
      "Set the nickname for all members and enable protection:\n" +
      `${prefix}nick [new nickname]\n\n` +
      "Stop protection:\n" +
      `${prefix}nick off\n\n` +
      `🔤 English command: ${prefix}nick\n` +
      "The developer accounts and the bot are excluded from bulk nickname changes.",
      threadID
    );
  }

  if (data.protected?.[threadID]?.active) {
    return api.sendMessage(
      "⚠️ Another nickname protection is active in this chat. Turn it off first.",
      threadID
    );
  }

  let members;
  try {
    const info = await getThreadInfoSafe(api, threadID);
    const participantIDs = Array.isArray(info?.participantIDs)
      ? [...new Set(info.participantIDs.map(uid => String(uid || "")).filter(Boolean))]
      : [];

    if (!participantIDs.length) {
      throw new Error("Group member list is empty or invalid");
    }

    data.nicknameMemberCache[threadID] = {
      participantIDs,
      savedAt: Date.now()
    };
    saveData(data);

    const skip = getSkipped(config, BOT_ID);
    members = participantIDs.filter(uid => !skip.has(uid));

    console.log(`[NICKNAME CACHE] Fresh member list saved for ${threadID}: ${participantIDs.length}`);
  } catch (e) {
    console.error("NIK_GET_THREAD_INFO_ERROR:", e && (e.stack || e.message || e));

    const cached = data.nicknameMemberCache[threadID];
    const age = Date.now() - Number(cached?.savedAt);
    const cachedIDs = Array.isArray(cached?.participantIDs)
      ? [...new Set(cached.participantIDs.map(uid => String(uid || "")).filter(Boolean))]
      : [];

    if (
      cachedIDs.length > 0 &&
      Number.isFinite(age) &&
      age >= 0 &&
      age <= CACHE_MAX_AGE_MS
    ) {
      const skip = getSkipped(config, BOT_ID);
      members = cachedIDs.filter(uid => !skip.has(uid));

      console.log(
        `[NICKNAME CACHE] Using saved member list for ${threadID}; age: ${Math.round(age / 1000)} seconds`
      );
    } else {
      return api.sendMessage(
        "❌ Could not retrieve members, and no recent member cache is available. Wait for Facebook cooldown and try again.",
        threadID
      );
    }
  }

  data.nicknameProtections[threadID] = nickname;
  saveData(data);

  const startMessage = await api.sendMessage(
    "🌷 Updating member nicknames...\n" +
    "👥 Members: " + members.length + "\n" +
    "⚡ Delay per member: 1.8 seconds\n" +
    "🔄 Protection checks every 3 seconds\n" +
    "🛡️ Protection starts after the nickname update completes",
    threadID
  );
  deleteAfterSixSeconds(api, startMessage);

  let changedCount = 0;
  const failedMembers = [];
  for (let i = 0; i < members.length; i++) {
    try {
      await setNicknameAsync(api, nickname, threadID, members[i]);
      changedCount++;
    } catch (e) {
      failedMembers.push(String(members[i]));
      console.log("Could not update a member nickname:", e?.message || e);
    }

    if (i < members.length - 1) {
      await new Promise(resolve => setTimeout(resolve, DELAY));
    }
  }

  startProtection(api, threadID, nickname, loadData, automicTimers, config, BOT_ID);

  const completion = members.length === 0
    ? "⚠️ No available members were found."
    : changedCount === members.length
      ? "✅ All nicknames were updated successfully."
      : `⚠️ Finished. Updated ${changedCount} of ${members.length} nicknames.`;
  const failedText = failedMembers.length
    ? `\n❌ Could not update ${failedMembers.length} members.\nIDs: ${failedMembers.slice(0, 15).join(", ")}${failedMembers.length > 15 ? " ..." : ""}`
    : "";

  await api.sendMessage(
    `${completion}\n👥 Target members: ${members.length}` +
    `\n🔁 Saved nickname is checked and restored every 3 seconds.` +
    `\n📝 Saved nickname: [${nickname}]` + failedText,
    threadID
  );
};

module.exports.restoreProtection = startProtection;

module.exports.getSkipped = getSkipped;

module.exports.aliases = [];
