"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const stats = require("./stats");
const { getThreadInfoSafe, getThreadListSafe } = require("./thread-info-guard");

const execFileAsync = promisify(execFile);
const DATA_DIR = path.resolve(process.env.FELIX_DATA_DIR || path.resolve(__dirname, ".."));
const BACKUP_DIR = path.join(DATA_DIR, "backups", "settings");
const ANGEL_GAP_DIR = path.join(DATA_DIR, "angel_gaps");
const ANGEL_GAP_INDEX_FILE = path.join(ANGEL_GAP_DIR, "gaps.json");
const MAX_TIMER_DELAY = 2_147_000_000;

const SILENCE_THRESHOLD_MS = 5 * 60 * 1000; // 5 دقائق دون رسائل
const GAP_WAIT_MS = 16 * 60 * 1000;        // انتظار 16 دقيقة بعد بدء الصمت

const GAP_LEAVE_MESSAGE =
  "┊ﮩ┊ نہٜۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِۗـِـِٰۧۧيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِٜڪحہٰۣۧﹻۨ؍ۛﹻٰۛتہٰۣۧﹻۨ؍ۛـژ⃟🕷شہٰ۪۫ﹷٰٰﹷونيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫🏴٭ـِٜمہٰٛ۬ﹻۨ؍ۛﹻٰۛاڪ ┊ﮩ يبن الهاربة تهرب من ابوك 😂🤣🤣🤣 كۣۗہ࿂͜ـڛـــ❪🪽❫𝑴ــᬼك ابن الهاربة فارق 16 دقيقة بحۣۗہتۣۗہشۣۗـ⟬🗞⟭ـہوۣنۣۗہـيۣۗہ𝐌ـِـآكۣۗہ ┊ﮩ┊ نہٜۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِۗـِـِٰۧۧيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫٭ـِٜڪحہٰۣۧﹻۨ؍ۛﹻٰۛتہٰۣۧﹻۨ؍ۛـژ⃟🕷شہٰ۪۫ﹷٰٰﹷونيہِٰٚۦٰٰٰٰٰٰٰٰٰ۪۫🏴٭ـِٜمہٰٛ۬ﹻۨ؍ۛﹻٰۛاڪ ┊ﮩ ولد درو. يشة الهاربة";

const send = (api, event, value, threadID = event?.threadID) => api.sendMessage(String(value), String(threadID || ""));

const raw = args => {
  let value = typeof args?.rawText === "string" ? args.rawText.trim() : args.slice(1).join(" ").trim();
  const commandName = String(args?.[0] || "").trim();
  if (commandName && (value.toLowerCase() === commandName.toLowerCase() || value.toLowerCase().startsWith(`${commandName.toLowerCase()} `))) {
    value = value.slice(commandName.length).trim();
  }
  return value;
};

const owners = (data, config) => [...new Set([...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []), config?.DEV_ID, ...(Array.isArray(data?.owners) ? data.owners : [])].map(String).filter(id => /^\d{5,25}$/.test(id)))];
const admins = (data, config) => [...new Set([...owners(data, config), ...(Array.isArray(data?.admins) ? data.admins : []).map(String).filter(id => /^\d{5,25}$/.test(id))])];

function duration(ms) {
  let s = Math.floor(Math.max(0, ms) / 1000);
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

function parseInterval(token) {
  const m = String(token || "").trim().match(/^(\d+(?:\.\d+)?)(ث|د|س|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2].toLowerCase();
  const mult = ["ث", "s", "sec", "secs", "second", "seconds"].includes(u)
    ? 1000
    : ["د", "m", "min", "mins", "minute", "minutes"].includes(u)
      ? 60000
      : 3600000;
  const ms = n * mult;
  return Number.isSafeInteger(Math.round(ms)) && ms >= 1000 ? Math.round(ms) : null;
}

function longTimeout(callback, ms) {
  let timer = null, cancelled = false, remaining = Math.max(0, Number(ms) || 0);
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
    try { return Promise.resolve(fn.apply(api, values)); } catch (e) { return Promise.reject(e); }
  }
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(t); err ? reject(err) : resolve(val); };
    const t = setTimeout(() => finish(new Error(`${name} timed out`)), 30000);
    try {
      const result = fn.apply(api, [...values, (err, val) => finish(err, val)]);
      if (result?.then) result.then(v => finish(null, v), finish);
    } catch (e) { finish(e); }
  });
}

