"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const stats = require("./stats");
const { getThreadInfoSafe, getThreadListSafe } = require("./thread-info-guard");

const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || path.resolve(__dirname, ".."));
const BACKUP_DIR = path.join(DATA_DIR, "backups", "settings");
const ANGEL_STATE_FILE = path.join(DATA_DIR, "angel-state.json");
const MAX_TIMER_DELAY = 2_147_000_000;
const SIXTEEN_MINUTES_MS = 16 * 60 * 1000;
const TYPING_BEFORE_SEND_MS = 3000;

const ESCAPE_MESSAGE =
  "┊ﮩ┊ نہٜۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِۗـِـِٰۧۧيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِٜڪحہٰۣۧﹻۨ؍ۛﹻٰۛتہٰۣۧﹻۨ؍ۛـژ⃟🕷شہٰ۪۫ﹷٰٰﹷونيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫🏴٭ـِٜمہٰٛ۬ﹻۨ؍ۛﹻٰۛاڪ ┊ﮩ يبن الهاربة يحر. ق حۣۗہتۣۗہشۣۗـ⟬🗞⟭ـہوۣنۣۗہـيۣۗہ𝐌ـِـآكۣۗہ خليك داير ننه وانا نر. كب فيما. ك 🤣🤣 ┊ﮩ┊ نہٜۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِۗـِـِٰۧۧيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِٜڪحہٰۣۧﹻۨ؍ۛﹻٰۛتہٰۣۧﹻۨ؍ۛـژ⃟🕷شہٰ۪۫ﹷٰٰﹷونيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫🏴٭ـِٜمہٰٛ۬ﹻۨ؍ۛﹻٰۛاڪ ┊ﮩ اخو 9حبة كىىىمك 🤣🤣 ┊ﮩ┊ نہٜۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِۗـِـِٰۧۧيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِٜڪحہٰۣۧﹻۨ؍ۛﹻٰۛتہٰۣۧﹻۨ؍ۛـژ⃟🕷شہٰ۪۫ﹷٰٰﹷونيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫🏴٭ـِٜمہٰٛ۬ﹻۨ؍ۛﹻٰۛاڪ ┊ﮩ";

const ANGEL_VARIANTS = {
  "1": {
    title: "فارق 1",
    summary: "نبرة سخرية وهجوم حاد على الهروب والمراوغة",
    sample: "يا هارب من الميدان، كلامك فاضي والرد جاهز."
  },
  "2": {
    title: "فارق 2",
    summary: "أسلوب ضغط مباشر وتحدٍ مستمر داخل المحادثة",
    sample: "لا تختفي وراء الأعذار، المواجهة مستمرة."
  },
  "3": {
    title: "فارق 3",
    summary: "صياغة مختصرة سريعة للرد المتقطع",
    sample: "كل جولة لها حسابها، وخليك جاهز."
  }
};

const send = (api, event, value, threadID = event?.threadID) =>
  api.sendMessage(String(value), String(threadID || ""));

const raw = (args) => {
  let value = typeof args?.rawText === "string" ? args.rawText.trim() : args.slice(1).join(" ").trim();
  const commandName = String(args?.[0] || "").trim();
  if (
    commandName &&
    (value.toLowerCase() === commandName.toLowerCase() ||
      value.toLowerCase().startsWith(`${commandName.toLowerCase()} `))
  ) {
    value = value.slice(commandName.length).trim();
  }
  return value;
};

const owners = (data, config) => [
  ...new Set(
    [
      ...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []),
      config?.DEV_ID,
      ...(Array.isArray(data?.owners) ? data.owners : [])
    ]
      .map(String)
      .filter((id) => /^\d{5,25}$/.test(id))
  )
];

const admins = (data, config) => [
  ...new Set(
    [
      ...owners(data, config),
      ...(Array.isArray(data?.admins) ? data.admins : [])
        .map(String)
        .filter((id) => /^\d{5,25}$/.test(id))
    ]
  )
];

