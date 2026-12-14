"use strict";
(() => {
  const $ = s => document.querySelector(s);
  const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const call = async (url, body) => {
    const r = await fetch(url, { credentials: "same-origin", method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "تعذر التنفيذ.");
    return d;
  };
  const note = (m, e) => { const n = document.createElement("div"); n.className = "toast" + (e ? " error" : ""); n.textContent = m; $("#toastArea").appendChild(n); setTimeout(() => n.remove(), 3700); };
  const chat = { threads: [], current: null, botID: "", timer: null };
  const SECTION = { inbox: "", pending: "طلب", other: "طلب", archived: "أرشيف" };
  const matchFilter = (t, f) => f === "all" || (f === "private" && !t.isGroup && t.section === "inbox") || (f === "group" && t.isGroup) || (f === "pending" && (t.section === "pending" || t.section === "other")) || (f === "archived" && t.section === "archived");
  const label = t => `${t.isGroup ? "👥" : "👤"} ${t.name}${SECTION[t.section] ? " [" + SECTION[t.section] + "]" : ""}`;

  function renderList(listEl) {
    const f = $("#chatFilter").value;
    const rows = chat.threads.filter(t => matchFilter(t, f));
    listEl.innerHTML = rows.length ? rows.map(t => `<button class="chat-item" data-tid="${esc(t.id)}"><b>${esc(label(t))}</b><small>${esc(t.snippet)}</small></button>`).join("") : '<div class="muted chat-empty">لا توجد محادثات.</div>';
    if (chat.current) document.querySelectorAll(".chat-item").forEach(b => b.classList.toggle("active", b.dataset.tid === chat.current));
  }

  async function loadThreads(sessionId, listEl, selectEl, force) {
    try {
      const d = await call(`/api/remote/threads?session=${sessionId}${force ? "&force=1" : ""}`);
      chat.threads = d.threads;
      if (listEl) renderList(listEl);
      if (selectEl) {
        const groups = [["inbox", "الخاص والقروبات"], ["pending", "طلبات المراسلة"], ["other", "رسائل أخرى"], ["archived", "الأرشيف"]];
        selectEl.innerHTML = '<option value="">اختر محادثة…</option>' + groups.map(([k, title]) => {
          const rows = d.threads.filter(t => t.section === k);
          return rows.length ? `<optgroup label="${title}">${rows.map(t => `<option value="${esc(t.id)}">${esc(label(t))}</option>`).join("")}</optgroup>` : "";
        }).join("");
      }
    } catch (e) {
      if (listEl) listEl.innerHTML = `<div class="muted chat-empty">${esc(e.message)}</div>`;
      note(e.message, true);
    }
  }

  async function loadHistory() {
    if (!chat.current) return;
    try {
      const d = await call(`/api/remote/history?session=${$("#msgSession").value}&threadID=${chat.current}`);
      chat.botID = d.botID;
      const box = $("#chatMessages");
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      const att = m => (m.attachments || []).map(a => /photo|image|animated_image|sticker/i.test(a.type) && a.url ? `<img class="chat-img" loading="lazy" src="/api/remote/img?session=${$("#msgSession").value}&url=${encodeURIComponent(a.url)}" alt="">` : `<em>[${esc(a.type || "مرفق")}${a.name ? ": " + esc(a.name) : ""}]</em>`).join("");
      box.innerHTML = d.messages.map(m => `<div class="bubble ${m.sender === d.botID ? "me" : ""}">${m.sender !== d.botID ? `<small>${esc(m.senderName || m.sender)}</small>` : ""}${att(m)}${esc(m.body)}</div>`).join("");
      if (atBottom) box.scrollTop = box.scrollHeight;
    } catch (e) { if (!chat.errShown) { chat.errShown = true; note(e.message, true); } }
  }

  function openChat(tid) {
    chat.current = tid;
    const t = chat.threads.find(x => x.id === tid);
    $("#chatHead").textContent = t ? t.name : tid;
    $("#chatInput").disabled = false; $("#chatSend").disabled = false;
    document.querySelectorAll(".chat-item").forEach(b => b.classList.toggle("active", b.dataset.tid === tid));
    $("#chatMessages").innerHTML = "";
    loadHistory().then(() => { const b = $("#chatMessages"); b.scrollTop = b.scrollHeight; });
  }

  document.addEventListener("click", e => { const b = e.target.closest(".chat-item"); if (b) openChat(b.dataset.tid); });
  $("#chatForm").addEventListener("submit", async e => {
    e.preventDefault();
    const text = $("#chatInput").value.trim();
    if (!text || !chat.current) return;
    $("#chatInput").value = "";
    try { await call("/api/remote/send", { session: $("#msgSession").value, threadID: chat.current, text }); setTimeout(loadHistory, 800); } catch (err) { note(err.message, true); }
  });
  $("#chatFilter").addEventListener("change", () => renderList($("#chatList")));
  $("#chatImage").addEventListener("change", async e => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file || !chat.current) return;
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      const image = cv.toDataURL("image/jpeg", 0.82);
      await call("/api/remote/sendimage", { session: $("#msgSession").value, threadID: chat.current, text: "", image });
      note("تم إرسال الصورة."); setTimeout(loadHistory, 1500);
    } catch (err) { note(err.message || "تعذر إرسال الصورة.", true); }
  });
  $("#msgSession").addEventListener("change", () => { chat.current = null; chat.errShown = false; loadThreads($("#msgSession").value, $("#chatList")); });

  $("#remReload").addEventListener("click", () => loadThreads($("#remSession").value, null, $("#remThread"), true));
  $("#remSession").addEventListener("change", () => loadThreads($("#remSession").value, null, $("#remThread")));
  $("#remRun").addEventListener("click", async () => {
    const threadID = $("#remThreadId").value.trim() || $("#remThread").value;
    const text = $("#remCommand").value.trim();
    if (!threadID || !text) return note("اختر المحادثة واكتب الأمر.", true);
    const t = chat.threads.find(x => x.id === threadID);
    $("#remRun").disabled = true;
    try {
      const d = await call("/api/remote/command", { session: $("#remSession").value, threadID, text, isGroup: t ? t.isGroup : true });
      $("#remResult").textContent = `تم إرسال الأمر: ${d.command}`;
      note("تم تنفيذ الأمر.");
    } catch (err) { $("#remResult").textContent = err.message; note(err.message, true); }
    finally { $("#remRun").disabled = false; }
  });

  document.addEventListener("felix:view", e => {
    clearInterval(chat.timer);
    if (e.detail === "messenger") {
      loadThreads($("#msgSession").value, $("#chatList"));
      chat.timer = setInterval(() => { if (!document.hidden) loadHistory(); }, 4000);
    }
    if (e.detail === "remote") loadThreads($("#remSession").value, null, $("#remThread"));
  });
})();