function mentionID(event) {
  const ids = Object.keys(event?.mentions || {});
  return ids[0] || "";
}

// ===== إدارة سجل فوارق 16 دقيقة ولقطات الشاشة =====
function ensureGapStore() {
  fs.mkdirSync(ANGEL_GAP_DIR, { recursive: true });
  if (!fs.existsSync(ANGEL_GAP_INDEX_FILE)) {
    fs.writeFileSync(ANGEL_GAP_INDEX_FILE, JSON.stringify([], null, 2), "utf8");
  }
}

function loadGapRecords() {
  ensureGapStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(ANGEL_GAP_INDEX_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveGapRecords(records) {
  ensureGapStore();
  fs.writeFileSync(ANGEL_GAP_INDEX_FILE, JSON.stringify(records, null, 2), "utf8");
}

function createFallbackPngBuffer(lines) {
  // صورة PNG صالحة بواجهة لقطة شاشة داكنة عند عدم توفر أداة لقطة شاشة خارجية
  const zlib = require("node:zlib");
  const width = 960;
  const height = 540;
  const rowStride = width * 4 + 1;
  const raw = Buffer.alloc(rowStride * height);

  const palette = [
    [18, 22, 30, 255],
    [34, 42, 58, 255],
    [56, 130, 246, 255],
    [226, 232, 240, 255]
  ];

  for (let y = 0; y < height; y++) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x++) {
      let col = palette[0];
      if (y < 76) col = palette[1];
      else if (y >= 84 && y <= 90 && x >= 36 && x <= width - 36) col = palette[2];
      else if (y >= 115 && y <= 470 && x >= 36 && x <= width - 36 && (y % 44 < 22)) {
        col = ((x + y) % 19 === 0) ? palette[3] : [25, 31, 42, 255];
      }
      const px = rowStart + 1 + x * 4;
      raw[px] = col[0];
      raw[px + 1] = col[1];
      raw[px + 2] = col[2];
      raw[px + 3] = col[3];
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const tBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([tBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, tBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

async function captureGapScreenshot(record) {
  ensureGapStore();
  const indexNumber = record.number;
  const imgPath = path.join(ANGEL_GAP_DIR, `gap-${indexNumber}-${Date.now()}.png`);
  const metaPath = path.join(ANGEL_GAP_DIR, `gap-${indexNumber}-${Date.now()}.txt`);

  const detailsText = [
    `ANGEL 16-MIN GAP SCREENSHOT #${indexNumber}`,
    `Time: ${record.createdAt}`,
    `Group Name: ${record.groupName}`,
    `Group ID: ${record.groupID}`,
    `Last Sender Name: ${record.lastSenderName}`,
    `Last Sender ID: ${record.lastSenderID}`,
    `Sent Message: ${record.sentMessage}`
  ].join("\n");
  fs.writeFileSync(metaPath, detailsText, "utf8");

  // محاولة التقاط شاشة حقيقية إن توفرت أداة نظام
  const candidates = [
    ["grim", [imgPath]],
    ["scrot", [imgPath]],
    ["import", ["-window", "root", imgPath]]
  ];

  for (const [bin, argsList] of candidates) {
    try {
      await execFileAsync(bin, argsList, { timeout: 6000 });
      if (fs.existsSync(imgPath) && fs.statSync(imgPath).size > 200) {
        return imgPath;
      }
    } catch {}
  }

  // إنشاء صورة PNG محفوظة في حال عدم توفر أداة لقطة شاشة خارجية
  const pngBuf = createFallbackPngBuffer(detailsText.split("\n"));
  fs.writeFileSync(imgPath, pngBuf);
  return imgPath;
}

async function resolveLastSenderInfo(api, state) {
  const lastSenderID = String(state.lastSenderID || state.ownerSenderID || "").trim();
  let lastSenderName = String(state.lastSenderName || "").trim();

  if (lastSenderID && !lastSenderName) {
    try {
      const infoRes = await invokeApi(api, "getUserInfo", [lastSenderID]);
      const u = infoRes?.[lastSenderID] || infoRes || {};
      lastSenderName = String(u.name || u.fullName || u.firstName || "").trim();
    } catch {}
  }

  return {
    lastSenderID: lastSenderID || "غير معروف",
    lastSenderName: lastSenderName || "غير معروف"
  };
}

async function resolveGroupNameForGap(api, state) {
  const tid = String(state.threadID || "").trim();
  let groupName = String(state.groupName || "").trim();
  if (!groupName && tid) {
    try {
      const info = await getThreadInfoSafe(api, tid);
      groupName = String(info?.threadName || info?.name || "").trim();
    } catch {}
  }
  return groupName || tid || "مجموعة";
}

async function leaveThreadCompat(api, tid, botID) {
  const targetTid = String(tid || "").trim();
  if (!targetTid) return;

  if (typeof api.removeUserFromGroup === "function") {
    const me = String(botID || api.getCurrentUserID?.() || "").trim();
    if (me) {
      try {
        await new Promise((resolve, reject) => {
          api.removeUserFromGroup(me, targetTid, err => (err ? reject(err) : resolve()));
        });
        return;
      } catch {}
    }
  }

  if (typeof api.leaveGroup === "function") {
    await new Promise((resolve, reject) => {
      api.leaveGroup(targetTid, err => (err ? reject(err) : resolve()));
    });
  }
}

function parseAngelArgs(inputText) {
  const tokens = String(inputText || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;

  const delays = [];
  let idx = tokens.length - 1;
  while (idx >= 1) {
    const ms = parseInterval(tokens[idx]);
    if (ms == null) break;
    delays.unshift(ms);
    idx--;
  }

  if (!delays.length) return null;
  const message = tokens.slice(0, idx + 1).join(" ").trim();
  if (!message) return null;

  return { message, delays };
}

function recordIncomingActivityForAngel(timers, event) {
  const tid = String(event?.threadID || "").trim();
  if (!tid || !timers || typeof timers !== "object") return;

  const senderID = String(event?.senderID || "").trim();
  const senderName = String(
    event?.senderName ||
    event?.name ||
    event?.userName ||
    event?.messageReply?.senderName ||
    ""
  ).trim();

  for (const [key, st] of Object.entries(timers)) {
    if (!st || st.kind !== "felix-angel" || String(st.threadID) !== tid || st.stopped) continue;

    if (senderID) {
      st.lastSenderID = senderID;
      if (senderName) st.lastSenderName = senderName;
    }

    // إذا كان البوت ينتظر الـ 16 دقيقة ووصلت رسالة جديدة، يكمل الإرسال العشوائي فوراً
    if (st.phase === "gap-16m") {
      st.gapTimer?.clear();
      st.gapTimer = null;
      st.phase = "active";
      st.scheduleRandomSend?.();
      return;
    }

    // في الوضع النشط: إعادة ضبط مؤقت الـ 5 دقائق من الصمت
    if (st.phase === "active") {
      st.armSilenceTimer?.();
    }
  }
}

const h = {};

h.owner = async (api, e, a, s, load, save, t, c) => {
  const list = owners(load() || {}, c);
  const name = String(c?.DEV_NAME || "FELIX DEVELOPER");
  const profile = String(c?.DEV_PROFILE_URL || "غير محدد");
  return send(api, e, [`👑 PRIMARY DEVELOPER: ${name}`, `Facebook: ${profile}`, "OWNER IDS:", ...(list.length ? list.map((id, i) => `${i + 1}. ${id}`) : ["No owner ID is configured. Set DEV_ID in config.json."])].join("\n"));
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
  if ([c?.DEV_ID, ...(c?.DEV_IDS || [])].filter(Boolean).map(String).includes(id)) return send(api, e, "The primary developer cannot be removed.");
  const d = load() || {};
  d.owners = (d.owners || []).map(String).filter(x => x !== id);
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
  d.admins = (d.admins || []).map(String).filter(x => x !== id);
  save(d);
  return send(api, e, `Admin removed: ${id}`);
};

h.admins = async (api, e, a, s, load, save, t, c) => {
  const list = admins(load() || {}, c);
  return send(api, e, list.length ? `🛡️ ${c?.BOT_NAME || "BOT"} ADMINS\n${list.map((id, i) => `${i + 1}. ${id}`).join("\n")}` : "No admins configured.");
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
        else if (v) { clearTimeout(v); clearInterval(v); }
      } catch {}
      delete t[key];
    }
  }
  const d = load() || {};
  for (const field of ["savedGroupNames", "nicknameProtections", "nicknameMemberCache", "protected", "locked", "mutedGroups"]) {
    if (d[field] && typeof d[field] === "object") delete d[field][id];
  }
  if (d.autoReplyEnabled) delete d.autoReplyEnabled[id];
  save(d);
  return send(api, e, "Group settings reset. Global owners, admins and prefix were kept.");
};

h.angel = async (api, e, a, s, load, save, t, c, host, sent, bot) => {
  const id = String(e?.threadID || "");
  if (!id) return;
  const key = `angel:${id}`;
  const old = t[key];
  const text = raw(a);

  if (/^(off|stop)$/i.test(text)) {
    old?.stop?.();
    delete t[key];
    return send(api, e, old ? "Random sender stopped." : "Random sender is not running.");
  }

  // عرض قائمة فوارق الـ 16 دقيقة: angel menu
  if (/^menu$/i.test(text)) {
    const records = loadGapRecords();
    if (!records.length) {
      return send(api, e, "لا توجد فوارق 16 دقيقة مسجلة حالياً.");
    }
    const listLines = records.map(r =>
      `${r.number}. الغروب: ${r.groupName} (${r.groupID}) | آخر مرسل: ${r.lastSenderName} (${r.lastSenderID})`
    );
    return send(api, e, ["📋 فوارق 16 دقيقة:", ...listLines, "", "لإرسال لقطة الشاشة اكتب: angel [الرقم]"].join("\n"));
  }

  // إرسال لقطة الشاشة لفارق معين: angel [رقم]
  if (/^\d+$/.test(text)) {
    const num = parseInt(text, 10);
    const records = loadGapRecords();
    const item = records.find(r => Number(r.number) === num);
    if (!item) {
      return send(api, e, `لا يوجد فارق بالرقم (${num}).`);
    }
    if (!item.screenshotPath || !fs.existsSync(item.screenshotPath)) {
      item.screenshotPath = await captureGapScreenshot(item);
      saveGapRecords(records);
    }
    const stream = fs.createReadStream(item.screenshotPath);
    try {
      await api.sendMessage(
        {
          body: `📸 لقطة شاشة الفارق #${item.number}\nالغروب: ${item.groupName} (${item.groupID})\nآخر مرسل: ${item.lastSenderName} (${item.lastSenderID})`,
          attachment: stream
        },
        id
      );
    } finally {
      try { stream.destroy(); } catch {}
    }
    return;
  }

  const parsed = parseAngelArgs(text);
  if (!parsed) {
    return send(
      api,
      e,
      "الاستخدام:\nangel (النص) [وقت1] [وقت2] ...\nمثال: angel مرحبا 10ث 25ث 40ث 1د\nلإيقاف: angel off\nللقائمة: angel menu\nللقطة الشاشة: angel [الرقم]"
    );
  }

  old?.stop?.();

  let initialGroupName = "";
  try {
    const info = await getThreadInfoSafe(api, id);
    initialGroupName = String(info?.threadName || info?.name || "").trim();
  } catch {}

  const state = {
    kind: "felix-angel",
    threadID: id,
    groupName: initialGroupName,
    message: parsed.message,
    delays: parsed.delays,
    phase: "active", // "active" | "gap-16m" | "stopped"
    stopped: false,
    sendTimer: null,
    silenceTimer: null,
    gapTimer: null,
    lastSenderID: String(e?.senderID || ""),
    lastSenderName: String(e?.senderName || e?.name || ""),
    scheduleRandomSend() {},
    armSilenceTimer() {},
    stop() {
      this.stopped = true;
      this.phase = "stopped";
      this.sendTimer?.clear();
      this.silenceTimer?.clear();
      this.gapTimer?.clear();
      this.sendTimer = null;
      this.silenceTimer = null;
      this.gapTimer = null;
    }
  };

  state.armSilenceTimer = () => {
    state.silenceTimer?.clear();
    if (state.stopped || state.phase !== "active" || t[key] !== state) return;

    state.silenceTimer = longTimeout(() => {
      if (state.stopped || state.phase !== "active" || t[key] !== state) return;

      // توقف الإرسال العشوائي والانتظار 16 دقيقة
      state.sendTimer?.clear();
      state.sendTimer = null;
      state.phase = "gap-16m";

      state.gapTimer?.clear();
      state.gapTimer = longTimeout(async () => {
        if (state.stopped || state.phase !== "gap-16m" || t[key] !== state) return;
        state.phase = "stopped";
        state.stopped = true;
        delete t[key];

        const groupName = await resolveGroupNameForGap(api, state);
        const lastSender = await resolveLastSenderInfo(api, state);
        const records = loadGapRecords();
        const nextNumber = records.length ? Math.max(...records.map(r => Number(r.number) || 0)) + 1 : 1;

        const gapRecord = {
          number: nextNumber,
          threadID: id,
          groupName,
          lastSenderName: lastSender.lastSenderName,
          lastSenderID: lastSender.lastSenderID,
          sentMessage: GAP_LEAVE_MESSAGE,
          createdAt: new Date().toISOString(),
          screenshotPath: ""
        };

        try {
          await api.sendMessage(GAP_LEAVE_MESSAGE, id);
        } catch (err) {
          console.log("[ANGEL GAP SEND ERROR]", err?.message || err);
        }

        try {
          gapRecord.screenshotPath = await captureGapScreenshot(gapRecord);
        } catch (err) {
          console.log("[ANGEL SCREENSHOT ERROR]", err?.message || err);
        }

        records.push(gapRecord);
        saveGapRecords(records);

        try {
          await leaveThreadCompat(api, id, bot || api.getCurrentUserID?.());
        } catch (err) {
          console.log("[ANGEL LEAVE ERROR]", err?.message || err);
        }
      }, GAP_WAIT_MS);
    }, SILENCE_THRESHOLD_MS);
  };

  state.scheduleRandomSend = () => {
    state.sendTimer?.clear();
    if (state.stopped || state.phase !== "active" || t[key] !== state) return;

    const chosenDelay = state.delays[Math.floor(Math.random() * state.delays.length)];
    state.sendTimer = longTimeout(async () => {
      if (state.stopped || state.phase !== "active" || t[key] !== state) return;
      try {
        await api.sendMessage(state.message, id);
      } catch (err) {
        console.log("[ANGEL SEND ERROR]", err?.message || err);
      }
      state.scheduleRandomSend();
    }, chosenDelay);
  };

  t[key] = state;

  try {
    await api.sendMessage(state.message, id);
  } catch (err) {
    state.stop();
    delete t[key];
    return send(api, e, `Could not send first message: ${err?.message || err}`);
  }

  state.armSilenceTimer();
  state.scheduleRandomSend();
};

h.autoreply = async (api, e, a, s, load, save, t, c, host, sent, bot, built, custom, commands, access = {}) => {
  const id = String(e?.threadID || "");
  if (!id) return;
  const action = String(a[1] || "").toLowerCase(), d = load() || {};
  d.autoReplyMessages = Array.isArray(d.autoReplyMessages) ? d.autoReplyMessages : [];
  d.autoReplyEnabled = d.autoReplyEnabled && typeof d.autoReplyEnabled === "object" ? d.autoReplyEnabled : {};
  if (action === "on" || action === "off") {
    d.autoReplyEnabled[id] = action === "on";
    save(d);
    return send(api, e, action === "on" ? "Random auto-reply enabled in this chat." : "Auto-reply disabled in this chat.");
  }
  if (action === "list") return send(api, e, d.autoReplyMessages.length ? `Configured replies:\n${d.autoReplyMessages.map((v, i) => `${i + 1}. ${v}`).join("\n")}` : "No reply texts configured.");
  if (action === "clear") {
    if (!access.isDeveloper) return send(api, e, "Only the developer can edit reply texts.");
    d.autoReplyMessages = [];
    save(d);
    return send(api, e, "Auto-reply texts cleared.");
  }
  const text = raw(a), content = text.replace(/^(set|add)\s+/i, "");
  if (!content || /^(set|add)$/i.test(text)) return send(api, e, "Usage: /autoreply [text 1 | text 2]\n/autoreply on\n/autoreply off\n/autoreply list\n/autoreply clear");
  if (!access.isDeveloper) return send(api, e, "Only the developer can define auto-reply texts.");
  const add = /^add\s+/i.test(text);
  const rows = content.split("|").map(x => x.trim()).filter(Boolean);
  if (!rows.length) return send(api, e, "Enter at least one reply text.");
  d.autoReplyMessages = add ? [...d.autoReplyMessages, ...rows] : rows;
  save(d);
  return send(api, e, `${rows.length} random reply text(s) saved. Use /autoreply on to enable.`);
};

h.ping = async (api, e) => send(api, e, `🏓 Pong${Number(e?.timestamp) > 0 ? ` — ${Math.max(0, Date.now() - Number(e.timestamp))}ms` : ""}`);
h.info = async (api, e, a) => {
  const target = String(a?.[1] || e.threadID);
  try {
    const x = await getThreadInfoSafe(api, target);
    return send(api, e, ["📌 CHAT INFO", `Name: ${x?.threadName || x?.name || "Private chat"}`, `Chat ID: ${target}`, `Type: ${x?.isGroup ? "Group" : "Private"}`, `Members: ${x?.participantIDs?.length || 0}`, `Group admins: ${x?.adminIDs?.length || 0}`].join("\n"));
  } catch (err) {
    return send(api, e, `Could not read chat info: ${err?.message || err}`);
  }
};
h.id = async (api, e, a) => send(api, e, `Chat ID: ${e?.threadID || "unknown"}\nUser ID: ${a[1] || mentionID(e) || e?.senderID || "unknown"}`);
h.profile = async (api, e, a) => {
  const id = String(a[1] || mentionID(e) || e?.senderID || "");
  if (!id) return send(api, e, "Usage: /profile [user ID] or mention a user.");
  try {
    const result = await invokeApi(api, "getUserInfo", [id]);
    const u = result?.[id] || result || {};
    return send(api, e, ["👤 USER PROFILE", `Name: ${u.name || u.fullName || "Unknown"}`, `User ID: ${id}`, `Gender: ${u.gender ?? "Unknown"}`, `Profile: ${u.profileUrl || u.profile_url || "Unavailable"}`].join("\n"));
  } catch (err) {
    return send(api, e, `Could not load profile: ${err?.message || err}`);
  }
};
h.say = async (api, e, a) => {
  const text = raw(a);
  if (!text) return send(api, e, "Usage: /say [text]");
  return api.sendMessage(text, String(e.threadID));
};
h.time = async (api, e) => send(api, e, "Current time (Cairo): " + new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", dateStyle: "full", timeStyle: "medium" }).format(new Date()));
h.uptime = async (api, e, a, start, load, save, t, c) => send(api, e, `${c?.BOT_NAME || "FELIX"} uptime: ${duration(Date.now() - Number(start || Date.now()))}`);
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
    const out = [...all.values()].map((x, i) => `${i + 1}. ${x.threadName || x.name || (x.isGroup ? "Group" : "Chat")} — ${x.threadID}`);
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
  return send(api, e, ["📬 CHAT COMMANDS", `${p}chats — list recent chats`, `${p}chatinfo [ID] — details for this chat`, `${p}send [ID] [text] — owner only`, `${p}id — show chat and user IDs`].join("\n"));
};
h.status = async (api, e, a, start, load, save, t, c) => {
  const x = stats.summary("all");
  return send(api, e, [`🟢 ${c?.BOT_NAME || "FELIX"} STATUS`, "State: ONLINE", `Bot: ${c?.BOT_NAME || "FELIX"}`, `Uptime: ${duration(Date.now() - Number(start || Date.now()))}`, `Messages: ${x.messages || 0}`, `Commands: ${x.commands || 0}`, `Active users: ${x.activeUsers || 0}`, `Active chats: ${x.activeGroups || 0}`, `Active timers: ${Object.keys(t || {}).length}`].join("\n"));
};
h.settings = async (api, e, a, s, load, save, t, c) => {
  const d = load() || {};
  return send(api, e, [`⚙️ ${c?.BOT_NAME || "BOT"} SETTINGS`, `Developer: ${c?.DEV_NAME || "FELIX DEVELOPER"}`, `Developer profile: ${c?.DEV_PROFILE_URL || "غير محدد"}`, `Prefix: ${d.prefix || "/"}`, `Public mode: ${d.publicMode === true ? "ON" : "OFF"}`, `Bot nickname: ${c?.BOT_NICK || "FELIX"}`, `Nickname guard: ${c?.NICK_GUARD_ENABLED === false ? "OFF" : "ON"}`, `Admins: ${(d.admins || []).length}`, `Auto-reply texts: ${(d.autoReplyMessages || []).length}`, `Auto-reply here: ${d.autoReplyEnabled?.[String(e.threadID)] ? "ON" : "OFF"}`].join("\n"));
};
h.logs = async (api, e) => {
  const x = stats.summary("all");
  const top = (x.topCommands || []).map((v, i) => `${i + 1}. ${v.name}: ${v.count}`).join("\n");
  return send(api, e, ["📋 ADMIN LOGS", `Messages: ${x.messages || 0}`, `Commands: ${x.commands || 0}`, `Errors: ${x.commandErrors || 0}`, `Unauthorized: ${x.unauthorizedCommands || 0}`, "Top commands:", top || "No command history yet."].join("\n"));
};
h.backup = async (api, e, a, s, load, save, t, c) => {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const name = `settings-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const safe = { BOT_NAME: c?.BOT_NAME, BOT_NICK: c?.BOT_NICK, DEV_NAME: c?.DEV_NAME, DEV_PROFILE_URL: c?.DEV_PROFILE_URL, DEV_NICK: c?.DEV_NICK, NICK_GUARD_ENABLED: c?.NICK_GUARD_ENABLED, DEV_NICK_GUARD_ENABLED: c?.DEV_NICK_GUARD_ENABLED };
    fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify({ version: 1, createdAt: new Date().toISOString(), data: load() || {}, config: safe }, null, 2), { mode: 0o600 });
    return send(api, e, `Settings backup saved: ${name}`);
  } catch (err) {
    return send(api, e, `Backup failed: ${err?.message || err}`);
  }
};
h.restore = async (api, e, a, s, load, save, t, c) => {
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter(x => /^settings-[\w.-]+\.json$/.test(x)).sort();
    if (!files.length) return send(api, e, "No settings backup found.");
    const requested = String(a[1] || "").trim();
    const name = requested ? path.basename(requested) : files[files.length - 1];
    if (!files.includes(name)) return send(api, e, "Backup not found. Use /restore or /restore [filename].");
    const b = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name), "utf8"));
    if (b?.version !== 1 || !b.data || typeof b.data !== "object") throw new Error("invalid backup");
    save(b.data);
    const allowed = ["BOT_NAME", "BOT_NICK", "DEV_NAME", "DEV_PROFILE_URL", "DEV_NICK", "NICK_GUARD_ENABLED", "DEV_NICK_GUARD_ENABLED"];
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
      try { current = JSON.parse(fs.readFileSync(configPath, "utf8")); } catch {}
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
