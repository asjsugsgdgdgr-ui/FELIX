"use strict";

const { send, downloadImage, invoke } = require("../FELIX/felix-command-utils");

function firstImageAttachment(message) {
  const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
  return attachments.find(item => {
    const type = String(item?.type || "").toLowerCase();
    return type === "photo" || type === "image" || /image\//i.test(String(item?.mimeType || item?.contentType || ""));
  }) || attachments.find(item => item && (item.url || item.largePreviewUrl || item.previewUrl));
}

function attachmentUrl(item) {
  return item?.largePreviewUrl || item?.previewUrl || item?.url || item?.href || null;
}

module.exports = async function changeAvatarCommand(api, event, args) {
  const threadID = String(event?.threadID || "");
  if (!threadID) return;

  if (typeof api.changeAvatar !== "function") {
    return send(api, event, "Profile photo changes are not supported by the installed FCA library.");
  }

  const directUrl = String(args.slice(1).join(" ") || "").trim();
  const attachment = firstImageAttachment(event) || firstImageAttachment(event?.messageReply);
  const url = directUrl || attachmentUrl(attachment);
  if (!url) {
    return send(api, event, "Attach an image to /setavatar, provide an HTTPS image URL, or reply to an image with /setavatar.");
  }

  let image;
  try {
    image = await downloadImage(url, "felix-profile-image");
    await invoke(api, "changeAvatar", [image], 60000);
    return send(api, event, "Bot profile photo update request sent.");
  } catch (error) {
    image?.destroy?.();
    return send(api, event, `Profile photo update failed: ${String(error?.message || error).slice(0, 180)}`);
  }
};

module.exports.aliases = ["avatar", "changeavatar", "botavatar"];