function duration(ms) {
  let s = Math.floor(Math.max(0, ms) / 1000);
  const d = Math.floor(s / 86400);
  s %= 86400;
  const h = Math.floor(s / 3600);
  s %= 3600;
  const m = Math.floor(s / 60);
  s %= 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

function parseInterval(token) {
  const m = String(token || "")
    .trim()
    .match(/^(\d+(?:\.\d+)?)(ث|د|s|sec|secs|second|seconds|m|min|mins|minute|minutes)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2].toLowerCase();
  const ms = n * (["ث", "s", "sec", "secs", "second", "seconds"].includes(u) ? 1000 : 60000);
  return Number.isSafeInteger(Math.round(ms)) && ms >= 1000 ? Math.round(ms) : null;
}

function parseDelayList(tokens) {
  const list = [];
  for (const tk of tokens) {
    const ms = parseInterval(tk);
    if (ms == null) return null;
    list.push({ token: String(tk).trim(), ms });
  }
  return list.length ? list : null;
}

function pickRandomDelayMs(delays) {
  if (!Array.isArray(delays) || !delays.length) return 200000;
  const valid = delays
    .map((d) => (typeof d === "number" ? d : Number(d?.ms)))
    .filter((n) => Number.isFinite(n) && n >= 1000)
    .sort((a, b) => a - b);
  if (!valid.length) return 200000;
  if (valid.length === 1) return Math.round(valid[0]);
  const minMs = valid[0];
  const maxMs = valid[valid.length - 1];
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

function longTimeout(callback, ms) {
  let timer = null,
    cancelled = false,
    remaining = Math.max(0, Number(ms) || 0);
  const step = () => {
    if (cancelled) return;
    const part = Math.min(remaining, MAX_TIMER_DELAY);
    timer = setTimeout(() => {
      remaining -= part;
      if (remaining <= 0) callback();
      else step();
    }, part);
    timer.unref?.();
  };
  step();
  return {
    clear() {
      cancelled = true;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

function invokeApi(api, name, values = []) {
  const fn = api?.[name];
  if (typeof fn !== "function") return Promise.reject(new Error(`${name} is unavailable`));
  if (fn.length <= values.length) {
    try {
      return Promise.resolve(fn.apply(api, values));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      err ? reject(err) : resolve(val);
    };
    const t = setTimeout(() => finish(new Error(`${name} timed out`)), 30000);
    try {
      const result = fn.apply(api, [...values, (err, val) => finish(err, val)]);
      if (result?.then) result.then((v) => finish(null, v), finish);
    } catch (e) {
      finish(e);
    }
  });
}

function mentionID(event) {
  const ids = Object.keys(event?.mentions || {});
  return ids[0] || "";
}

async function reactCheck(api, event, reaction = "✅") {
  const mid = String(event?.messageID || "").trim();
  const tid = String(event?.threadID || "").trim();
  if (!mid || !api) return false;
  const fns = [
    api.setMessageReactionMqtt,
    api.setMessageReaction,
    api.react
  ].filter((fn) => typeof fn === "function");
  for (const fn of fns) {
    try {
      const r = await invokeApi(api, fn.name, [reaction, mid, ...(tid ? [tid] : [])]);
      if (r !== undefined) return true;
    } catch {
      try {
        await new Promise((res, rej) => {
          const out = fn.call(api, reaction, mid, tid, (e) => (e ? rej(e) : res()));
          if (out && typeof out.then === "function") out.then(res, rej);
          else if (fn.length < 4) res();
        });
        return true;
      } catch {}
    }
  }
  return false;
}

async function triggerTypingForAngel(api, tid) {
  const threadId = String(tid || "").trim();
  if (!threadId || !api) return;
  if (api?.edwin?.messages?.sendTyping) {
    try {
      await api.edwin.messages.sendTyping(threadId);
      return;
    } catch {}
  }
  const fns = [api.sendTypingIndicator, api.sendTyping, api.typing].filter((f) => typeof f === "function");
  for (const fn of fns) {
    try {
      const r1 = fn.call(api, threadId, () => {});
      if (r1 && typeof r1.catch === "function") r1.catch(() => {});
      return;
    } catch {
      try {
        const r2 = fn.call(api, true, threadId, () => {});
        if (r2 && typeof r2.catch === "function") r2.catch(() => {});
        return;
      } catch {}
    }
  }
}

async function sendAngelWithTyping3s(api, text, tid, isActiveFn) {
  await triggerTypingForAngel(api, tid);
  await new Promise((r) => setTimeout(r, TYPING_BEFORE_SEND_MS));
  if (typeof isActiveFn === "function" && !isActiveFn()) return false;
  await api.sendMessage(text, tid);
  return true;
}

const DEFAULT_ANGEL_DELAYS = [{ ms: 60000 }];
function readAngelState() {
  try {
    if (fs.existsSync(ANGEL_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ANGEL_STATE_FILE, "utf8"));
      if (parsed && typeof parsed === "object") {
        parsed.groups = parsed.groups && typeof parsed.groups === "object" ? parsed.groups : {};
        return parsed;
      }
    }
  } catch {}
  return {
    globalDelays: [],
    globalMessage: "",
    groups: {}
  };
}

function writeAngelState(st) {
  fs.mkdirSync(path.dirname(ANGEL_STATE_FILE), { recursive: true });
  fs.writeFileSync(ANGEL_STATE_FILE, JSON.stringify(st, null, 2), "utf8");
}

function formatFelixMessage(msgText) {
  return `𝗙𝗘𝗟𝗜𝗫 🇩🇪-\n${String(msgText || "").trim()}`;
}

function formatDelaysLabel(delays) {
  if (!Array.isArray(delays) || !delays.length) return "غير محدد";
  return delays.map((d) => (typeof d === "string" ? d : d.token || `${Math.round((d.ms || 0) / 1000)}s`)).join(" ");
}

async function removeBotFromGroup(api, botID, threadID) {
  const tid = String(threadID || "").trim();
  const uid = String(botID || api?.getCurrentUserID?.() || "").trim();
  if (!tid) return;
  if (api?.edwin?.threads?.removeUser && uid) {
    await api.edwin.threads.removeUser(uid, tid);
    return;
  }
  if (typeof api.removeUserFromGroup === "function" && uid) {
    await invokeApi(api, "removeUserFromGroup", [uid, tid]);
  }
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function captureThreadScreenshotFile(api, threadID, variantKey = "1") {
  const tid = String(threadID || "").trim();
  const v = ANGEL_VARIANTS[String(variantKey)] || ANGEL_VARIANTS["1"];
  let threadTitle = "Facebook / Messenger Thread";
  let recentMsgs = [];

  try {
    const info = await getThreadInfoSafe(api, tid);
    const tInfo = info?.[tid] || info || {};
    threadTitle = String(tInfo.threadName || tInfo.name || threadTitle);
  } catch {}

  try {
    if (typeof api.getThreadHistory === "function") {
      const hist = await invokeApi(api, "getThreadHistory", [tid, 6, null]);
      if (Array.isArray(hist)) {
        recentMsgs = hist
          .slice(-5)
          .map((m) => `${String(m?.senderName || m?.senderID || "User")}: ${String(m?.body || "[attachment]")}`);
      }
    }
  } catch {}

  const outPath = path.join(os.tmpdir(), `angel-shot-${tid}-${variantKey}-${Date.now()}.png`);

  const svgContent = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="540" viewBox="0 0 900 540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>
  <rect width="900" height="540" rx="24" fill="url(#bg)"/>
  <rect x="28" y="28" width="844" height="72" rx="14" fill="#1877f2"/>
  <text x="52" y="72" fill="#ffffff" font-family="sans-serif" font-size="28" font-weight="bold">Facebook Messenger • ${escapeXml(threadTitle)} (${escapeXml(variantKey)})</text>
  <rect x="28" y="122" width="844" height="390" rx="16" fill="#111827" stroke="#334155" stroke-width="2"/>
  <text x="56" y="168" fill="#38bdf8" font-family="sans-serif" font-size="22" font-weight="bold">${escapeXml(v.title)} — ${escapeXml(v.summary)}</text>
  <rect x="56" y="190" width="788" height="76" rx="12" fill="#1e293b"/>
  <text x="76" y="236" fill="#f8fafc" font-family="sans-serif" font-size="22">${escapeXml(v.sample)}</text>
  <text x="56" y="308" fill="#94a3b8" font-family="sans-serif" font-size="18">Recent Thread Activity:</text>
  ${(recentMsgs.length ? recentMsgs : ["No recent messages cached"])
    .map(
      (line, idx) =>
        `<text x="56" y="${342 + idx * 30}" fill="#cbd5e1" font-family="sans-serif" font-size="17">${escapeXml(line.slice(0, 88))}</text>`
    )
    .join("\n  ")}
</svg>`;

  fs.writeFileSync(outPath, svgContent, "utf8");
  return { filePath: outPath, variant: v };
}

function ensureRuntimeStore(timers) {
  if (!timers._angelRuntime || typeof timers._angelRuntime !== "object") {
    timers._angelRuntime = {};
  }
  return timers._angelRuntime;
}

function stopGroupAngelRuntime(timers, threadID) {
  const tid = String(threadID || "").trim();
  const store = ensureRuntimeStore(timers);
  const rt = store[tid];
  if (rt) {
    rt.active = false;
    rt.awaitingEscape = false;
    rt.sendTimer?.clear?.();
    if (rt.escapeTimer) {
      clearTimeout(rt.escapeTimer);
      rt.escapeTimer = null;
    }
    delete store[tid];
  }
  delete timers[`angel:${tid}`];
}

function startGroupAngelRuntime(api, timers, botID, threadID) {
  const tid = String(threadID || "").trim();
  if (!tid) return;
  stopGroupAngelRuntime(timers, tid);

  const stateFile = readAngelState();
  const grp = stateFile.groups[tid] || {};
  const delays = Array.isArray(grp.delays) && grp.delays.length ? grp.delays : (stateFile.globalDelays?.length ? stateFile.globalDelays : DEFAULT_ANGEL_DELAYS);
  const message = String(grp.message || stateFile.globalMessage || "").trim();

  if (!message || !Array.isArray(delays) || !delays.length) return;

  const store = ensureRuntimeStore(timers);
  const rt = {
    kind: "felix-angel-v2",
    threadID: tid,
    active: true,
    awaitingEscape: false,
    consecutiveSent: 0,
    sendTimer: null,
    escapeTimer: null,
    _sendFn: (msg, targetTid) => api.sendMessage(msg, targetTid),
    stop() {
      stopGroupAngelRuntime(timers, tid);
    }
  };
  store[tid] = rt;
  timers[`angel:${tid}`] = rt;

  const armEscapeAfter16m = () => {
    if (!rt.active || rt.awaitingEscape) return;
    rt.awaitingEscape = true;
    rt.sendTimer?.clear?.();
    rt.sendTimer = null;
    rt.escapeTimer = setTimeout(async () => {
      if (!rt.active || !rt.awaitingEscape) return;
      try {
        await sendAngelWithTyping3s(api, ESCAPE_MESSAGE, tid, () => rt.active && rt.awaitingEscape);
      } catch (err) {
        console.log("[ANGEL ESCAPE SEND ERROR]", err?.message || err);
      }
      try {
        await removeBotFromGroup(api, botID, tid);
      } catch (err) {
        console.log("[ANGEL LEAVE ERROR]", err?.message || err);
      }
      const latest = readAngelState();
      if (latest.groups[tid]) {
        latest.groups[tid].enabled = false;
        writeAngelState(latest);
      }
      stopGroupAngelRuntime(timers, tid);
    }, SIXTEEN_MINUTES_MS);
    rt.escapeTimer.unref?.();
  };

  const scheduleNext = () => {
    if (!rt.active || rt.awaitingEscape || store[tid] !== rt) return;
    const curFile = readAngelState();
    const curGrp = curFile.groups[tid];
    if (!curGrp || curGrp.enabled !== true) {
      stopGroupAngelRuntime(timers, tid);
      return;
    }
    const activeDelays = Array.isArray(curGrp.delays) && curGrp.delays.length ? curGrp.delays : (curFile.globalDelays?.length ? curFile.globalDelays : DEFAULT_ANGEL_DELAYS);
    const activeMsg = String(curGrp.message || curFile.globalMessage || "").trim();
    if (!activeMsg || !activeDelays.length) return;

    const totalWaitMs = pickRandomDelayMs(activeDelays);
    const waitBeforeTypingMs = Math.max(0, totalWaitMs - TYPING_BEFORE_SEND_MS);

    rt.sendTimer = longTimeout(async () => {
      if (!rt.active || rt.awaitingEscape || store[tid] !== rt) return;
      const fNow = readAngelState();
      const gNow = fNow.groups[tid];
      if (!gNow || gNow.enabled !== true) {
        stopGroupAngelRuntime(timers, tid);
        return;
      }
      const textToSend = String(gNow.message || fNow.globalMessage || "").trim();
      try {
        const sentOk = await sendAngelWithTyping3s(
          api,
          textToSend,
          tid,
          () => rt.active && !rt.awaitingEscape && store[tid] === rt
        );
        if (sentOk) {
          rt.consecutiveSent += 1;
          // continuous sending: no automatic stop, only angel off stops it
        }
      } catch (err) {
        console.log("[ANGEL SEND ERROR]", err?.message || err);
      }
      scheduleNext();
    }, waitBeforeTypingMs);
  };

  rt._scheduleNext = scheduleNext;
  scheduleNext();
}

function recordIncomingActivityForAngel(timers, event) {
  const tid = String(event?.threadID || "").trim();
  if (!tid) return;
  const store = ensureRuntimeStore(timers);
  const rt = store[tid];
  if (!rt || !rt.active) return;

  rt.consecutiveSent = 0;
  if (rt.awaitingEscape) {
    rt.awaitingEscape = false;
    if (rt.escapeTimer) {
      clearTimeout(rt.escapeTimer);
      rt.escapeTimer = null;
    }
    if (typeof rt._scheduleNext === "function") {
      rt._scheduleNext();
    }
  }
}

function restoreAngelOnStartup(api, timers, botID) {
  const st = readAngelState();
  for (const [tid, grp] of Object.entries(st.groups || {})) {
    if (grp && grp.enabled === true) {
      startGroupAngelRuntime(api, timers, botID, tid);
    }
  }
}

const h = {};

h.owner = async (api, e, a, s, load, save, t, c) => {
  const list = owners(load() || {}, c);
  const name = String(c?.DEV_NAME || "FELIX DEVELOPER");
  const profile = String(c?.DEV_PROFILE_URL || "غير محدد");
  return send(
    api,
    e,
    [
      `👑 PRIMARY DEVELOPER: ${name}`,
      `Facebook: ${profile}`,
      "OWNER IDS:",
      ...(list.length ? list.map((id, i) => `${i + 1}. ${id}`) : ["No owner ID is configured. Set DEV_ID in config.json."])
    ].join("\n")
  );
};

h.addowner = async (api, e, a, s, load, save, t, c, host, sent, bot, built, custom, commands, access = {}) => {
  if (!access.isDeveloper) return send(api, e, "Only the primary developer can add owners.");
  const id = String(a[1] || "").trim();
  if (!/^\d{5,25}$/.test(id)) return send(api, e, "Usage: /addowner [Facebook ID]");
  const d = load() || {};
  d.owners = Array.isArray(d.owners) ? d.owners.map(String) : [];
  if (!owners(d, c).includes(id)) d.owners.push(id);
  save(d);
  return send(api, e, `Owner added: ${id}`);
};

h.delowner = async (api, e, a, s, load, save, t, c, host, sent, bot, built, custom, commands, access = {}) => {
  if (!access.isDeveloper) return send(api, e, "Only the primary developer can remove owners.");
  const id = String(a[1] || "").trim();
  if (!/^\d{5,25}$/.test(id)) return send(api, e, "Usage: /delowner [Facebook ID]");
  if ([c?.DEV_ID, ...(c?.DEV_IDS || [])].filter(Boolean).map(String).includes(id)) {
    return send(api, e, "The primary developer cannot be removed.");
  }
  const d = load() || {};
  d.owners = (d.owners || []).map(String).filter((x) => x !== id);
  save(d);
  return send(api, e, `Owner removed: ${id}`);
};

h.addadmin = async (api, e, a, s, load, save, t, c) => {
  const id = String(a[1] || "").trim();
  if (!/^\d{5,25}$/.test(id)) return send(api, e, "Usage: /addadmin [Facebook ID]");
  const d = load() || {};
  d.admins = Array.isArray(d.admins) ? d.admins.map(String) : [];
  if (!admins(d, c).includes(id)) d.admins.push(id);
  save(d);
  return send(api, e, `Admin added: ${id}`);
};

h.deladmin = async (api, e, a, s, load, save, t, c) => {
  const id = String(a[1] || "").trim();
  if (!/^\d{5,25}$/.test(id)) return send(api, e, "Usage: /deladmin [Facebook ID]");
  const d = load() || {};
  d.admins = (d.admins || []).map(String).filter((x) => x !== id);
  save(d);
  return send(api, e, `Admin removed: ${id}`);
};

h.admins = async (api, e, a, s, load, save, t, c) => {
  const list = admins(load() || {}, c);
  return send(
    api,
    e,
    list.length
      ? `🛡️ ${c?.BOT_NAME || "BOT"} ADMINS\n${list.map((id, i) => `${i + 1}. ${id}`).join("\n")}`
      : "No admins configured."
  );
};

h.setprefix = async (api, e, a, s, load, save) => {
  const p = String(a[1] || "").trim();
  if (!p || /\s/.test(p)) return send(api, e, "Usage: /setprefix [one non-space prefix]");
  const d = load() || {};
  d.prefix = p;
  save(d);
  return send(api, e, `Prefix updated: ${p}`);
};

h.prefix = async (api, e, a, s, load) => send(api, e, `Current prefix: ${(load() || {}).prefix || "/"}`);

h.reset = async (api, e, a, s, load, save, t) => {
  const id = String(e?.threadID || "");
  if (!id) return;
  for (const [key, v] of Object.entries(t || {})) {
    if (String(v?.threadID || "") === id || key.endsWith(`:${id}`) || key === `nik_${id}`) {
      try {
        if (typeof v?.stop === "function") v.stop();
        else if (v) {
          clearTimeout(v);
          clearInterval(v);
        }
      } catch {}
      delete t[key];
    }
  }
  const d = load() || {};
  for (const field of [
    "savedGroupNames",
    "nicknameProtections",
    "nicknameMemberCache",
    "protected",
    "locked",
    "mutedGroups"
  ]) {
    if (d[field] && typeof d[field] === "object") delete d[field][id];
  }
  if (d.autoReplyEnabled) delete d.autoReplyEnabled[id];
  save(d);
  return send(api, e, "Group settings reset. Global owners, admins and prefix were kept.");
};

h.angel = async (api, e, a, s, load, save, t, c, host, sent, bot) => {
  const tid = String(e?.threadID || "").trim();
  if (!tid) return;
  const fullText = raw(a);
  const sub = String(a?.[1] || "").trim().toLowerCase();

  // 1) /angel مؤقت [تأخيرات ...]
  if (sub === "مؤقت" || sub === "timer" || sub === "delays") {
    const tokens = fullText.replace(/^(?:مؤقت|timer|delays)\s+/i, "").trim().split(/\s+/).filter(Boolean);
    const parsed = parseDelayList(tokens);
    if (!parsed) return send(api, e, "مثال: /angel مؤقت 200s 250s 300s");

    const st = readAngelState();
    st.globalDelays = parsed;
    st.groups[tid] = {
      ...(st.groups[tid] || {}),
      delays: parsed
    };
    writeAngelState(st);

    await reactCheck(api, e, "✅");
    return;
  }

  // 2) /angel رسالة [نص]
  if (sub === "رسالة" || sub === "message" || sub === "msg" || sub === "نص") {
    const msgBody = fullText.replace(/^(?:رسالة|message|msg|نص)\s+/i, "").trim();
    if (!msgBody) return send(api, e, "مثال: /angel رسالة النص المطلوب");

    const st = readAngelState();
    st.globalMessage = msgBody;
    st.groups[tid] = {
      ...(st.groups[tid] || {}),
      message: msgBody
    };
    writeAngelState(st);

    await reactCheck(api, e, "✅");
    return;
  }

  // 3) /angel on [نص اختياري]
  if (/^on$/i.test(sub)) {
    const st = readAngelState();
    const grp = st.groups[tid] || {};
    const inline = fullText.replace(/^on\s*/i, "").trim();
    const delays = Array.isArray(grp.delays) && grp.delays.length ? grp.delays : (st.globalDelays?.length ? st.globalDelays : DEFAULT_ANGEL_DELAYS);
    const msgBody = String(inline || grp.message || st.globalMessage || "").trim();

    if (!msgBody) return send(api, e, "حدد النص أولاً عبر: /angel رسالة [نص]");

    st.groups[tid] = { ...grp, delays, message: msgBody, enabled: true };
    writeAngelState(st);
    // يرسل النص فورًا ثم يبدأ التكرار على الفواصل، بدون أي تفاعل أو رسالة تأكيد.
    try { await api.sendMessage(msgBody, tid); } catch (err) { console.log("[ANGEL FIRST SEND ERROR]", err?.message || err); }
    startGroupAngelRuntime(api, t, bot, tid);
    return;
  }

  // 4) /angel off
  if (/^(off|stop|ايقاف|إيقاف)$/i.test(sub)) {
    stopGroupAngelRuntime(t, tid);
    const st = readAngelState();
    if (st.groups[tid]) {
      st.groups[tid].enabled = false;
      writeAngelState(st);
    }
    return send(api, e, "تم إيقاف angel off 🪽");
  }

  // 5) /angel menu
  if (/^menu$/i.test(sub)) {
    const lines = [
      "📌 قائمة الفوارق (Angel Menu):",
      ...Object.entries(ANGEL_VARIANTS).map(([k, v]) => `${k}. ${v.title} — ${v.summary}`),
      "",
      "استخدم: angel 1 أو angel 2 أو angel 3 لإرسال لقطة شاشة للفارق."
    ];
    return send(api, e, lines.join("\n"));
  }

  // 6) /angel 1 | 2 | 3 ...
  if (/^[1-9]\d*$/.test(sub)) {
    const shot = await captureThreadScreenshotFile(api, tid, sub);
    try {
      const stream = fs.createReadStream(shot.filePath);
      await new Promise((resolve, reject) => {
        api.sendMessage(
          {
            body: `📸 لقطة شاشة — ${shot.variant.title}: ${shot.variant.summary}`,
            attachment: stream
          },
          tid,
          (err) => (err ? reject(err) : resolve())
        );
      });
    } finally {
      try {
        fs.unlinkSync(shot.filePath);
      } catch {}
    }
    return;
  }

  // الصيغة القديمة: /angel [message] [min] [max]
  const old = t[`angel:${tid}`];
  const m = fullText.match(/^(.*\S)\s+(\S+)\s+(\S+)$/s);
  if (!m) {
    return send(
      api,
      e,
      [
        "أوامر Angel:",
        "• /angel مؤقت 200s 250s 300s (تفاعل ✅ فقط)",
        "• /angel رسالة [نص] (تفاعل ✅ فقط)",
        "• /angel on",
        "• /angel off",
        "• /angel menu",
        "• /angel 1"
      ].join("\n")
    );
  }
  const message = m[1].trim(),
    min = parseInterval(m[2]),
    max = parseInterval(m[3]);
  if (!message || min == null || max == null || max < min) {
    return send(api, e, "Invalid interval. Use 1 second or more, and maximum must be >= minimum.");
  }
  old?.stop?.();
  const st = readAngelState();
  st.groups[tid] = {
    ...(st.groups[tid] || {}),
    message,
    delays: [
      { token: m[2], ms: min },
      { token: m[3], ms: max }
    ],
    enabled: true
  };
  writeAngelState(st);
  startGroupAngelRuntime(api, t, bot, tid);
};

h.autoreply = async (api, e, a, s, load, save, t, c, host, sent, bot, built, custom, commands, access = {}) => {
  const id = String(e?.threadID || "");
  if (!id) return;
  const action = String(a[1] || "").toLowerCase(),
    d = load() || {};
  d.autoReplyMessages = Array.isArray(d.autoReplyMessages) ? d.autoReplyMessages : [];
  d.autoReplyEnabled = d.autoReplyEnabled && typeof d.autoReplyEnabled === "object" ? d.autoReplyEnabled : {};
  if (action === "on" || action === "off") {
    d.autoReplyEnabled[id] = action === "on";
    save(d);
    return send(api, e, action === "on" ? "Random auto-reply enabled in this chat." : "Auto-reply disabled in this chat.");
  }
  if (action === "list") {
    return send(
      api,
      e,
      d.autoReplyMessages.length
        ? `Configured replies:\n${d.autoReplyMessages.map((v, i) => `${i + 1}. ${v}`).join("\n")}`
        : "No reply texts configured."
    );
  }
  if (action === "clear") {
    if (!access.isDeveloper) return send(api, e, "Only the developer can edit reply texts.");
    d.autoReplyMessages = [];
    save(d);
    return send(api, e, "Auto-reply texts cleared.");
  }
  const text = raw(a),
    content = text.replace(/^(set|add)\s+/i, "");
  if (!content || /^(set|add)$/i.test(text)) {
    return send(
      api,
      e,
      "Usage: /autoreply [text 1 | text 2]\n/autoreply on\n/autoreply off\n/autoreply list\n/autoreply clear"
    );
  }
  if (!access.isDeveloper) return send(api, e, "Only the developer can define auto-reply texts.");
  const add = /^add\s+/i.test(text);
  const rows = content
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!rows.length) return send(api, e, "Enter at least one reply text.");
  d.autoReplyMessages = add ? [...d.autoReplyMessages, ...rows] : rows;
  save(d);
  return send(api, e, `${rows.length} random reply text(s) saved. Use /autoreply on to enable.`);
};

h.ping = async (api, e) =>
  send(api, e, `🏓 Pong${Number(e?.timestamp) > 0 ? ` — ${Math.max(0, Date.now() - Number(e.timestamp))}ms` : ""}`);

h.info = async (api, e, a) => {
  const target = String(a?.[1] || e.threadID);
  try {
    const x = await getThreadInfoSafe(api, target);
    return send(
      api,
      e,
      [
        "📌 CHAT INFO",
        `Name: ${x?.threadName || x?.name || "Private chat"}`,
        `Chat ID: ${target}`,
        `Type: ${x?.isGroup ? "Group" : "Private"}`,
        `Members: ${x?.participantIDs?.length || 0}`,
        `Group admins: ${x?.adminIDs?.length || 0}`
      ].join("\n")
    );
  } catch (err) {
    return send(api, e, `Could not read chat info: ${err?.message || err}`);
  }
};

h.id = async (api, e, a) =>
  send(api, e, `Chat ID: ${e?.threadID || "unknown"}\nUser ID: ${a[1] || mentionID(e) || e?.senderID || "unknown"}`);

h.profile = async (api, e, a) => {
  const id = String(a[1] || mentionID(e) || e?.senderID || "");
  if (!id) return send(api, e, "Usage: /profile [user ID] or mention a user.");
  try {
    const result = await invokeApi(api, "getUserInfo", [id]);
    const u = result?.[id] || result || {};
    return send(
      api,
      e,
      [
        "👤 USER PROFILE",
        `Name: ${u.name || u.fullName || "Unknown"}`,
        `User ID: ${id}`,
        `Gender: ${u.gender ?? "Unknown"}`,
        `Profile: ${u.profileUrl || u.profile_url || "Unavailable"}`
      ].join("\n")
    );
  } catch (err) {
    return send(api, e, `Could not load profile: ${err?.message || err}`);
  }
};

h.say = async (api, e, a) => {
  const text = raw(a);
  if (!text) return send(api, e, "Usage: /say [text]");
  return api.sendMessage(text, String(e.threadID));
};

h.time = async (api, e) =>
  send(
    api,
    e,
    "Current time (Cairo): " +
      new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", dateStyle: "full", timeStyle: "medium" }).format(
        new Date()
      )
  );

h.uptime = async (api, e, a, start, load, save, t, c) =>
  send(api, e, `${c?.BOT_NAME || "FELIX"} uptime: ${duration(Date.now() - Number(start || Date.now()))}`);

h.chats = async (api, e) => {
  try {
    const all = new Map();
    let cursor = null;
    const seenCursors = new Set();
    while (true) {
      const rows = await getThreadListSafe(api, 100, cursor, ["INBOX", "ARCHIVED"]);
      if (!Array.isArray(rows) || !rows.length) break;
      let added = 0;
      for (const x of rows) {
        if (!x?.threadID) continue;
        const id = String(x.threadID);
        if (!all.has(id)) added++;
        all.set(id, x);
      }
      if (rows.length < 100 || added === 0) break;
      const next = Number(rows[rows.length - 1]?.timestamp);
      if (!Number.isSafeInteger(next) || next <= 0 || seenCursors.has(String(next))) break;
      seenCursors.add(String(next));
      cursor = next;
    }
    const out = [...all.values()].map(
      (x, i) => `${i + 1}. ${x.threadName || x.name || (x.isGroup ? "Group" : "Chat")} — ${x.threadID}`
    );
    return send(api, e, out.length ? `📬 AVAILABLE CHATS (${out.length})\n${out.join("\n")}` : "No chats returned by Facebook.");
  } catch (err) {
    return send(api, e, `Could not load chats: ${err?.message || err}`);
  }
};

h.chatinfo = h.info;

h.send = async (api, e, a) => {
  const id = String(a[1] || "");
  const text = raw(a).replace(/^\d{5,25}\s+/, "");
  if (!/^\d{5,25}$/.test(id) || !text) return send(api, e, "Usage: /send [chat ID] [text]");
  try {
    await api.sendMessage(text, id);
    return send(api, e, `Message sent to ${id}.`);
  } catch (err) {
    return send(api, e, `Send failed: ${err?.message || err}`);
  }
};

h.chathelp = async (api, e, a, s, load) => {
  const p = (load() || {}).prefix || "/";
  return send(
    api,
    e,
    [
      "📬 CHAT COMMANDS",
      `${p}chats — list recent chats`,
      `${p}chatinfo [ID] — details for this chat`,
      `${p}send [ID] [text] — owner only`,
      `${p}id — show chat and user IDs`
    ].join("\n")
  );
};

h.status = async (api, e, a, start, load, save, t, c) => {
  const x = stats.summary("all");
  return send(
    api,
    e,
    [
      `🟢 ${c?.BOT_NAME || "FELIX"} STATUS`,
      "State: ONLINE",
      `Bot: ${c?.BOT_NAME || "FELIX"}`,
      `Uptime: ${duration(Date.now() - Number(start || Date.now()))}`,
      `Messages: ${x.messages || 0}`,
      `Commands: ${x.commands || 0}`,
      `Active users: ${x.activeUsers || 0}`,
      `Active chats: ${x.activeGroups || 0}`,
      `Active timers: ${Object.keys(t || {}).length}`
    ].join("\n")
  );
};

h.settings = async (api, e, a, s, load, save, t, c) => {
  const d = load() || {};
  return send(
    api,
    e,
    [
      `⚙️ ${c?.BOT_NAME || "BOT"} SETTINGS`,
      `Developer: ${c?.DEV_NAME || "FELIX DEVELOPER"}`,
      `Developer profile: ${c?.DEV_PROFILE_URL || "غير محدد"}`,
      `Prefix: ${d.prefix || "/"}`,
      `Public mode: ${d.publicMode === true ? "ON" : "OFF"}`,
      `Bot nickname: ${c?.BOT_NICK || "FELIX"}`,
      `Nickname guard: ${c?.NICK_GUARD_ENABLED === false ? "OFF" : "ON"}`,
      `Admins: ${(d.admins || []).length}`,
      `Auto-reply texts: ${(d.autoReplyMessages || []).length}`,
      `Auto-reply here: ${d.autoReplyEnabled?.[String(e.threadID)] ? "ON" : "OFF"}`
    ].join("\n")
  );
};

h.logs = async (api, e) => {
  const x = stats.summary("all");
  const top = (x.topCommands || []).map((v, i) => `${i + 1}. ${v.name}: ${v.count}`).join("\n");
  return send(
    api,
    e,
    [
      "📋 ADMIN LOGS",
      `Messages: ${x.messages || 0}`,
      `Commands: ${x.commands || 0}`,
      `Errors: ${x.commandErrors || 0}`,
      `Unauthorized: ${x.unauthorizedCommands || 0}`,
      "Top commands:",
      top || "No command history yet."
    ].join("\n")
  );
};

h.backup = async (api, e, a, s, load, save, t, c) => {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const name = `settings-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const safe = {
      BOT_NAME: c?.BOT_NAME,
      BOT_NICK: c?.BOT_NICK,
      DEV_NAME: c?.DEV_NAME,
      DEV_PROFILE_URL: c?.DEV_PROFILE_URL,
      DEV_NICK: c?.DEV_NICK,
      NICK_GUARD_ENABLED: c?.NICK_GUARD_ENABLED,
      DEV_NICK_GUARD_ENABLED: c?.DEV_NICK_GUARD_ENABLED
    };
    fs.writeFileSync(
      path.join(BACKUP_DIR, name),
      JSON.stringify({ version: 1, createdAt: new Date().toISOString(), data: load() || {}, config: safe }, null, 2),
      { mode: 0o600 }
    );
    return send(api, e, `Settings backup saved: ${name}`);
  } catch (err) {
    return send(api, e, `Backup failed: ${err?.message || err}`);
  }
};

h.restore = async (api, e, a, s, load, save, t, c) => {
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter((x) => /^settings-[\w.-]+\.json$/.test(x)).sort();
    if (!files.length) return send(api, e, "No settings backup found.");
    const requested = String(a[1] || "").trim();
    const name = requested ? path.basename(requested) : files[files.length - 1];
    if (!files.includes(name)) return send(api, e, "Backup not found. Use /restore or /restore [filename].");
    const b = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name), "utf8"));
    if (b?.version !== 1 || !b.data || typeof b.data !== "object") throw new Error("invalid backup");
    save(b.data);
    const allowed = [
      "BOT_NAME",
      "BOT_NICK",
      "DEV_NAME",
      "DEV_PROFILE_URL",
      "DEV_NICK",
      "NICK_GUARD_ENABLED",
      "DEV_NICK_GUARD_ENABLED"
    ];
    const restored = {};
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(b.config || {}, key)) {
        restored[key] = b.config[key];
        if (c && typeof c === "object") c[key] = b.config[key];
      }
    }
    if (Object.keys(restored).length) {
      const configPath = path.join(DATA_DIR, "config.json");
      let current = {};
      try {
        current = JSON.parse(fs.readFileSync(configPath, "utf8"));
      } catch {}
      Object.assign(current, restored);
      fs.writeFileSync(configPath, JSON.stringify(current, null, 2), { mode: 0o600 });
    }
    return send(api, e, `Settings restored from ${name}.`);
  } catch (err) {
    return send(api, e, `Restore failed: ${err?.message || err}`);
  }
};

module.exports = h;
module.exports.parseInterval = parseInterval;
module.exports.longTimeout = longTimeout;
module.exports.owners = owners;
module.exports.admins = admins;
module.exports.recordIncomingActivityForAngel = recordIncomingActivityForAngel;
module.exports.restoreAngelOnStartup = restoreAngelOnStartup;
