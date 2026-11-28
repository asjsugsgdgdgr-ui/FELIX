"use strict";

function getReply(question) {
  const value = String(question || "").toLowerCase();
  if (!value) return "شتريد؟";
  if (value.includes("شلونك") || value.includes("كيفك") || value.includes("اخبارك") || value.includes("أخبارك")) return "بخير شكراً، شلونك أنت؟";
  if (value.includes("اسمك") || value.includes("منو انت") || value.includes("من أنت")) return "أنا فيليكس 🤖، خادمك في المجموعة.";
  if (value.includes("وين")) return "موجود هنا، وين أكون؟ 😄";
  if (value.includes("شكرا") || value.includes("مشكور")) return "العفو، هذا واجبي 🌹";
  if (value.includes("سلام") || value.includes("هلا") || value.includes("مرحبا")) return "هلا بيك، شتريد؟";
  if (value.includes("احبك") || value.includes("أحبك")) return "وأنا أحبك أكثر 😄";
  if (value.includes("باي") || value.includes("وداعا")) return "باي، لا تنساني 👋";
  if (/[?؟]/.test(value) || ["شنو", "ليش", "متى", "وين"].some(word => value.includes(word))) return "سؤالك حلو، بس ما عندي جواب دقيق لهسه 🤔";
  return "شتريد؟";
}

async function felix(api, event, args) {
  const question = String(args?.rawText || args?.slice?.(1)?.join(" ") || "").trim();
  return api.sendMessage(getReply(question), String(event.threadID), undefined);
}

felix.aliases = ["فيليكس", "فليكس"];
module.exports = felix;
