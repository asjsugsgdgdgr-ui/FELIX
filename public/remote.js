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

  async function loadThreads(sessionId, listEl, selectEl) {
    try {
      const d = await call(`/api/remote/threads?session=${sessionId}`);
      chat.threads = d.threads;
      if (listEl) listEl.innerHTML = d.threads.length ? d.threads.map(t => `<button class="chat-item" data-tid="${esc(t.id)}"><b>${esc(t.name)}${t.isGroup ? " 👥" : ""}</b><small>${esc(t.snippet)}</small></button>`).join("") : '<div class="muted chat-empty">لا توجد محادثات.</div>';
      if (selectEl) selectEl.innerHTML = '<option value="">اختر محادثة…</option>' + d.threads.map(t => `<option value="${esc(t.id)}">${esc(t.name)}${t.isGroup ? " (قروب)" : " (خاص)"}</option>`).join("");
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
      box.innerHTML = d.messages.map(m => `<div class="bubble ${m.sender === d.botID ? "me" : ""}">${m.sender !== d.botID ? `<small>${esc(m.senderName || m.sender)}</small>` : ""}${esc(m.body)}</div>`).join("");
      if (atBottom) box.scrollTop = box.scrollHeight;
    } catch {}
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
  $("#msgSession").addEventListener("change", () => { chat.current = null; loadThreads($("#msgSession").value, $("#chatList")); });

  $("#remReload").addEventListener("click", () => loadThreads($("#remSession").value, null, $("#remThread")));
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
      chat.timer = setInterval(loadHistory, 5000);
    }
    if (e.detail === "remote") loadThreads($("#remSession").value, null, $("#remThread"));
  });
})();
