// Professional YARI account emails for important events only.
// Sender identity is always YARI; templates never mention an admin.
// Every message is first written to the admin-only emailOutbox. If the
// free EmailJS sender is not configured yet, it stays safely queued as
// pending_setup instead of the app falsely claiming that it was sent.
import {
  db, collection, doc, addDoc, updateDoc, getDocs, query, where, limit,
  serverTimestamp,
} from "./firebase-init.js";
import {
  EMAILJS_PUBLIC_KEY, EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID,
  EMAIL_FROM_NAME,
} from "./email-config.js";

export const emailSenderConfigured = () => Boolean(
  EMAILJS_PUBLIC_KEY && EMAILJS_SERVICE_ID && EMAILJS_TEMPLATE_ID);

const clean = (v, max) => String(v || "").trim().slice(0, max);
const noAdminWord = (v) => clean(v, 4000)
  .replace(/\badmin(?:istrator)?\b/gi, "YARI Team");
const escHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

function wrap(name, heading, paragraphs) {
  const first = clean(name, 80).split(/\s+/)[0] || "there";
  return [
    `Hello ${first},`, "", heading, "",
    ...paragraphs, "",
    "If you need help, please open YARI and contact support from your account.",
    "", "Warm regards,", "YARI Team", "", "This is an automated message from YARI.",
  ].join("\n");
}

const TEMPLATES = {
  blue_tick_approved: (u) => ({
    subject: "Your YARI account is now verified",
    body: wrap(u.name, "Congratulations — your YARI account has received the blue tick.", [
      "The verification badge is now visible on your YARI profile.",
      "Thank you for being part of YARI. Please continue to follow the community guidelines so your verification remains active.",
    ]),
  }),
  blue_tick_removed: (u) => ({
    subject: "Update about verification on your YARI account",
    body: wrap(u.name, "The blue tick has been removed from your YARI account.", [
      "Your account remains available, but the verification badge will no longer appear on your profile.",
      "You may submit a new verification request later if the option is available in YARI.",
    ]),
  }),
  account_restricted: (u) => ({
    subject: "Important update about your YARI account",
    body: wrap(u.name, "Your YARI account has been restricted.", [
      "You may still be able to sign in, but sending messages, posts or stories is currently unavailable.",
      "This action was taken through YARI to protect the community. Please review the community guidelines before using YARI again.",
    ]),
  }),
  account_frozen: (u) => ({
    subject: "Important update about your YARI account",
    body: wrap(u.name, "Your YARI account is currently read-only.", [
      "You can view YARI, but sending messages, posts or stories is temporarily unavailable.",
      "This action was taken through YARI to protect the community.",
    ]),
  }),
  restriction_removed: (u) => ({
    subject: "Your YARI account restriction has been removed",
    body: wrap(u.name, "Good news — your YARI account is active again.", [
      "You can now use YARI normally. Please follow the community guidelines to keep your account in good standing.",
    ]),
  }),
  post_removed: (u) => ({
    subject: "A post was removed from your YARI account",
    body: wrap(u.name, "One of your posts has been removed from YARI.", [
      u.detail ? `Post: “${clean(u.detail, 180)}”` : "The post is no longer visible on YARI.",
      "Content may be removed when it does not follow YARI community guidelines. Please review the guidelines before posting again.",
    ]),
  }),
  custom: (u) => ({
    subject: noAdminWord(u.subject).slice(0, 140) || "A message from YARI",
    body: wrap(u.name, noAdminWord(u.body), []),
  }),
};

async function deliver(id, item) {
  if (!emailSenderConfigured()) return "pending_setup";
  try {
    const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service_id: EMAILJS_SERVICE_ID,
        template_id: EMAILJS_TEMPLATE_ID,
        user_id: EMAILJS_PUBLIC_KEY,
        template_params: {
          from_name: EMAIL_FROM_NAME,
          to_name: item.toName,
          to_email: item.toEmail,
          reply_to: item.toEmail,
          subject: item.subject,
          message: item.body,
          message_html: escHtml(item.body).replace(/\n/g, "<br>"),
        },
      }),
    });
    if (!res.ok) throw new Error(`Email provider returned ${res.status}`);
    await updateDoc(doc(db, "emailOutbox", id), {
      status: "sent", attempts: (item.attempts || 0) + 1,
      sentAt: serverTimestamp(), updatedAt: serverTimestamp(), lastError: "",
    });
    return "sent";
  } catch (err) {
    await updateDoc(doc(db, "emailOutbox", id), {
      status: "failed", attempts: (item.attempts || 0) + 1,
      updatedAt: serverTimestamp(), lastError: clean(err?.message, 160),
    }).catch(() => {});
    return "failed";
  }
}

// Important-event allowlist is deliberate: likes, messages, follows,
// announcements and routine actions must never create email.
export async function queueImportantEmail(input = {}) {
  const type = clean(input.type, 40);
  if (!TEMPLATES[type] || !input.uid) return { status: "skipped" };
  const toEmail = clean(input.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)
      || toEmail.endsWith("@yari.local")) return { status: "no_email" };
  const user = {
    name: clean(input.name, 100), username: clean(input.username, 40),
    detail: input.detail, subject: input.subject, body: input.body,
  };
  const { subject, body } = TEMPLATES[type](user);
  const dedupeKey = clean(input.dedupeKey
    || `${type}:${input.uid}:${new Date().toISOString().slice(0, 10)}`, 180);
  const existing = await getDocs(query(collection(db, "emailOutbox"),
    where("dedupeKey", "==", dedupeKey), limit(1)));
  if (!existing.empty) return { status: "duplicate" };
  const item = {
    toUid: input.uid, toEmail, toName: user.name || "YARI user",
    username: user.username, type, subject, body, dedupeKey,
    status: emailSenderConfigured() ? "queued" : "pending_setup",
    attempts: 0, lastError: "", createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const ref = await addDoc(collection(db, "emailOutbox"), item);
  return { status: await deliver(ref.id, item), id: ref.id };
}

export async function sendPendingEmails(max = 20) {
  if (!emailSenderConfigured()) return { sent: 0, failed: 0, pending: -1 };
  let sent = 0; let failed = 0;
  for (const status of ["pending_setup", "queued", "failed"]) {
    const snap = await getDocs(query(collection(db, "emailOutbox"),
      where("status", "==", status), limit(max)));
    for (const d of snap.docs) {
      const result = await deliver(d.id, d.data());
      if (result === "sent") sent++; else failed++;
    }
  }
  return { sent, failed, pending: 0 };
}
