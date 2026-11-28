"use strict";

const { spawn } = require("node:child_process");

const WIDTH = 1200;
const HEIGHT = 1120;

function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
  }[char]));
}

function safeText(value, fallback = "—", max = 48) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return (text || fallback).slice(0, max);
}

function durationLabel(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(value / 86400);
  const hours = Math.floor((value % 86400) / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const rest = value % 60;
  if (days) return `${days} يوم و ${hours} ساعة`;
  if (hours) return `${hours} ساعة و ${minutes} دقيقة`;
  if (minutes) return `${minutes} دقيقة و ${rest} ثانية`;
  return `${rest} ثانية`;
}

function text(x, y, value, options = {}) {
  const {
    size = 22,
    fill = "#f3efff",
    weight = 500,
    anchor = "start",
    family = "Noto Sans Arabic, DejaVu Sans, sans-serif",
    direction = "rtl",
    letterSpacing = 0
  } = options;
  return `<text x="${x}" y="${y}" fill="${fill}" font-family="${family}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" direction="${direction}" unicode-bidi="plaintext" letter-spacing="${letterSpacing}">${escapeXml(value)}</text>`;
}

function sessionPill(x, y, label, online) {
  const fill = online ? "#12372f" : "#3a202d";
  const dot = online ? "#56e0ad" : "#ff8298";
  const word = online ? "متصلة" : "متوقفة";
  return `<g><rect x="${x}" y="${y}" width="190" height="42" rx="21" fill="${fill}"/><circle cx="${x + 169}" cy="${y + 21}" r="5" fill="${dot}"/><text x="${x + 150}" y="${y + 28}" text-anchor="start" direction="rtl" fill="#f5f0ff" font-family="Noto Sans Arabic, DejaVu Sans, sans-serif" font-size="16" font-weight="600">${escapeXml(label)} · ${word}</text></g>`;
}

function buildSvg(data = {}) {
  const panelOnline = data.panelOnline === true;
  const currentOnline = data.online === true;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  const s1 = sessions.find(item => String(item.id) === "1") || {};
  const s2 = sessions.find(item => String(item.id) === "2") || {};
  const panelUptime = safeText(data.panelUptime, "غير متاح", 40);
  const systemUptime = safeText(data.systemUptime, "غير متاح", 40);
  const system = data.system && typeof data.system === "object" ? data.system : {};
  const cpuModel = safeText(system.cpuModel, "غير معروف", 64);
  const logicalCores = Number(system.logicalCores) || 0;
  const architecture = safeText(system.architecture, "غير معروف", 16);
  const nodeVersion = safeText(system.node || data.node, "غير معروف", 20);
  const platform = safeText(system.platform || data.platform, "غير معروف", 40);
  const layers = Array.isArray(system.protectionLayers) ? system.protectionLayers : [];
  const capturedAt = safeText(data.capturedAt, "غير معروف", 60);
  const botName = safeText(data.botName, "FELIX", 30);
  const sessionId = safeText(data.sessionId, "1", 4);
  const metricCards = [
    { label: "إجمالي الرسائل", value: data.messages, accent: "#9a7dff", icon: "✉" },
    { label: "الأوامر المنفذة", value: data.commands, accent: "#5ccce8", icon: "⌘" },
    { label: "المستخدمون النشطون", value: data.activeUsers, accent: "#52d9a7", icon: "♙" },
    { label: "المجموعات النشطة", value: data.activeGroups, accent: "#efbd70", icon: "◎" },
    { label: "أخطاء الأوامر", value: data.errors, accent: "#ff8196", icon: "!" },
    { label: "استهلاك الذاكرة", value: `${safeText(data.memoryMB, "0", 12)} MB`, accent: "#ad8cff", icon: "▤" }
  ];

  const cards = metricCards.map((item, index) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    const x = 62 + col * 358;
    const y = 830 + row * 112;
    const value = typeof item.value === "number" ? new Intl.NumberFormat("en-US").format(item.value) : safeText(item.value, "0", 24);
    return `<g>
      <rect x="${x}" y="${y}" width="332" height="88" rx="17" fill="#151d35" stroke="#30294f" stroke-width="1"/>
      <rect x="${x}" y="${y}" width="5" height="88" rx="2" fill="${item.accent}"/>
      <text x="${x + 302}" y="${y + 30}" text-anchor="start" direction="rtl" fill="#aeb4ca" font-family="Noto Sans Arabic, DejaVu Sans, sans-serif" font-size="17">${escapeXml(item.label)}</text>
      <text x="${x + 26}" y="${y + 66}" fill="#f6f1ff" font-family="Inter, DejaVu Sans, sans-serif" font-size="28" font-weight="800">${escapeXml(value)}</text>
      <text x="${x + 302}" y="${y + 66}" text-anchor="end" fill="${item.accent}" font-family="Inter, DejaVu Sans, sans-serif" font-size="21" font-weight="800">${escapeXml(item.icon)}</text>
    </g>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#090d1b"/><stop offset="0.56" stop-color="#11142a"/><stop offset="1" stop-color="#090b17"/></linearGradient>
    <linearGradient id="brand" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7c55e9"/><stop offset="1" stop-color="#55c9e8"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="#8a5bff" stop-opacity=".27"/><stop offset="1" stop-color="#8a5bff" stop-opacity="0"/></radialGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="16"/></filter>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
  <circle cx="1090" cy="70" r="260" fill="url(#glow)"/>
  <circle cx="90" cy="760" r="250" fill="url(#glow)"/>
  <rect x="24" y="22" width="1152" height="1076" rx="28" fill="#0f1427" stroke="#30294e" stroke-width="1.5"/>
  <rect x="24" y="22" width="1152" height="7" rx="3.5" fill="url(#brand)"/>
  <g>
    <rect x="62" y="58" width="64" height="64" rx="19" fill="#211b3f" stroke="#7254bc" stroke-width="1.5"/>
    <text x="94" y="104" text-anchor="middle" fill="#eee5ff" font-family="Inter, DejaVu Sans, sans-serif" font-size="44" font-weight="900">F</text>
    ${text(1110, 82, "FELIX · مركز حالة التشغيل", { size: 27, weight: 800, anchor: "start" })}
    ${text(1110, 111, "تقرير مباشر من لوحة التحكم · يتم إنشاء صورة جديدة عند كل طلب", { size: 16, fill: "#858da9", anchor: "start" })}
  </g>
  <line x1="62" y1="146" x2="1138" y2="146" stroke="#2c2947"/>

  <rect x="62" y="170" width="1076" height="126" rx="20" fill="#171d35" stroke="#343052"/>
  <rect x="62" y="170" width="6" height="126" rx="3" fill="${panelOnline ? "#4bd6a0" : "#ff7185"}"/>
  ${text(1096, 207, "حالة الواجهة", { size: 18, fill: "#aeb4ca", anchor: "start" })}
  ${text(1096, 250, panelOnline ? "متصلة وتعمل" : "غير متصلة أو لم يصل تحديثها", { size: 28, fill: panelOnline ? "#61e4af" : "#ff8c9d", weight: 800, anchor: "start" })}
  ${text(1096, 278, `مدة تشغيل الواجهة: ${panelUptime}`, { size: 17, fill: "#b8bfd5", anchor: "start" })}
  <line x1="620" y1="191" x2="620" y2="275" stroke="#37324f"/>
  ${text(578, 207, "مدة تشغيل النظام", { size: 18, fill: "#aeb4ca", anchor: "start" })}
  ${text(578, 250, systemUptime, { size: 27, fill: "#8bd5ff", weight: 800, anchor: "start" })}
  ${text(578, 278, `النظام: ${platform} · ${architecture}`, { size: 15, fill: "#b8bfd5", anchor: "start" })}

  ${text(1138, 348, "حالة الجلستين", { size: 19, weight: 700, anchor: "start" })}
  ${sessionPill(62, 316, "الجلسة 01", s1.running === true)}
  ${sessionPill(266, 316, "الجلسة 02", s2.running === true)}
  ${text(1138, 382, `حساب البوت الحالي: ${botName} · جلسة ${sessionId} · ${currentOnline ? "يعمل" : "متوقف"}`, { size: 16, fill: "#878faa", anchor: "start" })}

  <rect x="62" y="414" width="1076" height="158" rx="18" fill="#151d35" stroke="#30294f"/>
  ${text(1105, 450, "موارد النظام والأنوية", { size: 21, weight: 800, anchor: "start" })}
  ${text(1105, 490, `المعالج: ${cpuModel}`, { size: 17, fill: "#c4c9dc", anchor: "start" })}
  ${text(1105, 527, `الأنوية المنطقية: ${logicalCores} · Node.js: ${nodeVersion}`, { size: 17, fill: "#aeb8d2", anchor: "start" })}
  ${text(1105, 555, `الذاكرة: ${safeText(data.memoryMB, "0", 12)} MB مستخدمة من ${Number(system.totalMemoryMb) || 0} MB`, { size: 15, fill: "#929bb7", anchor: "start" })}
  <line x1="620" y1="438" x2="620" y2="550" stroke="#37324f"/>
  ${text(578, 490, `حمل النظام: ${(system.loadAverage || []).join(" / ") || "غير متاح"}`, { size: 16, fill: "#c4c9dc", anchor: "start" })}
  ${text(578, 527, `الواجهة: ${panelOnline ? "متصلة" : "غير متاحة"}`, { size: 17, fill: panelOnline ? "#61e4af" : "#ff8c9d", anchor: "start" })}
  ${text(578, 555, `مدة الواجهة: ${panelUptime}`, { size: 16, fill: "#aeb8d2", anchor: "start" })}

  <rect x="62" y="592" width="1076" height="210" rx="18" fill="#151d35" stroke="#30294f"/>
  ${text(1105, 630, "طبقات حماية FELIX", { size: 21, weight: 800, anchor: "start" })}
  ${layers.map((layer, index) => { const col = index % 2; const row = Math.floor(index / 2); const x = col === 0 ? 620 : 92; const y = 668 + row * 31; const ok = layer.enabled === true; return `<g><circle cx="${x + 470}" cy="${y - 6}" r="5" fill="${ok ? "#56e0ad" : "#ff8298"}"/>${text(x + 450, y, `${safeText(layer.name, "طبقة", 42)} · ${ok ? "مفعّلة" : "غير مفعّلة"}`, { size: 15, fill: ok ? "#c7f6e4" : "#ff9eae", anchor: "start" })}</g>`; }).join("")}

  ${cards}
  <line x1="62" y1="1050" x2="1138" y2="1050" stroke="#2c2947"/>
  ${text(1138, 1080, `آخر التقاط: ${capturedAt}`, { size: 16, fill: "#939bb4", anchor: "start" })}
  <text x="62" y="1080" fill="#7f729e" font-family="Inter, DejaVu Sans, sans-serif" font-size="15" font-weight="700">FELIX CONTROL · LIVE SYSTEM SNAPSHOT</text>
</svg>`;
}

function runRenderer(command, args, input) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    const stdout = [];
    const stderr = [];
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish(new Error("انتهت مهلة إنشاء صورة الحالة."));
    }, 25000);
    const finish = (error, buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(buffer);
    };
    child.stdout.on("data", chunk => stdout.push(chunk));
    child.stderr.on("data", chunk => { if (Buffer.concat(stderr).length < 8000) stderr.push(chunk); });
    child.once("error", error => finish(error));
    child.once("close", code => {
      const buffer = Buffer.concat(stdout);
      if (code !== 0 || buffer.length < 100 || buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
        finish(new Error(`تعذر تحويل بطاقة الحالة إلى PNG: ${Buffer.concat(stderr).toString("utf8").slice(-500) || `renderer exit ${code}`}`));
        return;
      }
      finish(null, buffer);
    });
    child.stdin.on("error", error => finish(error));
    child.stdin.end(input);
  });
}

async function renderSessionCard(data = {}) {
  const svg = buildSvg(data);
  const preferred = process.env.RSVG_CONVERT_PATH || "rsvg-convert";
  try {
    return await runRenderer(preferred, ["--format", "png", "--width", String(WIDTH), "--height", String(HEIGHT)], svg);
  } catch (firstError) {
    const fallback = process.env.IMAGEMAGICK_CONVERT_PATH || "convert";
    try {
      return await runRenderer(fallback, ["-background", "none", "svg:-", "png:-"], svg);
    } catch (secondError) {
      throw new Error(`Image renderer unavailable. Install librsvg2-bin or ImageMagick. ${secondError?.message || firstError?.message || ""}`);
    }
  }
}

module.exports = { renderSessionCard, buildSvg, durationLabel };
