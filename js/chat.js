// YARI — private chat + group chat (real-time Firestore listeners,
// photo/video/file upload, reply, reactions, edit/delete, pin, typing,
// read ticks, unread counts, mute).

import {
  db, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, limitToLast, endBefore, onSnapshot, serverTimestamp,
  Timestamp, arrayUnion, arrayRemove, increment, writeBatch, deleteField,
} from "./firebase-init.js";
import { privateStateRef } from "./private-state.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtTime, fmtAgo, fmtSize, dmId,
  userName, toast, notify, openModal, confirmModal, openMediaViewer,
  friendlyError, icon, toMillis, chatPref, setChatPref, isStarred,
  toggleStar, openReportModal, registerModalLayer, normalizeMessage,
  nameHTML, verifiedBadge, fitAutoGrow, canViewFullProfile,
  closeModalLayer, isModalOpen,
} from "./core.js";
import {
  uploadMedia, validateFile, previewUrl, avatarUrl,
  videoPosterUrl, videoPreviewUrl, originalDownloadUrl, isMediaConfigured, MEDIA_PENDING_MSG,
} from "./media.js";
import { t, languageLocale } from "./i18n.js";
import { pushHistory, syncPopHistory, goBack, saveRoute, getCurrentRoute, historyTop } from "./history.js";
import {
  getSettings, updateSettings, normalizeRetentionDays, RETENTION_DAYS,
} from "./settings.js";
import { openWallpaperPicker } from "./appearance.js";
import { addSaveNotification } from "./notifications.js";
import {
  bindMentionInput, resolveMentions, notifyMentions, richTextHTML,
} from "./mentions.js";

// ---------- Chhote helpers (v2.6 chat fix batch) ----------
// Core icon set me paperclip/smiley/copy nahi hai (core.js is batch
// me edit nahi ho raha) — isliye ye teen icon yahin local SVG hain.
const CHAT_ICON_PATHS = {
  attach: '<path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  emoji: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
};
const chatIcon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CHAT_ICON_PATHS[name] || ""}</svg>`;

// Rules: message text max 4000, fileName max 200. Lamba naam poora
// batch gira deta tha — naam extension bacha kar 200 par kaato.
export const MSG_TEXT_MAX = 4000;
export function truncateFileName(name, max = 200) {
  const raw = String(name || "");
  if (raw.length <= max) return raw;
  const dot = raw.lastIndexOf(".");
  const ext = dot > 0 && raw.length - dot <= 12 ? raw.slice(dot) : "";
  return raw.slice(0, Math.max(1, max - ext.length)) + ext;
}
// Pending (offline/serverTimestamp abhi nahi aaya) message ka
// createdAt null hota hai — toMillis 0 dekar use list ke sabse
// upar bhej deta tha. Pehli baar dikhne ka samay yaad rakho, sort
// usi se ho; asal timestamp aate hi wahi chalega.
const pendingSeenAt = new Map();
export function messageSortMs(m) {
  const ms = toMillis(m?.createdAt);
  if (ms) { pendingSeenAt.delete(m.id); return ms; }
  if (!pendingSeenAt.has(m.id)) pendingSeenAt.set(m.id, Date.now());
  return pendingSeenAt.get(m.id);
}
const byMessageTime = (a, b) => messageSortMs(a) - messageSortMs(b);

// v3.0.5 optimistic media bubble: Send dabate hi photo bubble
// turant dikhta hai (local preview), upload background me chalta
// hai. Pending message ki id hi asal Firestore message id hai,
// isliye asal message aane par wahi bubble badalta hai — naya
// bubble/flicker nahi. Asal file original quality me hi jati hai;
// compress sirf screen wali chhoti preview hoti hai.
const localPendingMsgs = new Map(); // convId -> [msg]
const newMsgId = () => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => chars[b % chars.length]).join("");
};
function addLocalPending(convId, msg) {
  const list = localPendingMsgs.get(convId) || [];
  list.push(msg);
  localPendingMsgs.set(convId, list);
}
function dropLocalPending(convId, id) {
  const list = localPendingMsgs.get(convId) || [];
  const msg = list.find((m) => m.id === id);
  if (msg) {
    [msg._objectUrl, msg._previewUrl].forEach((u) => {
      if (u) { try { URL.revokeObjectURL(u); } catch (_) {} }
    });
  }
  const rest = list.filter((m) => m.id !== id);
  if (rest.length) localPendingMsgs.set(convId, rest);
  else localPendingMsgs.delete(convId);
}
function localPendingFor(convId, excludeIds) {
  return (localPendingMsgs.get(convId) || [])
    .filter((m) => !excludeIds.has(m.id));
}

// ---------- Conversation helpers ----------

export function convOtherUid(conv) {
  return conv.members.find((m) => m !== state.user.uid);
}
// Blocked list mere private state me hai; main.js use
// state.profile.blocked me mirror karta hai — wahi yahan padhte hain.
export const blockedUids = () => state.profile?.blocked || [];
export const isBlockedUid = (uid) => !!uid && blockedUids().includes(uid);
// Block kiye user ke saath DM: recipient (block karne wale) ki chat
// list / home / unread badge me ye chat dikhegi hi nahi. Group par
// ye filter nahi lagta (group baaki doston ka bhi hai).
export const isBlockedDM = (conv) =>
  conv?.type === "dm" && isBlockedUid(convOtherUid(conv));

// Draft key me UID: ek hi phone par dusra account login kare to
// pehle wale ka aadha likha message use na dikhe.
const draftKey = (convId, uid = state.user?.uid) =>
  `yari-draft-${uid || "anon"}-${convId}`;
// Logout par main/auth isse bulaye: is user ke saare draft saaf.
// UID na mile to saare draft (purani bina-UID wali key bhi) saaf —
// aadha likha text agle account ko kabhi na mile.
export function clearAllDrafts(uid = state.user?.uid) {
  try {
    const prefix = uid ? `yari-draft-${uid}-` : "yari-draft-";
    for (const key of Object.keys(localStorage)) {
      // Purani bina-UID key (yari-draft-<convId>) kisi ki bhi ho
      // sakti hai — logout par wo bhi hamesha saaf karo.
      const legacy = key.startsWith("yari-draft-")
        && key.split("-").length === 3;
      if (key.startsWith(prefix) || (uid && legacy)) {
        localStorage.removeItem(key);
      }
    }
  } catch (_) { /* private mode — draft tha hi nahi */ }
}
export function convTitle(conv) {
  if (conv.type === "group") return conv.name || t("Group");
  const p = state.users.get(convOtherUid(conv));
  return p?.name || t("Dost");
}
// Chat list / header ke liye: DM me dost ke naam ke saath blue
// tick bhi (group ke naam par tick nahi lagta).
export function convTitleHTML(conv) {
  if (conv.type === "group") return esc(conv.name || t("Group"));
  return nameHTML(state.users.get(convOtherUid(conv)));
}
export function convSubtitle(conv) {
  if (conv.type === "group") {
    const online = conv.members.filter((uid) =>
      uid === state.user.uid || isOnline(state.users.get(uid))).length;
    return online > 1
      ? `${t("{count} members", { count: conv.members.length })} · ${t("{count} online", { count: online })}`
      : t("{count} members", { count: conv.members.length });
  }
  const p = state.users.get(convOtherUid(conv));
  if (!p) return "";
  if (isOnline(p)) return t("online");
  if (p.privacy?.showLastSeen === false) return `@${p.username}`;
  return p.lastSeen ? t("last seen {time}", { time: fmtAgo(p.lastSeen) }) : `@${p.username}`;
}

// Stored lastMessage canonical Hinglish rehta hai (purane clients +
// notifications ke liye); saath me key/params ho to list me har user
// ko uski apni language me dikhta hai. User ka likha text key ke
// bina rehta hai — wo kabhi translate nahi hota.
export function localizedLastMessage(conv) {
  if (conv.lastMessageKey) {
    return t(conv.lastMessageKey, conv.lastMessageParams || {});
  }
  return conv.lastMessage || "";
}

// Nayi chat/group par Settings wala disappearing default (ghante)
// lagao; conversation me timer seconds me rehta hai.
function disappearingDefaultSec() {
  const h = Number(getSettings().chat.disappearingDefault); return (h >= 168 ? 168 : 24) * 3600;
}

// ---------- Chat retention (auto-delete) ----------
// Har chat ke messages ek tay samay (1/3/7/15 din, default 7) ke
// baad khud delete ho jate hain — "kabhi delete nahi" option nahi
// hai, taaki backend halka rahe aur backend halka rahe.
// Starred/pinned message (keepForever) kabhi auto-delete nahi hota.
// Disappearing timer aur retention dono hon to jo CHHOTA hai wahi
// lagega. Retention ghataane par purane messages ko 24 ghante ki
// mohlat milti hai (retentionChangedAt + 24h) taaki user PDF
// download kar sake — achanak sab gayab nahi hoga.
const DAY_MS = 24 * 3600 * 1000;
export const retentionDaysOf = (conv) =>
  normalizeRetentionDays(conv?.retentionDays);
const retentionDefaultDays = () =>
  normalizeRetentionDays(getSettings().chat.retentionDefaultDays);

// Message kab auto-delete hoga (ms). Infinity = kabhi nahi
// (starred/pinned/keepForever). 0 = pata nahi (createdAt abhi
// server se aaya nahi), use delete mat karo.
export function messageExpiryMs(m, conv) {
  if (!m || m.keepForever || isStarred(m.id)) return Infinity;
  if (conv?.pinnedMessage?.id && conv.pinnedMessage.id === m.id) return Infinity;
  const created = toMillis(m.createdAt);
  if (!created) return 0;
  let retentionExpiry = created + retentionDaysOf(conv) * DAY_MS;
  const changedAt = toMillis(conv?.retentionChangedAt);
  if (changedAt) {
    retentionExpiry = Math.max(retentionExpiry, changedAt + DAY_MS);
  }
  const disappearExpiry = toMillis(m.expiresAt) || Infinity;
  return Math.min(retentionExpiry, disappearExpiry);
}
export const isMessageExpired = (m, conv, now = Date.now()) => {
  const exp = messageExpiryMs(m, conv);
  return exp > 0 && exp !== Infinity && exp <= now;
};

// Messages query ka retention cutoff (v2.3.0 rules): expired
// (retention pura) message dusra member padh hi nahi sakta, aur
// Firestore rules filter nahi hote — query me ek bhi expired doc
// aaya to POORI query permission-denied ho jati hai. Isliye har
// messages query createdAt > cutoff ke saath jati hai. Retention
// ghataane ki 24h mohlat me purane messages bhi padhe ja sakte
// hain, isliye mohlat ke dauraan cutoff 15 din peeche tak jata
// hai (chat khuli rahe aur mohlat
// beech me khatm ho jaye to listener error par naya cutoff ke
// saath dobara lagta hai — subscribeRoom dekho).
// Seema: starred/pinned (keepForever) message cutoff se purana ho
// to is query me nahi aayega — starred list private state ki copy
// se dikhti hai, pinned conv doc me rehta hai.
export function messageRetentionCutoff(conv, now = Date.now()) {
  const days = retentionDaysOf(conv);
  let cutoff = now - days * DAY_MS;
  const changedAt = toMillis(conv?.retentionChangedAt);
  if (changedAt && changedAt + DAY_MS > now) {
    // Mohlat me sabse purana (15 din wala) message bhi padha ja
    // sakta hai — PDF download ki mohlat yahi hai.
    cutoff = Math.min(cutoff, changedAt - 15 * DAY_MS);
  }
  // Seema se 1 minute aage: client/server ghadi ke chhote farak
  // par bilkul seema wala doc expired hokar query na rok de.
  return Timestamp.fromMillis(cutoff + 60 * 1000);
}

// Exact date + time, warning/PDF ke liye ("28 Dec, 3:45 PM").
export function fmtExactDateTime(ms) {
  const d = new Date(ms);
  return d.toLocaleDateString(languageLocale(),
      { day: "numeric", month: "short", year: "numeric" })
    + ", " + d.toLocaleTimeString(languageLocale(),
      { hour: "numeric", minute: "2-digit" });
}

// System message (group bana, dost add hua…): stored text canonical
// Hinglish, saath me sysKey/sysParams — render har user ki language
// me hota hai. Fail ho jaye to asal kaam nahi rukta.
async function postSystemMessage(convId, sysKey, sysParams = {}) {
  const text = sysKey.replace(/\{(\w+)\}/g, (_, k) => String(sysParams[k] ?? ""));
  try {
    const batch = writeBatch(db);
    batch.set(doc(collection(db, "conversations", convId, "messages")), {
      senderId: state.user.uid, text, type: "system",
      sysKey, sysParams,
      mediaUrl: "", fileName: "", fileSize: 0,
      mediaPublicId: "", mediaResourceType: "", mediaFormat: "",
      duration: 0, viewOnce: false, viewedBy: [], poll: null,
      forwarded: false, replyTo: null, reactions: {}, edited: false,
      deletedFor: [], deletedEveryone: false,
      readBy: [state.user.uid], createdAt: serverTimestamp(),
      // System message bhi retention se jayega (createdAt se).
      expiresAt: null,
    });
    batch.update(doc(db, "conversations", convId), {
      lastMessage: text, lastMessageKey: sysKey, lastMessageParams: sysParams,
      lastMessageAt: serverTimestamp(), lastSenderId: state.user.uid,
    });
    await batch.commit();
  } catch (_) { /* system message na jaye to bhi kaam ho gaya hai */ }
}
function convAvatar(conv, size = "") {
  if (conv.type === "group") {
    if (conv.photoURL) return `<img class="avatar ${size}" src="${esc(avatarUrl(conv.photoURL))}" alt="" />`;
    return `<div class="avatar ${size}">${esc((conv.name || "G").trim()[0]?.toUpperCase() || "G")}</div>`;
  }
  const p = state.users.get(convOtherUid(conv));
  const online = p && isOnline(p);
  // Ghosting: last-seen band wale user ka online kabhi nahi
  // dikhta — CSS ke liye presence-ghost class (dot bhi hidden).
  const ghost = p?.privacy?.showLastSeen === false;
  return `<div class="avatar-wrap ${online ? "is-online" : ghost ? "presence-ghost" : "is-offline"}" data-presence-uid="${esc(p?.uid || "")}">${avatarHTML(p, size)}<span class="online-dot" ${online ? "" : "hidden"}></span></div>`;
}

export async function ensureDM(otherUid) {
  const id = dmId(state.user.uid, otherUid);
  const ref = doc(db, "conversations", id);
  const createDM = () => setDoc(ref, {
    type: "dm", members: [state.user.uid, otherUid].sort(), admins: [],
    name: "", description: "", photoURL: "", mutedBy: [],
    createdBy: state.user.uid, createdAt: serverTimestamp(),
    lastMessage: "", lastMessageKey: "", lastMessageParams: {},
    lastMessageAt: serverTimestamp(), unread: {},
    pinnedMessage: null, disappearAfterSec: disappearingDefaultSec(),
    retentionDays: retentionDefaultDays(), inviteCode: "",
  });
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    // Purane rules me jo conversation doc abhi bana hi nahi hai, use
    // padhne par Firestore "permission-denied" deta hai (rules
    // resource.data.members dekhte hain, aur doc hai hi nahi) — isliye
    // pehli baar chat kholne par hamesha permission error aata tha aur
    // chat kabhi banti hi nahi thi. Is haalat me doc banane ki koshish
    // karo: doc na ho to ban jayega; doc ho lekin hum member na hon to
    // create/update bhi rules rok denge aur asal error dikhega.
    if (err?.code !== "permission-denied") throw err;
    await createDM();
    return id;
  }
  if (!snap.exists()) {
    await createDM();
  } else if (!(snap.data().members || []).includes(state.user.uid)) {
    // Doc hai lekin members me hum nahi hain — ye asal "not a member"
    // haalat hai, missing-doc wali nahi.
    const err = new Error(t("Ye chat khul nahi payi — shayad aap ab iske member nahi ho."));
    err.code = "permission-denied";
    throw err;
  }
  return id;
}

// 700ms rate-limit (rules) se takraav rokne ke liye saare message
// ek hi queue se ek-ek karke jate hain — text, forward, multi-file,
// voice, poll sab yahin se guzarte hain. Offline me pehla commit
// server ack tak rukta hai, isliye baaki queue me rehte hain aur
// reconnect par 820ms ke antar se jate hain (Firestore ki offline
// queue me ek saath replay hokar rate-limit se girte nahi).
// System message rules me exempt hai, wo queue se bahar hai.
let sendQueue = Promise.resolve();
let lastMsgCommitAt = 0;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
export function sendMessage(conv, opts = {}) {
  if (opts.type === "system") return sendMessageNow(conv, opts);
  const run = async () => {
    const uid = state.user?.uid;
    let last = lastMsgCommitAt;
    try {
      last = Math.max(last,
        Number(localStorage.getItem(`yari-rl-msg-${uid}`)) || 0);
    } catch (_) {}
    const wait = last + 820 - Date.now();
    if (wait > 0) await sleepMs(wait);
    try {
      return await sendMessageNow(conv, opts);
    } finally {
      lastMsgCommitAt = Date.now();
      try {
        localStorage.setItem(`yari-rl-msg-${uid}`, String(lastMsgCommitAt));
      } catch (_) {}
    }
  };
  const p = sendQueue.then(run, run);
  sendQueue = p.catch(() => {});
  return p;
}

async function sendMessageNow(conv, {
  text = "", type = "text", mediaUrl = "", fileName = "", fileSize = 0,
  replyTo = null, mediaPublicId = "", mediaResourceType = "",
  mediaFormat = "", duration = 0, viewOnce = false, poll = null,
  forwarded = false, sysKey = "", sysParams = null, msgId = "",
}) {
  const me = state.user.uid;
  if (type === "video") {
    throw new Error(t("Video sirf story me chalega. Yahan sirf photo bhejo."));
  }
  if (!mediaResourceType) {
    mediaResourceType = type === "photo" ? "image"
      : type === "voice" ? "video" : type === "file" ? "raw" : "";
  }
  if (type !== "voice") duration = 0;
  // Rules ki seema yahin saaf shabdon me batao — permission-denied
  // jaisi ghumti galti user ko samajh nahi aati.
  if (String(text || "").length > MSG_TEXT_MAX) {
    throw new Error(t(
      "Message bahut lamba hai — zyada se zyada {max} akshar bhej sakte ho. Ye {count} akshar ka hai, thoda chhota karke bhejo.",
      { max: MSG_TEXT_MAX, count: String(text).length }));
  }
  fileName = truncateFileName(fileName);
  // Reply quote sirf jaane-pehchane fields ke saath jayega; text
  // 120 par kata rahega (spoof rokne ka asal kaam render par hai —
  // wahan asli message load ho to quote usi se banta hai).
  if (replyTo) {
    replyTo = {
      id: String(replyTo.id || ""), senderId: String(replyTo.senderId || ""),
      text: String(replyTo.text || "").slice(0, 120),
      textKey: String(replyTo.textKey || "").slice(0, 60),
    };
    if (!replyTo.id) replyTo = null;
  }
  if (poll) {
    poll = {
      question: String(poll.question || "").slice(0, 200),
      options: (poll.options || []).slice(0, 6)
        .map((o) => String(o).slice(0, 80)),
      votes: {},
    };
  }
  // Block kiye user ko DM me kuch nahi jayega — text ho ya media,
  // har raasta yahin se guzarta hai.
  if (conv.type === "dm") {
    const other = conv.members.find((m) => m !== me);
    if (other && isBlockedUid(other)) {
      throw new Error(t("Aapne is user ko block kiya hua hai. Pehle unblock karo."));
    }
  }
  const disappearSec = (conv.disappearAfterSec || 0) >= 604800 ? 604800 : 86400;
  // expiresAt sirf disappearing timer ke liye likhte hain (wo
  // retention se chhota ho tab). Retention expiry createdAt se
  // ginni jati hai, taaki retention badhaane par purane messages
  // ko bhi zyada samay mile (messageExpiryMs dekho).
  // Message + conversation update ek hi writeBatch me: ya dono
  // jayenge ya koi nahi. Pehle message jaakar update fail hota to
  // chat list purana preview/unread dikhati aur retry par duplicate
  // message ban jata tha. Notify batch ke BAAD hai (neeche).
  const mentions = type === "system" ? []
    : resolveMentions([text, poll?.question || ""].join(" "), conv.members || []);
  const msgRef = msgId
    ? doc(db, "conversations", conv.id, "messages", msgId)
    : doc(collection(db, "conversations", conv.id, "messages"));
  const msgData = {
    senderId: me, text, type, sysKey, sysParams: sysParams || {}, mentions,
    mediaUrl, fileName, fileSize,
    mediaPublicId, mediaResourceType, mediaFormat, duration,
    viewOnce: !!viewOnce, viewedBy: [], poll, forwarded: !!forwarded,
    replyTo, reactions: {}, edited: false, deletedFor: [],
    deletedEveryone: false, readBy: [me], createdAt: serverTimestamp(),
    expiresAt: disappearSec && disappearSec < retentionDaysOf(conv) * 24 * 3600
      ? new Date(Date.now() + disappearSec * 1000) : null,
  };
  const batch = writeBatch(db);
  batch.set(msgRef, msgData);
  // Preview canonical Hinglish me store hota hai; key/params se chat
  // list har user ki language me dikhati hai. Text message (user ka
  // likha) par key nahi lagti.
  const previewInfo = sysKey ? { text: text.slice(0, 90), key: sysKey, params: sysParams || {} }
    : type === "photo" ? (viewOnce
        ? { text: "Ek baar dekhne wali photo", key: "Ek baar dekhne wali photo", params: {} }
        : { text: "Photo bheji", key: "Photo bheji", params: {} })
    : type === "video" ? { text: "Video bheji", key: "Video bheji", params: {} }
    : type === "voice" ? { text: "Voice message", key: "Voice message", params: {} }
    : type === "poll" ? { text: `Poll: ${poll?.question || ""}`.slice(0, 90),
        key: "Poll: {question}", params: { question: poll?.question || "" } }
    : type === "file" ? { text: `File: ${fileName}`.slice(0, 90),
        key: "File: {fileName}", params: { fileName: fileName.slice(0, 80) } }
    : { text: text.slice(0, 90), key: "", params: {} };
  const preview = previewInfo.text;
  const muted = new Set(conv.mutedBy || []);
  const updates = {
    lastMessage: preview, lastMessageKey: previewInfo.key,
    lastMessageParams: previewInfo.params,
    lastMessageAt: serverTimestamp(), lastSenderId: me,
  };
  for (const member of conv.members) {
    // Mute kiye hue / mere block kiye hue member ka unread nahi
    // badhega. (Jisne MUJHE block kiya hai, uski list uske private
    // state me hai — sender ko pata nahi chal sakta; us taraf chat
    // list/badge me blocked DM chhupa rehta hai.)
    if (member !== me && !muted.has(member) && !isBlockedUid(member)) {
      updates[`unread.${member}`] = increment(1);
    }
  }
  batch.update(doc(db, "conversations", conv.id), updates);
  // Rate-limit (v2.3.0 rules): 700ms me ek message. Private state
  // ka rlMessageAt usi batch me server time par set hota hai —
  // alag write hota to rules message hi rok dete. System message
  // (group bana/add hua) isse exempt hai, bilkul rules jaisa.
  if (type !== "system") {
    batch.set(privateStateRef(me),
      { rlMessageAt: serverTimestamp() }, { merge: true });
  }
  try {
    await batch.commit();
  } catch (err) {
    // v2.9.1 safety: poora batch permission-denied se gire to
    // message akela (rate-limit ke saath) dobara bhejo — conv
    // preview/unread purana reh sakta hai, lekin message jayega
    // zaroor. Permission-denied matlab pehla batch commit hua
    // hi nahi, isliye duplicate nahi banega (wahi msgRef hai).
    if (err?.code !== "permission-denied" || type === "system") throw err;
    const retry = writeBatch(db);
    retry.set(msgRef, msgData);
    retry.set(privateStateRef(me),
      { rlMessageAt: serverTimestamp() }, { merge: true });
    await retry.commit();
  }

  for (const member of conv.members) {
    if (member === me || muted.has(member) || isBlockedUid(member)
        || mentions.includes(member)) continue;
    if (isOnline(state.users.get(member))) continue;
    const title = conv.type === "group"
      ? `${conv.name} me naya message`
      : `${state.profile.name} ka message`;
    // Notify fail ho to message gaya hua hi maano — error dikhaya
    // to user retry karke duplicate bhej dega.
    try { await notify(member, "message", title, preview, conv.id); } catch (_) {}
  }
  await notifyMentions(
    mentions.filter((uid) => !isBlockedUid(uid)),
    "chat", [conv.id, msgRef.id], text || preview);
  return msgRef.id;
}

// ---------- Chat / group lists ----------

function convRow(conv) {
  const pref = chatPref(conv.id);
  const unread = (conv.unread?.[state.user.uid] || 0) + (pref.markedUnread ? 1 : 0);
  const muted = (conv.mutedBy || []).includes(state.user.uid);
  const prefix = conv.lastSenderId === state.user.uid ? `${t("Aap")}: `
    : conv.type === "group" && conv.lastSenderId ? `${userName(conv.lastSenderId).split(" ")[0]}: ` : "";
  const otherProfile = conv.type === "dm"
    ? state.users.get(convOtherUid(conv)) : null;
  const rowOnline = !!(otherProfile && isOnline(otherProfile));
  const rowGhost = otherProfile?.privacy?.showLastSeen === false;
  return `
  <div class="list-row-wrap${unread ? " has-unread" : ""}${muted ? " is-muted" : ""}${pref.pinned ? " is-pinned-chat" : ""}${rowOnline ? " is-online" : rowGhost ? " presence-ghost" : ""}">
    <button class="list-row grow" data-open-chat="${esc(conv.id)}">
      ${convAvatar(conv)}
      <span class="grow">
        <span class="list-name ellipsis" style="display:block">${pref.pinned ? `<span class="pin-mark">${icon("pinChat")}</span>` : ""}${convTitleHTML(conv)}${muted ? ` <span class="muted small">${icon("mute")}</span>` : ""}</span>
        <span class="list-sub ellipsis" style="display:block">${esc(prefix + (localizedLastMessage(conv) || t("Chat shuru karo")))}</span>
      </span>
      <span style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">
        <span class="time-label ${unread ? "unread-time" : ""}">${esc(fmtTime(conv.lastMessageAt))}</span>
        ${unread ? `<span class="unread-pill">${unread > 99 ? "99+" : unread}</span>` : ""}
      </span>
    </button>
    <button class="icon-btn row-menu-btn" data-chat-menu="${esc(conv.id)}" aria-label="${esc(t("Chat options"))}">${icon("dots")}</button>
  </div>`;
}

function sortedConvs(type) {
  return state.conversations
    .filter((c) => c.type === type)
    // Block kiye user ki DM list me nahi dikhegi (naya message aaye
    // tab bhi nahi) — unblock Settings/Profile ke Blocked users se
    // ya uski profile se hoga, phir chat wapas dikhegi.
    .filter((c) => !isBlockedDM(c))
    .filter((c) => {
      const pref = chatPref(c.id);
      // "Delete chat (mere liye)": naya message aane tak chhupi rahegi.
      return !pref.deletedAt || toMillis(c.lastMessageAt) > pref.deletedAt;
    })
    .sort((a, b) => {
      const pa = chatPref(a.id).pinned ? 1 : 0;
      const pb = chatPref(b.id).pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      // Offline bheja message: lastMessageAt abhi null hai, chat
      // list ke neeche gir jati thi — pending chat upar rakho.
      const sortMs = (c) => toMillis(c.lastMessageAt)
        || (c.lastMessage ? Number.MAX_SAFE_INTEGER : 0);
      return sortMs(b) - sortMs(a);
    });
}

let chatSearch = "";
let showArchived = false;

function bindConvRows(el) {
  $$("[data-open-chat]", el).forEach((b) => b.onclick = () => openChatRoom(b.dataset.openChat));
  $$("[data-chat-menu]", el).forEach((b) => b.onclick = () => {
    const conv = state.conversations.find((c) => c.id === b.dataset.chatMenu);
    if (conv) openChatListMenu(conv);
  });
}

export function openChatListMenu(conv) {
  const pref = chatPref(conv.id);
  const muted = (conv.mutedBy || []).includes(state.user.uid);
  const { root, close } = openModal(`
    <div class="modal-title">${esc(convTitle(conv))}</div>
    <button class="setting-row" data-m="pin">${icon("pinChat")}<span class="grow">${esc(pref.pinned ? t("Chat unpin karo") : t("Chat upar pin karo"))}</span></button>
    <button class="setting-row" data-m="archive">${icon("archive")}<span class="grow">${esc(pref.archived ? t("Archive se bahar nikalo") : t("Chat archive karo"))}</span></button>
    <button class="setting-row" data-m="mute">${icon("mute")}<span class="grow">${esc(muted ? t("Notifications on karo (unmute)") : t("Notifications band karo (mute)"))}</span></button>
    <button class="setting-row" data-m="unread">${icon("eye")}<span class="grow">${esc(pref.markedUnread ? t("Padha hua mark karo") : t("Bina padha mark karo (mark unread)"))}</span></button>
    <button class="setting-row" data-m="clear">${icon("trash")}<span class="grow">${esc(t("Chat saaf karo (sirf mere liye)"))}</span></button>
    <button class="setting-row" data-m="delete" style="color:var(--danger)">${icon("trash")}<span class="grow">${esc(t("Chat delete karo (sirf mere liye)"))}</span></button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${esc(t("Cancel"))}</button>`);
  const run = async (fn, msg) => {
    try { await fn(); close(); if (msg) toast(msg); state.refresh(); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const on = (m, fn) => { const b = root.querySelector(`[data-m="${m}"]`); if (b) b.onclick = fn; };
  on("pin", () => run(() => setChatPref(conv.id, { pinned: !pref.pinned }),
    pref.pinned ? t("Chat unpin ho gayi.") : t("Chat upar pin ho gayi.")));
  on("archive", () => run(() => setChatPref(conv.id, { archived: !pref.archived }),
    pref.archived ? t("Chat archive se bahar aa gayi.") : t("Chat archive ho gayi.")));
  on("mute", () => run(() => toggleMute(conv)));
  on("unread", () => run(() => setChatPref(conv.id, { markedUnread: !pref.markedUnread })));
  on("clear", async () => {
    if (await confirmModal(t("Chat saaf karo?"),
      t("Purane messages sirf aapke phone se chhup jayenge. Dusre bande ke paas waise hi rahenge."),
      t("Saaf karo"))) {
      run(() => setChatPref(conv.id, { clearedAt: Date.now() }), t("Chat saaf ho gayi (sirf aapke liye)."));
    }
  });
  on("delete", async () => {
    if (await confirmModal(t("Chat delete karo?"),
      t("Ye chat aapki list se hat jayegi. Naya message aane par wapas dikhegi. Dusre bande par koi asar nahi hoga."),
      t("Delete karo"))) {
      run(() => setChatPref(conv.id, { deletedAt: Date.now(), clearedAt: Date.now() }),
        t("Chat aapki list se hat gayi."));
    }
  });
}

export function renderChats(el) {
  const q = chatSearch.trim().toLowerCase();
  const all = sortedConvs("dm").filter((c) => {
    if (!q) return true;
    const other = state.users.get(c.members.find((m) => m !== state.user.uid));
    return convTitle(c).toLowerCase().includes(q)
      || (other?.username || "").toLowerCase().includes(q)
      || (c.lastMessage || "").toLowerCase().includes(q)
      || localizedLastMessage(c).toLowerCase().includes(q);
  });
  const active = all.filter((c) => !chatPref(c.id).archived);
  const archived = all.filter((c) => chatPref(c.id).archived);
  const list = showArchived ? archived : active;
  const archivedUnread = archived.reduce(
    (n, c) => n + (c.unread?.[state.user.uid] || 0), 0);
  el.innerHTML = `
    <div class="greeting">${esc(t("Chats"))}</div>
    <p class="muted" style="margin-bottom:14px">${esc(t("Doston ke saath private baat-cheet."))}</p>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-chat-search type="search" inputmode="search"
        placeholder="${esc(t("Naam, username ya last message search karo…"))}" aria-label="${esc(t("Naam, username ya last message search karo…"))}" value="${esc(chatSearch)}" />
    </div>
    <button class="btn btn-primary btn-block" data-new-chat style="margin-bottom:14px">${icon("plus")} ${esc(t("Nayi chat shuru karo"))}</button>
    <div class="row" style="gap:10px;margin-bottom:12px;flex-wrap:wrap">
      <button class="chip-btn ${showArchived ? "" : "on"}" data-tab="active">${esc(t("Chats ({count})", { count: active.length }))}</button>
      <button class="chip-btn ${showArchived ? "on" : ""}" data-tab="archived">
        ${icon("archive")} ${esc(t("Archive ({count})", { count: archived.length }))}${archivedUnread ? esc(t(" · {count} naye", { count: archivedUnread })) : ""}</button>
      <span class="grow"></span>
      <button class="chip-btn" data-starred>${icon("star")} ${esc(t("Starred"))}</button>
    </div>
    ${!state.loaded.conversations ? `<div class="empty">${esc(t("Load ho raha hai…"))}</div>`
      : list.length ? `<div class="list">${list.map(convRow).join("")}</div>`
      : `<div class="empty">
          <div class="empty-icon">${icon(q ? "search" : showArchived ? "archive" : "chat")}</div>
          ${q ? `<b>${esc(t("Is search me koi chat nahi mili."))}</b><br>${esc(t("Naam ya message ke kuch shabd badal kar try karo."))}<br><button class="btn btn-ghost" data-clear-search>${esc(t("Search saaf karo"))}</button>`
          : showArchived ? `<b>${esc(t("Archive khaali hai."))}</b><br>${esc(t("Kisi chat ke ⋮ menu se use archive kar sakte ho."))}`
          : `<b>${esc(t("Abhi koi chat nahi hai."))}</b><br>${esc(t("Dost tab me jaakar kisi dost ko choose karo aur pehla message bhejo."))}`}
        </div>`}
    `;
  bindConvRows(el);
  const search = $("[data-chat-search]", el);
  search.oninput = () => {
    chatSearch = search.value;
    const pos = search.selectionStart;
    renderChats(el);
    const again = $("[data-chat-search]", el);
    again.focus();
    try { again.setSelectionRange(pos, pos); } catch (_) {}
  };
  $$("[data-tab]", el).forEach((b) => b.onclick = () => {
    showArchived = b.dataset.tab === "archived";
    renderChats(el);
  });
  const clearSearch = $("[data-clear-search]", el);
  if (clearSearch) clearSearch.onclick = () => { chatSearch = ""; renderChats(el); };
  $("[data-starred]", el).onclick = openStarredMessages;
  $("[data-new-chat]", el).onclick = () => state.navigate("friends");
}

export function openStarredMessages() {
  const list = state.profile?.starredMessages || [];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("star")} ${esc(t("Starred messages ({count})", { count: list.length }))}</div>
    ${list.length ? list.map((s, i) => `
      <button class="list-row" data-star-open="${i}" style="width:100%;text-align:left">
        <span class="grow">
          <span class="list-name ellipsis" style="display:block">${esc(userName(s.senderId))}</span>
          <span class="list-sub ellipsis" style="display:block">${esc(
            s.viewOnce ? t("Ek baar dekhne wala media")
              : s.text || (s.type === "photo" ? t("Photo") : s.type === "video" ? t("Video")
              : s.type === "voice" ? t("Voice message") : s.fileName || t("Message")))}</span>
        </span>
        <span class="time-label">${esc(fmtTime(s.at))}</span>
      </button>`).join("")
      : `<div class="empty"><div class="empty-icon">${icon("star")}</div><b>${esc(t("Koi starred message nahi hai."))}</b><br>${esc(t("Chat me kisi message par tap karke Star dabao, wo yahan save ho jayega."))}</div>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${esc(t("Band karo"))}</button>`);
  $$("[data-star-open]", root).forEach((b) => b.onclick = () => {
    const s = list[Number(b.dataset.starOpen)];
    close();
    if (s?.convId) state.openChat(s.convId);
  });
}

let groupSearch = "";
let showArchivedGroups = false;

export function renderGroups(el) {
  const q = groupSearch.trim().toLowerCase();
  const all = sortedConvs("group").filter((c) =>
    !q || convTitle(c).toLowerCase().includes(q)
      || (c.lastMessage || "").toLowerCase().includes(q));
  const active = all.filter((c) => !chatPref(c.id).archived);
  const archived = all.filter((c) => chatPref(c.id).archived);
  const groups = showArchivedGroups ? archived : active;
  el.innerHTML = `
    <div class="greeting">${esc(t("Groups"))}</div>
    <p class="muted" style="margin-bottom:14px">${esc(t("Poori gang ek saath — photo, video, poll, sab kuch."))}</p>
    <button class="btn btn-primary btn-block" data-create-group style="margin-bottom:10px">${icon("plus")} ${esc(t("Naya group banao"))}</button>
    <button class="btn btn-ghost btn-block" data-join-group style="margin-bottom:14px">${icon("link")} ${esc(t("Invite code se group join karo"))}</button>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-group-search type="search" inputmode="search"
        placeholder="${esc(t("Group search karo…"))}" aria-label="${esc(t("Group search karo…"))}" value="${esc(groupSearch)}" />
    </div>
    <div class="row" style="gap:10px;margin-bottom:12px;flex-wrap:wrap">
      <button class="chip-btn ${showArchivedGroups ? "" : "on"}" data-gtab="active">${esc(t("Groups ({count})", { count: active.length }))}</button>
      <button class="chip-btn ${showArchivedGroups ? "on" : ""}" data-gtab="archived">${icon("archive")} ${esc(t("Archive ({count})", { count: archived.length }))}</button>
    </div>
    ${!state.loaded.conversations ? `<div class="empty">${esc(t("Load ho raha hai…"))}</div>`
      : groups.length ? `<div class="list">${groups.map(convRow).join("")}</div>`
      : `<div class="empty"><div class="empty-icon">${icon("users")}</div><b>${esc(q ? t("Is search me koi group nahi mila.") : showArchivedGroups ? t("Archive khaali hai.") : t("Abhi koi group nahi hai."))}</b><br>${esc(t("Upar button dabakar pehla group banao, ya invite code se kisi group me jud jao."))}</div>`}`;
  bindConvRows(el);
  const search = $("[data-group-search]", el);
  search.oninput = () => {
    groupSearch = search.value;
    const pos = search.selectionStart;
    renderGroups(el);
    const again = $("[data-group-search]", el);
    again.focus();
    try { again.setSelectionRange(pos, pos); } catch (_) {}
  };
  $$("[data-gtab]", el).forEach((b) => b.onclick = () => {
    showArchivedGroups = b.dataset.gtab === "archived";
    renderGroups(el);
  });
  $("[data-create-group]", el).onclick = openCreateGroup;
  $("[data-join-group]", el).onclick = () => openJoinGroup();
}

function bindFilePickerNames(root) {
  $$(".file-picker-input", root).forEach((input) => {
    input.addEventListener("change", () => {
      const picker = input.closest(".file-picker");
      const name = picker?.querySelector("[data-file-picker-name]");
      if (name) name.textContent = input.files?.[0]?.name
        || t("Koi photo choose nahi hui");
      picker?.classList.toggle("has-file", !!input.files?.[0]);
    });
  });
}

export function openCreateGroup() {
  const friendProfiles = [...state.friends]
    .map((uid) => state.users.get(uid)).filter(Boolean);
  if (!friendProfiles.length) {
    toast(t("Group banane ke liye pehle kam se kam ek dost hona chahiye."), true);
    state.navigate("friends");
    return;
  }
  const selected = new Set();
  const { root, close } = openModal(`
    <div class="modal-title">${esc(t("Naya group banao"))}</div>
    <div class="field"><label>${esc(t("Group ka naam"))}</label>
      <input class="input" data-g-name maxlength="60" placeholder="${esc(t("Jaise: Apni Gang"))}" /></div>
    <div class="field"><label>${esc(t("Description (optional)"))}</label>
      <input class="input" data-g-desc maxlength="160" placeholder="${esc(t("Group kis liye hai?"))}" /></div>
    <div class="field"><span class="field-label">${esc(t("Group photo (optional)"))}</span>
      <label class="file-picker">
        <input class="file-picker-input" type="file" accept="image/*" data-g-photo />
        <span class="file-picker-icon">${icon("image")}</span>
        <span class="file-picker-text"><b>${esc(t("Photo choose karo"))}</b>
        <span class="muted small" data-file-picker-name>${esc(t("Koi photo choose nahi hui"))}</span></span>
      </label></div>
    <div class="field"><label>${esc(t("Dost choose karo"))} (<span data-g-count>0</span> ${esc(t("selected"))})</label>
      <input class="input" data-g-search type="search" placeholder="${esc(t("Dost search karo…"))}" style="margin-bottom:8px" />
      <div data-g-members>
        ${friendProfiles.map((p) => `
          <button type="button" class="member-check" data-member="${esc(p.uid)}">
            <span class="checkbox"></span>${avatarHTML(p, "sm")}
            <span class="grow"><b>${nameHTML(p)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
          </button>`).join("")}
      </div>
    </div>
    <div data-g-error></div>
    <button class="btn btn-primary btn-block" data-g-create>${esc(t("Group banao"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`);
  bindFilePickerNames(root);

  $$("[data-member]", root).forEach((btn) => {
    btn.onclick = () => {
      const uid = btn.dataset.member;
      const box = btn.querySelector(".checkbox");
      if (selected.has(uid)) { selected.delete(uid); box.classList.remove("on"); box.textContent = ""; }
      else if (selected.size >= 7) {
        // Rules shuruaati group me zyada se zyada 8 member (main +
        // 7 dost) dete hain — har member dost hona rules check
        // karte hain. Baaki dost baad me add/invite se aayenge.
        toast(t("Shuruaat me zyada se zyada 7 dost add kar sakte ho. Baaki dost group banne ke baad add karo ya invite link bhejo."), true);
        return;
      }
      else { selected.add(uid); box.classList.add("on"); box.textContent = "✓"; }
      $("[data-g-count]", root).textContent = selected.size;
    };
  });
  $("[data-g-search]", root).oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$("[data-member]", root).forEach((btn) => {
      btn.classList.toggle("hidden", !!q && !btn.textContent.toLowerCase().includes(q));
    });
  };

  $("[data-g-create]", root).onclick = async (e) => {
    const name = $("[data-g-name]", root).value.trim();
    const errBox = $("[data-g-error]", root);
    if (!name) { errBox.innerHTML = `<div class="form-error">${esc(t("Group ka naam likho."))}</div>`; return; }
    if (!selected.size) { errBox.innerHTML = `<div class="form-error">${esc(t("Kam se kam ek dost choose karo."))}</div>`; return; }
    // Photo pehle check karo — galat photo par group banakar
    // aadha kaam chhodna aur retry par duplicate group banana
    // dono galat hai.
    const photo = $("[data-g-photo]", root).files[0];
    if (photo) {
      try { validateFile(photo, "photo"); }
      catch (err) { errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`; return; }
    }
    e.target.disabled = true;
    e.target.textContent = t("Group ban raha hai…");
    try {
      const members = [state.user.uid, ...selected];
      // Group + rate-limit nishan ek hi batch me (v2.3.0 rules:
      // 20 second me ek group; rlGroupAt usi batch me chahiye).
      const convRef = doc(collection(db, "conversations"));
      const batch = writeBatch(db);
      batch.set(convRef, {
        type: "group", members, admins: [state.user.uid],
        name, description: $("[data-g-desc]", root).value.trim(), photoURL: "",
        mutedBy: [], createdBy: state.user.uid, createdAt: serverTimestamp(),
        lastMessage: "Group ban gaya", lastMessageKey: "Group ban gaya",
        lastMessageParams: {}, lastMessageAt: serverTimestamp(),
        unread: {}, pinnedMessage: null,
        disappearAfterSec: disappearingDefaultSec(),
        retentionDays: retentionDefaultDays(), inviteCode: "",
      });
      batch.set(privateStateRef(state.user.uid),
        { rlGroupAt: serverTimestamp() }, { merge: true });
      await batch.commit();
      await postSystemMessage(convRef.id, "{name} ne group banaya",
        { name: state.profile?.name || "Dost" });
      if (photo) {
        const up = await uploadMedia(photo, { kind: "photo", folder: "yari/groups" });
        await updateDoc(convRef, { photoURL: up.url, photoPublicId: up.publicId });
      }
      for (const uid of selected) {
        try {
          await notify(uid, "group", "Naye group me add hue",
            `${state.profile.name} ne aapko "${name}" group me add kiya.`, convRef.id);
        } catch (_) { /* group ban gaya hai, notify fail par duplicate mat banao */ }
      }
      close();
      toast(t("Group ban gaya!"));
      openChatRoom(convRef.id);
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = t("Group banao");
    }
  };
}

// ---------- Chat room ----------

let room = null; // { convId, messages, unsubs, replyTo, editingId, actionId, search }
// Tez chat switch race: har open/close par token badhta hai; purana
// async open (getDoc ke baad) token purana dekh kar ruk jata hai —
// galat chat khulna / nayi chat ka room purane se badalna band.
let openSeq = 0;

export function isChatOpen() { return !!room; }

// opts.restore: refresh ke baad wahi chat dobara kholna. Chat na
// mile / member na ho to chup-chaap false (koi toast nahi, DM dobara
// create bhi nahi) — caller chat list par fallback karega.
export async function openChatRoom(convId, opts = {}) {
  const seq = ++openSeq;
  // Dusri chat se switch ho raha ho to history entry wahi rahegi
  // (pushHistory chat entry replace kar dega), isliye sync-pop nahi.
  closeChatRoom({ keepHistory: true, fromOpen: true });
  state.activeChatId = convId;
  let conv = state.conversations.find((c) => c.id === convId);
  if (!conv) {
    try {
      const snap = await getDoc(doc(db, "conversations", convId));
      if (snap.exists()) conv = { id: snap.id, ...snap.data() };
    } catch (_) { /* neeche DM-repair / asal error handle hoga */ }
  }
  if (!conv && !opts.restore && convId.startsWith("dm_")) {
    // DM ka doc abhi bana hi nahi hai (jaise request accept ke turant
    // baad, ya purani chat jo kabhi bani hi nahi). Dost ke saath hai
    // to doc bana kar kholo — "permission denied" mat dikhao.
    const otherUid = convId.slice(3).split("_")
      .find((u) => u && u !== state.user.uid);
    if (otherUid && (state.friends.has(otherUid) || state.users.has(otherUid))) {
      try {
        await ensureDM(otherUid);
        const snap = await getDoc(doc(db, "conversations", convId));
        if (snap.exists()) conv = { id: snap.id, ...snap.data() };
      } catch (_) { /* neeche error dikhega */ }
    }
  }
  if (seq !== openSeq) return false; // beech me dusri chat khul gayi
  if (!conv) {
    state.activeChatId = null;
    if (!opts.restore) toast(t("Ye chat nahi mili."), true);
    return false;
  }
  // Admin bhi normal UI me sirf apni chats kholta hai (pehchan
  // chhupi rahe) — dusron ki chats Admin Panel se dekhi jati hain.
  if (!(conv.members || []).includes(state.user.uid)) {
    // Sach me member nahi hain (group se hataye gaye) — messages
    // listener lagane se sirf permission error aayega.
    state.activeChatId = null;
    if (!opts.restore) {
      toast(t("Ye chat khul nahi payi — shayad aap ab iske member nahi ho."), true);
    }
    return false;
  }
  // Back hamesha chat list par jaye, app band na ho (v2.1.0):
  // chat entry ke neeche Chats/Groups list wali entry pakki karo.
  // Home/profile se seedha chat khuli ho to pehle list entry push
  // hoti hai, phir chat entry — back = list, dobara back = Home.
  if (isModalOpen()) closeModalLayer(); // modal ke upar chat nahi
  const topBefore = historyTop();
  const listView = conv.type === "group" ? "groups" : "chats";
  if (!topBefore || topBefore.kind !== "chat") {
    if (!(topBefore?.kind === "view"
        && (topBefore.view === "chats" || topBefore.view === "groups"))) {
      pushHistory({ kind: "view", view: listView });
      state.view = listView;
    }
  }
  room = {
    convId, conv, messages: [], olderMessages: [], olderDone: false,
    loadingOlder: false, messagesLoaded: false, messagesError: false,
    unsubs: [], replyTo: null, messageDocs: new Map(),
    messagesPartial: false, messagesErrorKind: "", mainCount: 0,
    restartMessages: null, retentionSeen: retentionDaysOf(conv),
    disappearSeen: conv.disappearAfterSec || 0,
    serverSearch: null, searchTimer: null, searchToken: 0,
    editingId: null, actionId: null, search: "", typingUsers: [],
    typingTimer: null, lastTypingSent: 0,
    selected: new Set(), unreadBelow: 0, emojiOpen: false,
  };
  // Chat room ek history layer hai: phone back dabane par chat
  // band hokar chat list aayegi, app band nahi hogi.
  pushHistory({
    kind: "chat", convId,
    onPop: () => { closeChatRoom({ keepHistory: true }); state.refresh(); },
  });
  // Refresh restore: ye chat route me yaad rakho.
  saveRoute({ chatId: convId });
  try {
    drawRoomShell();
    subscribeRoom();
  } catch (err) {
    try { closeChatRoom({ keepHistory: true }); } catch (_) {}
    state.activeChatId = null;
    if (!opts.restore) toast(friendlyError(err), true);
    return false;
  }
  // Read mark yahan NAHI: messages load hue bina / load fail par
  // unread saaf ho jata tha. Load safal + screen par dikhne par
  // markMessagesRead khud mark karega.
  return true;
}

let roomCloseTimer = null;
export function closeChatRoom(opts = {}) {
  if (!opts.fromOpen) openSeq += 1;
  // Recording chal rahi ho to chat band/switch par cancel — mic
  // stream band, voice galat chat me kabhi nahi jayegi.
  cancelVoiceRecording();
  if (!room) return;
  if (getCurrentRoute().chatId === room.convId) saveRoute({ chatId: null });
  if (!opts.keepHistory) syncPopHistory("chat");
  room.unsubs.forEach((u) => u());
  clearTimeout(room.typingTimer);
  clearTimeout(room.searchTimer);
  clearTimeout(room.tapMenuTimer);
  clearTyping();
  room = null;
  state.activeChatId = null;
  const el = $("#chat-room");
  // Band hone ki halki slide animation; dusri chat turant khule to
  // timer cancel ho jata hai (drawRoomShell me).
  el.classList.add("room-closing");
  clearTimeout(roomCloseTimer);
  roomCloseTimer = setTimeout(() => {
    el.classList.add("hidden");
    el.classList.remove("room-closing");
    el.innerHTML = "";
  }, 190);
}

function currentConv() {
  return state.conversations.find((c) => c.id === room?.convId) || room?.conv;
}

// Chat load skeleton (v2.9.0): bada dashed "Load ho raha hai…"
// box clutter lagta tha aur load tez ho to flash bhi karta tha.
// Ab message-jaisi halki skeleton bubbles neeche se dikhti hain,
// 300ms ke baad fade-in — cache se turant load ho to dikhti hi
// nahi. Screen reader ke liye sr-only status text rehta hai.
function chatSkeletonHTML() {
  const rows = [
    ["them", 58, 44], ["me", 42, 44], ["them", 72, 62],
    ["me", 52, 44], ["them", 64, 44],
  ];
  return `<div class="chat-skeleton" data-key="empty" role="status"
      aria-label="${esc(t("Messages load ho rahe hain…"))}">
    ${rows.map(([side, w, h]) =>
      `<span class="skel-row ${side}"><span class="skel-bubble"
        style="width:${w}%;height:${h}px"></span></span>`).join("")}
  </div>`;
}

function drawRoomShell() {
  const conv = currentConv();
  const el = $("#chat-room");
  clearTimeout(roomCloseTimer);
  el.classList.remove("hidden", "room-closing");
  // Khulne ki animation har baar fresh chalao.
  el.classList.remove("room-opening");
  void el.offsetWidth;
  el.classList.add("room-opening");
  let draft = "";
  try { draft = localStorage.getItem(draftKey(conv.id)) || ""; } catch (_) {}
  el.innerHTML = `
    <div class="chat-head">
      <button class="icon-btn back-btn" data-back aria-label="${esc(t("Wapas"))}">${icon("back")}</button>
      <button class="row grow" data-info style="text-align:left;min-width:0">
        ${convAvatar(conv, "sm")}
        <span class="grow">
          <span class="list-name ellipsis" style="display:block">${convTitleHTML(conv)}</span>
          <span class="list-sub ellipsis" data-subtitle style="display:block">${esc(convSubtitle(conv))}</span>
        </span>
      </button>
      <button class="icon-btn" data-search-toggle aria-label="${esc(t("Chat me search"))}">${icon("search")}</button>
      <button class="icon-btn" data-info-btn aria-label="${esc(t("Jaankari"))}">${icon("dots")}</button>
    </div>
    <div data-pinned></div>
    <div data-blocked-banner></div>
    <div data-retention-warning></div>
    <div class="chat-search hidden" data-search-bar>
      <input class="input" type="search" inputmode="search" enterkeyhint="search" data-search-input placeholder="${esc(t("Is chat me message dhundho…"))}" aria-label="${esc(t("Is chat me message dhundho…"))}" />
      <span class="muted small" data-search-count></span>
    </div>
    <div class="messages" data-messages aria-busy="true">${chatSkeletonHTML()}</div>
    <button class="scroll-down-btn hidden" data-scroll-down aria-label="${esc(t("Neeche jao"))}">${icon("back")}<span class="scroll-unread hidden" data-scroll-unread></span></button>
    <div class="typing-line" data-typing></div>
    <div data-select-bar></div>
    <div class="emoji-panel hidden" data-emoji-panel></div>
    <div data-context-bar></div>
    <div data-upload></div>
    <div class="composer-bar" data-composer>
      <div class="composer-pill">
        <button class="icon-btn composer-icon composer-camera" data-camera aria-label="${esc(t("Camera se photo lo"))}" title="${esc(t("Camera se photo lo"))}">${icon("camera")}</button>
        <textarea data-input rows="1" class="auto-grow" autocomplete="off" autocapitalize="sentences" enterkeyhint="${getSettings().chat.enterToSend ? "send" : "enter"}" placeholder="${esc(t("Message…"))}" aria-label="${esc(t("Message likho…"))}">${esc(draft)}</textarea>
        <span class="composer-tools" data-composer-tools>
          <button class="icon-btn composer-icon" data-attach aria-label="${esc(t("Photo ya file bhejo"))}" title="${esc(t("Photo ya file bhejo"))}">${chatIcon("attach")}</button>
          <button class="icon-btn composer-icon" data-photo aria-label="${esc(t("Gallery se photo choose karo"))}" title="${esc(t("Gallery se photo choose karo"))}">${icon("image")}</button>
          <button class="icon-btn composer-icon" data-emoji aria-label="${esc(t("Emoji"))}" title="${esc(t("Emoji"))}" aria-expanded="false">${chatIcon("emoji")}</button>
        </span>
      </div>
      <button class="send-btn hidden" data-send aria-label="${esc(t("Bhejo"))}">${icon("send")}</button>
      <button class="send-btn mic-btn" data-mic aria-label="${esc(t("Voice message record karo"))}">${icon("mic")}</button>
    </div>`;

  // Screen wala back button bhi asal history back chalata hai,
  // taaki phone back aur ye button ek jaise behave karein.
  $("[data-back]", el).onclick = () => goBack();
  $("[data-info]", el).onclick = openChatInfo;
  $("[data-info-btn]", el).onclick = openChatInfo;
  $("[data-search-toggle]", el).onclick = () => {
    const bar = $("[data-search-bar]", el);
    bar.classList.toggle("hidden");
    if (!bar.classList.contains("hidden")) $("[data-search-input]", el).focus();
    else {
      room.search = ""; room.serverSearch = null;
      room.searchToken += 1; clearTimeout(room.searchTimer);
      renderMessages();
    }
  };
  $("[data-search-input]", el).oninput = (e) => {
    room.search = e.target.value;
    renderMessages(); // load hue par turant result
    clearTimeout(room.searchTimer);
    const q = room.search.trim().toLowerCase();
    if (q.length >= 2) {
      // Thoda ruk kar server search: har akshar par poora scan nahi.
      const convId = room.convId;
      room.searchTimer = setTimeout(() => {
        if (room?.convId === convId) searchServerMessages(q).catch(() => {});
      }, 450);
    } else {
      room.serverSearch = null;
      room.searchToken += 1;
    }
  };
  $("[data-scroll-down]", el).onclick = () => {
    const holder = $("[data-messages]", el);
    room.unreadBelow = 0;
    holder.scrollTo({ top: holder.scrollHeight, behavior: "smooth" });
    updateScrollDownBtn();
  };
  $("[data-messages]", el).addEventListener("scroll", () => {
    const holder = $("[data-messages]", el);
    const near = holder.scrollHeight - holder.scrollTop - holder.clientHeight < 220;
    if (near) room.unreadBelow = 0;
    updateScrollDownBtn();
    if (holder.scrollTop < 90 && room?.messagesLoaded
        && !room.olderDone && !room.loadingOlder && !room.search) {
      loadOlderMessages().catch(() => {});
    }
  }, { passive: true });
  $("[data-attach]", el).onclick = openAttachMenu;
  // Camera = asal capture (phone camera khulega), photo = gallery.
  // Pehle dono ek hi picker kholte the — duplicate tha.
  $("[data-camera]", el).onclick = () =>
    pickChatFiles("image/*", false, "environment");
  $("[data-photo]", el).onclick = () => pickChatFiles("image/*", true);
  bindMessageGestures($("[data-messages]", el));
  $("[data-emoji]", el).onclick = () => toggleEmojiPanel();

  const input = $("[data-input]", el);
  bindMentionInput(input, { allowedUids: () => currentConv()?.members || [] });
  const autoGrow = () => fitAutoGrow(input, 168);
  const syncSendMic = () => {
    const hasText = !!input.value.trim() || !!room.editingId;
    $("[data-send]", el)?.classList.toggle("hidden", !hasText);
    $("[data-mic]", el)?.classList.toggle("hidden", hasText);
    $("[data-composer-tools]", el)?.classList.toggle("tools-hidden", hasText);
  };
  room.syncSendMic = syncSendMic;
  input.addEventListener("input", () => {
    autoGrow();
    syncSendMic();
    // 4000+ par composer laal kinara (CSS: .composer-too-long) —
    // bhejne par saaf galti bhi aayegi, text mitega nahi.
    el.querySelector("[data-composer]")
      ?.classList.toggle("composer-too-long",
        input.value.trim().length > MSG_TEXT_MAX);
    if (!room.editingId) { try { localStorage.setItem(draftKey(conv.id), input.value); } catch (_) {} }
    if (input.value.trim()) sendTyping();
    else if (room.lastTypingSent) { room.lastTypingSent = 0; clearTyping(); }
  });
  input.addEventListener("blur", () => {
    if (room?.lastTypingSent) { room.lastTypingSent = 0; clearTyping(); }
  });
  input.addEventListener("focus", () => {
    const holder = $("[data-messages]", el);
    const near = holder.scrollHeight - holder.scrollTop - holder.clientHeight < 350;
    if (near) setTimeout(() => { holder.scrollTop = holder.scrollHeight; }, 300);
  });
  input.addEventListener("keydown", (e) => {
    // Settings me Enter-to-send on ho to har screen par Enter bheje;
    // off ho to sirf badi screen par (phone par Enter = nayi line).
    if (e.key === "Enter" && !e.shiftKey
        && (getSettings().chat.enterToSend || window.innerWidth > 760)) {
      e.preventDefault();
      handleSend();
    }
  });
  $("[data-send]", el).onclick = handleSend;
  $("[data-mic]", el).onclick = startVoiceRecording;
  autoGrow();
  syncSendMic();
  updateComposerState();
  renderPinned();
}

function updateComposerState() {
  if (!room) return;
  const conv = currentConv();
  const el = $("#chat-room");
  const composer = $("[data-composer]", el);
  if (!composer) return;
  let blockedNote = "";
  if (isBlockedDM(conv)) {
    blockedNote = t("Aapne is user ko block kiya hua hai. Message bhejne ke liye pehle unblock karo (upar naam par tap karo).");
    // Dusre ki blocked list uske private state me hai — yahan se
    // pata nahi chal sakta (aur chalna bhi nahi chahiye). Block
    // karne wale ko uske naye message/chat list me kuch nahi
    // dikhega, bas itna hi.
  }
  // DM khuli ho (profile se / purane link se) to upar saaf banner
  // bhi — sirf composer badalna kaafi nahi tha, purane messages ke
  // beech blocked state nazar nahi aata tha.
  const banner = $("[data-blocked-banner]", el);
  if (banner) {
    banner.innerHTML = blockedNote
      ? `<div class="retention-warning" role="alert">${icon("block")}<span class="grow"><b>${esc(t("Aapne is user ko block kiya hua hai."))}</b> ${esc(t("Message bhejne ke liye pehle unblock karo."))}</span></div>`
      : "";
  }
  if (!conv.members.includes(state.user.uid)) {
    blockedNote = t("Aap ab is group ke member nahi ho.");
  }
  if (blockedNote) {
    composer.dataset.blocked = "1";
    composer.innerHTML = `<div class="muted" style="flex:1;text-align:center;padding:8px;font-size:13.5px;line-height:1.5">${esc(blockedNote)}</div>`;
  } else if (composer.dataset.blocked) {
    // Unblock ho gaya — poora composer wapas banao.
    drawRoomShell();
    renderMessages();
  }
}


// Messages query (v2.6): asal query sirf createdAt cutoff +
// orderBy(createdAt) hai — koi composite index nahi chahiye, aur
// purane docs jinke paas expiresAt field hi nahi hai wo bhi aate
// hain (where(expiresAt==null) unhe chhod deta tha). Expired
// (disappearing/retention) message client par filter + sweep hota
// hai (renderMessages). Ek seema sach hai: rules expired message
// dusre member ko padhne nahi dete, isliye chat me dusre ka expired
// disappearing message pada ho to asal query permission-denied
// degi — tab pehle apne expired saaf karke dobara try, phir bhi na
// ho to purani A/B branch query (composite index wali) fallback
// chalti hai aur banner me sach bataya jata hai ki kuch purane
// messages chhoot sakte hain. keepForever (starred/pinned) cutoff
// se purana bhi alag equality query se aata hai (single-field
// index, composite nahi).
function messageQueries(convId, conv, { cursor = null, pageLimit = 150 } = {}) {
  const col = collection(db, "conversations", convId, "messages");
  const cutoff = messageRetentionCutoff(conv);
  const page = (parts) => {
    const q = [...parts, orderBy("createdAt", "asc")];
    if (cursor) q.push(endBefore(cursor));
    q.push(limitToLast(pageLimit));
    return query(...q);
  };
  return {
    main: page([col, where("createdAt", ">", cutoff)]),
    a: page([col, where("createdAt", ">", cutoff),
      where("expiresAt", "==", null)]),
    b: page([col, where("createdAt", ">", cutoff),
      where("expiresAt", ">", Timestamp.fromMillis(Date.now() + 60 * 1000))]),
    keep: query(col, where("keepForever", "==", true), limit(300)),
  };
}

// Apne expired disappearing message saaf karo — ye asal query ko
// rok sakte hain aur docs jama bhi hote hain. Pehle sirf
// expiresAt wali single-field query (index nahi chahiye); dusre ke
// expired doc usme aaye to rules query gira denge, tab senderId
// wali query try karo (use composite index chah sakta hai — fail
// ho to chup-chaap chhod do, fallback branch chat khol degi).
async function sweepExpiredMessages(convId) {
  const col = collection(db, "conversations", convId, "messages");
  const nowTs = Timestamp.fromMillis(Date.now());
  const del = async (snap) => {
    await Promise.allSettled(snap.docs
      .filter((d) => !d.data().keepForever)
      .map((d) => deleteDoc(d.ref)));
  };
  try {
    await del(await getDocs(query(col, where("expiresAt", "<", nowTs), limit(50))));
    return;
  } catch (_) { /* neeche sender wali try */ }
  try {
    await del(await getDocs(query(col,
      where("senderId", "==", state.user.uid),
      where("expiresAt", "<", nowTs), limit(50))));
  } catch (_) { /* index/rules na ho to fallback branch hai hi */ }
}

function subscribeRoom() {
  const convId = room.convId;
  const branches = { main: [], keep: [], a: [], b: [] };
  const branchLoaded = { main: false, keep: false, a: false, b: false };
  let mode = "primary"; // primary | fallback (A/B branch)
  let msgUnsubs = [];
  let msgRetry = null;
  let msgRetries = 0;
  let cleanupTried = false;
  let stopped = false;

  const mergeBranches = () => {
    if (!room || room.convId !== convId) return;
    const primary = mode === "primary"
      ? branches.main
      : [...new Map([...branches.a, ...branches.b]
          .map((m) => [m.id, m])).values()];
    room.mainCount = primary.length;
    const byId = new Map();
    for (const m of [...primary, ...branches.keep]) byId.set(m.id, m);
    const live = [...byId.values()].sort(byMessageTime);
    const liveIds = new Set(live.map((m) => m.id));
    room.messages = [
      ...room.olderMessages.filter((m) => !liveIds.has(m.id)), ...live,
    ].sort(byMessageTime);
    // Asal message aa gaya — usi id wala optimistic bubble hatao
    // (render me dedupe hai hi, ye sirf preview URL saaf karta hai).
    for (const m of [...(localPendingMsgs.get(convId) || [])]) {
      if (liveIds.has(m.id)) dropLocalPending(convId, m.id);
    }
    if (branchLoaded.main || (mode === "fallback" && branchLoaded.a)) {
      room.messagesLoaded = true;
    }
    room.messagesPartial = mode === "fallback";
    renderMessages();
    markMessagesRead().catch(() => {});
  };

  const scheduleRetry = (err) => {
    if (stopped || !room || room.convId !== convId) return;
    room.messagesError = true;
    const offlineErr = err?.code === "unavailable"
      || err?.code === "deadline-exceeded"
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    room.messagesErrorKind = offlineErr ? "offline"
      : err?.code === "permission-denied" ? "permission" : "generic";
    renderMessages();
    if (msgRetries === 0 && !offlineErr) toast(friendlyError(err), true);
    msgRetries += 1;
    // Har 2 second wala loop band: 2,4,8,16,30,30s ke baad ruk
    // jao — banner me "Dobara try karo" button rahega, aur online
    // hote hi khud bhi try hoga. Retry count sirf asal (main/A)
    // branch safal hone par reset hota hai, keep/B se nahi.
    if (msgRetries > 6) return;
    clearTimeout(msgRetry);
    const delay = Math.min(30000, 2000 * 2 ** (msgRetries - 1));
    msgRetry = setTimeout(startListeners, delay);
  };

  function startListeners() {
    if (stopped || !room || room.convId !== convId) return;
    clearTimeout(msgRetry);
    msgUnsubs.forEach((u) => { try { u(); } catch (_) {} });
    msgUnsubs = [];
    const queries = messageQueries(convId, currentConv());
    const keys = mode === "primary" ? ["main", "keep"] : ["a", "b", "keep"];
    for (const key of keys) {
      msgUnsubs.push(onSnapshot(queries[key], (snap) => {
        if (stopped || !room || room.convId !== convId) return;
        const firstLoad = !room.messagesLoaded;
        if (key === "main" || key === "a") {
          msgRetries = 0;
          room.messagesError = false;
          room.messagesErrorKind = "";
        }
        snap.docs.forEach((d) => room.messageDocs.set(d.id, d));
        const prevIds = new Set(branches[key].map((m) => m.id));
        branches[key] = snap.docs.map((d) => normalizeMessage({
          id: d.id, ...d.data(),
          _pending: !!d.metadata?.hasPendingWrites,
        }));
        branchLoaded[key] = true;
        mergeBranches();
        if (!firstLoad && key !== "keep") {
          for (const change of snap.docChanges()) {
            if (change.type !== "added" || prevIds.has(change.doc.id)) continue;
            maybeAutoDownload(normalizeMessage(
              { id: change.doc.id, ...change.doc.data() }));
          }
        }
      }, (err) => {
        if (stopped || !room || room.convId !== convId) return;
        if (key === "keep") { branchLoaded.keep = true; return; }
        if (mode === "primary" && key === "main"
            && err?.code === "permission-denied") {
          // Dusre ka expired disappearing message query rok raha
          // ho sakta hai: pehle apne expired saaf karke ek baar
          // dobara, phir bhi na ho to A/B fallback (banner sach
          // batayega ki kuch purane message chhoot sakte hain).
          if (!cleanupTried) {
            cleanupTried = true;
            sweepExpiredMessages(convId).then(() => startListeners());
            return;
          }
          mode = "fallback";
          room.messagesPartial = true;
          room.messagesError = false;
          startListeners();
          renderMessages();
          return;
        }
        if (key === "b") {
          // B branch composite index ke bina fail ho sakti hai —
          // A se chat chalegi, disappearing wale chhoot sakte hain.
          branchLoaded.b = true;
          room.messagesPartial = true;
          renderMessages();
          return;
        }
        scheduleRetry(err);
      }));
    }
  }
  room.restartMessages = () => {
    if (!room || room.convId !== convId) return;
    msgRetries = 0;
    cleanupTried = false;
    mode = "primary";
    room.messagesError = false;
    room.messagesPartial = false;
    startListeners();
  };
  startListeners();
  sweepExpiredMessages(convId).catch(() => {});

  const onVisible = () => {
    if (document.visibilityState === "visible"
        && room?.convId === convId) {
      markMessagesRead().catch(() => {});
    }
  };
  document.addEventListener("visibilitychange", onVisible);
  const onOnline = () => {
    if (room?.convId === convId && room.messagesError) {
      room.restartMessages?.();
    }
  };
  window.addEventListener("online", onOnline);

  // Typing: snapshot ke samay hi filter karne se purana typing
  // atka rehta tha (naya snapshot aaye hi na to). Raw list rakho
  // aur har 2 second me umar dobara check karke saaf karo.
  let typingRaw = [];
  const drawTyping = () => {
    if (!room || room.convId !== convId) return;
    const now = Date.now();
    room.typingUsers = typingRaw
      .filter((u) => u.uid !== state.user.uid && now - toMillis(u.at) < 6000);
    const sub = $("[data-subtitle]", $("#chat-room"));
    if (sub) {
      sub.textContent = room.typingUsers.length
        ? t("{names} likh raha hai…", {
            names: room.typingUsers.map((u) => userName(u.uid).split(" ")[0]).join(", "),
          })
        : convSubtitle(currentConv());
      sub.classList.toggle("typing-sub", !!room.typingUsers.length);
    }
    const line = $("[data-typing]", $("#chat-room"));
    if (line) {
      line.innerHTML = room.typingUsers.length
        ? `<span class="typing-bubble" role="status"><span class="typing-dots"><i></i><i></i><i></i></span>${esc(t("{names} likh raha hai…", {
            names: room.typingUsers.map((u) => userName(u.uid).split(" ")[0]).join(", "),
          }))}</span>`
        : "";
    }
  };
  const typingSweep = setInterval(drawTyping, 2000);
  const typingUnsub = onSnapshot(
    collection(db, "conversations", convId, "typing"), (snap) => {
      if (!room || room.convId !== convId) return;
      typingRaw = snap.docs.map((d) => d.data());
      drawTyping();
    }, () => {});

  room.unsubs.push(() => {
    stopped = true;
    clearTimeout(msgRetry);
    clearInterval(typingSweep);
    msgUnsubs.forEach((u) => { try { u(); } catch (_) {} });
    try { typingUnsub(); } catch (_) {}
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
  });
}

// Aayi hui photo/video device me khud save karo (setting ON ho
// tabhi). Sach ye hai: browser kabhi-kabhi bina tap ke download
// rok deta hai, aur file gallery ki jagah Download folder me ja
// sakti hai — ye baat Settings me saaf likhi hai.
const autoDownloaded = new Set();
function maybeAutoDownload(m) {
  const s = getSettings().chat;
  if (!s.autoDownload || !m.mediaUrl || m.viewOnce) return;
  if (m.type !== "photo") return;
  if (m.senderId === state.user.uid || autoDownloaded.has(m.id)) return;
  if (s.autoDownloadWifiOnly) {
    const conn = navigator.connection;
    // type sirf kuch browsers (Android Chrome) dete hain. Pata
    // chale ki Wi-Fi nahi hai to ruk jao; pata na chale to
    // download karo (warna feature kabhi chalega hi nahi).
    if (conn?.type && conn.type !== "wifi" && conn.type !== "ethernet") return;
    if (conn?.saveData) return;
  }
  autoDownloaded.add(m.id);
  const a = document.createElement("a");
  a.href = originalDownloadUrl(m.mediaUrl, m.fileName);
  a.download = m.fileName || "";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Header/pinned taaza rakho jab conversation document badle.
export function refreshRoomHeader() {
  if (!room) return;
  // Conversation list se gayab (group delete / member hataya gaya)
  // to purana room.conv fallback stale chat dikhata rahega — band karo.
  const listed = state.conversations.find((c) => c.id === room.convId);
  if (state.loaded.conversations && !listed) {
    closeChatRoom();
    toast(t("Ye chat ab available nahi hai — shayad delete ho gayi ya aap member nahi rahe."), true);
    state.refresh();
    return;
  }
  const conv = currentConv();
  if (!conv) { closeChatRoom(); return; }
  if (!(conv.members || []).includes(state.user.uid)) {
    closeChatRoom();
    toast(t("Aap ab is group ke member nahi ho."), true);
    state.refresh();
    return;
  }
  // Retention/disappearing setting badli ho to query ka cutoff
  // purana pad jayega — listener taaze cutoff se dobara lagao.
  if (room.retentionSeen !== retentionDaysOf(conv)
      || room.disappearSeen !== (conv.disappearAfterSec || 0)) {
    room.retentionSeen = retentionDaysOf(conv);
    room.disappearSeen = conv.disappearAfterSec || 0;
    room.restartMessages?.();
  }
  const el = $("#chat-room");
  const nameEl = el.querySelector(".chat-head .list-name");
  const subEl = el.querySelector("[data-subtitle]");
  if (nameEl) nameEl.innerHTML = convTitleHTML(conv);
  // Typing chal raha ho to subtitle usi ka rahe, conv update use
  // beech me na mitaye.
  if (subEl && !room.typingUsers?.length) {
    subEl.textContent = convSubtitle(conv);
  }
  renderPinned();
  updateComposerState();
}

function renderPinned() {
  if (!room) return;
  const conv = currentConv();
  const holder = $("[data-pinned]", $("#chat-room"));
  if (!holder) return;
  if (!conv.pinnedMessage) { holder.innerHTML = ""; return; }
  // Asli message load ho to pinned text wahi se lo — edit/delete
  // ke baad purana text pinned bar me atka nahi rahega. Mere liye
  // delete kiya pinned mujhe nahi dikhega (dusro ka pin nahi hataya).
  const livePinned = room.messages.find((m) => m.id === conv.pinnedMessage.id);
  if (livePinned && (livePinned.deletedFor || []).includes(state.user.uid)) {
    holder.innerHTML = "";
    return;
  }
  const pinnedText = livePinned?.deletedEveryone
    ? t("Ye message delete kar diya gaya")
    : livePinned
      ? (livePinned.text || t("Media"))
      : (conv.pinnedMessage.textKey
          ? t(conv.pinnedMessage.textKey)
          : (conv.pinnedMessage.text || t("Media")));
  holder.innerHTML = `
    <div class="pinned-bar">
      <span style="color:var(--cyan);display:flex">${icon("pinChat")}</span>
      <button class="grow ellipsis" data-pinned-jump style="text-align:left">
        <b>${esc(t("Pinned:"))}</b> ${esc(pinnedText)}
      </button>
      <button class="muted small" data-pinned-remove aria-label="${esc(t("Pinned message hatao"))}">${esc(t("Hatao"))}</button>
    </div>`;
  $("[data-pinned-jump]", holder).onclick = () => {
    const target = document.getElementById(`msg-${conv.pinnedMessage.id}`);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
    else toast(t("Pinned message abhi load nahi hua — upar Purane messages dekho dabao."), true);
  };
  $("[data-pinned-remove]", holder).onclick = async () => {
    const pinnedId = conv.pinnedMessage.id;
    try {
      await updateDoc(doc(db, "conversations", conv.id), { pinnedMessage: null });
      // keepForever hatane ki koshish: maujooda rules sirf
      // false->true dete hain, isliye ye fail ho sakta hai — tab
      // message starred/pinned na hote hue bhi retention se bacha
      // rahega (rules badle bina client se ye theek nahi hota).
      if (!isStarred(pinnedId)) {
        updateDoc(doc(db, "conversations", conv.id, "messages", pinnedId),
          { keepForever: false }).catch(() => {});
      }
    } catch (err) { toast(friendlyError(err), true); }
  };
}

async function markRead(conv) {
  if (chatPref(conv.id).markedUnread) {
    setChatPref(conv.id, { markedUnread: false }).catch(() => {});
  }
  if ((conv.unread?.[state.user.uid] || 0) > 0) {
    try {
      await updateDoc(doc(db, "conversations", conv.id), { [`unread.${state.user.uid}`]: 0 });
    } catch (_) {}
  }
}

async function markMessagesRead() {
  if (!room) return;
  // Bina load hue / load fail / screen par na dikhne par read mark
  // nahi hoga — unread waisa hi rahega jaisa sach hai.
  if (!room.messagesLoaded || room.messagesError) return;
  if (typeof document !== "undefined"
      && document.visibilityState !== "visible") return;
  const conv0 = currentConv();
  if (conv0) markRead(conv0).catch(() => {}); // apni unread ginti saaf karna receipt nahi hai
  // Settings me read receipts band hon to dusre ko "padha gaya" (✓✓)
  // nahi dikhega — readBy me apna naam mat jodo.
  if (getSettings().chat.readReceipts === false) return;
  const me = state.user.uid;
  const convId = room.convId;
  const unreadMsgs = room.messages.filter(
    (m) => m.senderId !== me && !(m.readBy || []).includes(me));
  if (!unreadMsgs.length || room.markingRead) return;
  // 100 se zyada unread hon to bhi saare mark hon: Firestore batch
  // ki limit 500 hai, isliye 400-400 ke tukdo me loop. Pehle sirf
  // aakhri 100 hote the, baaki hamesha bina-read reh jate the.
  room.markingRead = true;
  try {
    // 100-100 ke tukde, har tukda alag try: ek message beech me
    // delete ho jaye to poora batch (aur baaki read tick) na gire.
    for (let i = 0; i < unreadMsgs.length; i += 100) {
      const chunk = unreadMsgs.slice(i, i + 100);
      try {
        const batch = writeBatch(db);
        chunk.forEach((m) => {
          batch.update(doc(db, "conversations", convId, "messages", m.id),
            { readBy: arrayUnion(me), [`readAt.${me}`]: serverTimestamp() });
        });
        await batch.commit();
        chunk.forEach((m) => {
          m.readBy = [...(m.readBy || []), me];
        });
      } catch (_) { /* ye tukda agle snapshot par phir try hoga */ }
    }
  } finally { if (room?.convId === convId) room.markingRead = false; }
}

function sendTyping() {
  if (!room) return;
  const convId = room.convId;
  const now = Date.now();
  if (now - room.lastTypingSent > 4000) {
    room.lastTypingSent = now;
    setDoc(doc(db, "conversations", convId, "typing", state.user.uid), {
      uid: state.user.uid, at: serverTimestamp(),
    }).catch(() => {});
  }
  clearTimeout(room.typingTimer);
  // Typing band hone par document delete nahi karte (free writes/deletes
  // bachane ke liye) — dusri taraf 6 second purana typing khud chhup
  // jata hai. Delete sirf message bhejne / chat band karne par hota hai.
  room.typingTimer = setTimeout(() => {
    if (room?.convId === convId) room.lastTypingSent = 0;
  }, 6000);
}
function clearTyping(convId = room?.convId) {
  if (!convId || !state.user?.uid) return;
  deleteDoc(doc(db, "conversations", convId, "typing", state.user.uid)).catch(() => {});
}

function fmtDuration(sec) {
  const n = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

function pollHTML(m) {
  const poll = m.poll || {};
  const options = poll.options || [];
  const votes = poll.votes || {};
  const total = Object.keys(votes).length;
  const myVote = votes[state.user.uid];
  const counts = options.map((_, i) =>
    Object.values(votes).filter((v) => v === i).length);
  return `<div class="poll-box">
    <div class="poll-q">${icon("poll")} ${richTextHTML(poll.question || t("Poll"), m.mentions)}</div>
    ${options.map((opt, i) => {
      const pct = total ? Math.round((counts[i] / total) * 100) : 0;
      return `<button class="poll-option ${myVote === i ? "voted" : ""}"
          data-poll-vote="${esc(m.id)}" data-option="${i}">
        <span class="poll-bar" style="width:${pct}%"></span>
        <span class="poll-label">${myVote === i ? "✓ " : ""}${esc(opt)}</span>
        <span class="poll-count">${counts[i]} · ${pct}%</span>
      </button>`;
    }).join("")}
    <div class="muted small">${esc(t(total === 1 ? "{count} vote" : "{count} votes", { count: total }))}${esc(myVote !== undefined ? t(" · aapka vote lag gaya, badalne ke liye dusra option dabao") : t(" · vote karne ke liye option dabao"))}</div>
  </div>`;
}

// Group me har bande ke naam ka apna rang (uid se pakka hash) —
// screenshot wale saaf chat look jaisa, copy nahi.
const SENDER_HUES = [152, 199, 262, 322, 24, 174, 96, 210, 280, 340];
function senderHue(uid) {
  let h = 0;
  for (const ch of String(uid || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SENDER_HUES[h % SENDER_HUES.length];
}

// Linkify surakshit tareeke se: pehle poora text esc() se guzarta
// hai, phir escaped text me link banta hai — user ka likha <, "
// kabhi HTML/attribute tod nahi sakta. Sirf http(s):// aur www.
// wale link bante hain (javascript: waghera kabhi nahi), aur har
// link rel="noopener noreferrer" ke saath naye tab me khulta hai.
export function linkifyText(text, mentions = null) {
  return richTextHTML(text, mentions);
}

// Voice note: asli waveform data server par nahi hai, isliye bars
// message id se pakke (deterministic) bante hain — dikhne me
// waveform, chalane par progress asal audio time se bharta hai.
function voiceHTML(m) {
  let seed = 0;
  for (const ch of String(m.id)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const bars = Array.from({ length: 28 }, (_, i) => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const h = 22 + (seed % 78);
    return `<span class="voice-bar" style="height:${h}%"></span>`;
  }).join("");
  return `<div class="voice-row" data-voice="${esc(m.id)}">
    <button type="button" class="voice-play" data-voice-play="${esc(m.id)}" aria-label="${esc(t("Voice message"))}">${icon("play")}</button>
    <span class="voice-wave" aria-hidden="true">${bars}<span class="voice-progress" data-voice-progress></span></span>
    <span class="voice-time" data-voice-time>${esc(fmtDuration(m.duration))}</span>
    <audio src="${esc(m.mediaUrl)}" preload="metadata" data-voice-audio="${esc(m.id)}"></audio>
  </div>`;
}

function updateScrollDownBtn() {
  const el = $("#chat-room");
  const btn = $("[data-scroll-down]", el);
  const holder = $("[data-messages]", el);
  if (!btn || !holder || !room) return;
  const far = holder.scrollHeight - holder.scrollTop - holder.clientHeight > 420;
  btn.classList.toggle("hidden", !far && !room.unreadBelow);
  const badge = $("[data-scroll-unread]", el);
  if (badge) {
    badge.textContent = room.unreadBelow > 99 ? "99+" : String(room.unreadBelow || "");
    badge.classList.toggle("hidden", !room.unreadBelow);
  }
}

const EMOJI_PANEL = ["😀","😂","🥰","😍","😘","😎","🤔","😴","😭","😡","🥳","😇","🙏","👍","👎","👏","🔥","❤️","💔","✨","🎉","👀","💯","🫡","🤝","🌹","☕","🍕","⚽","🎵","📸","💬"];
function toggleEmojiPanel(force) {
  const el = $("#chat-room");
  const panel = $("[data-emoji-panel]", el);
  if (!panel || !room) return;
  room.emojiOpen = force !== undefined ? force : !room.emojiOpen;
  panel.classList.toggle("hidden", !room.emojiOpen);
  $("[data-emoji]", el)?.setAttribute("aria-expanded", String(room.emojiOpen));
  if (!room.emojiOpen) return;
  panel.innerHTML = EMOJI_PANEL.map((e) =>
    `<button type="button" class="emoji-cell" data-emoji-insert="${e}" aria-label="${e}">${e}</button>`).join("");
  $$("[data-emoji-insert]", panel).forEach((b) => {
    b.onclick = () => {
      const input = $("[data-input]", el);
      const start = input.selectionStart ?? input.value.length;
      input.value = input.value.slice(0, start) + b.dataset.emojiInsert
        + input.value.slice(input.selectionEnd ?? start);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      const pos = start + b.dataset.emojiInsert.length;
      try { input.setSelectionRange(pos, pos); } catch (_) {}
    };
  });
}

// Message menu: upar floating reaction bar, neeche saaf action
// list (WhatsApp/Instagram jaisa) — bubble ke neeche chipki hui
// button-patti ab nahi hai.
const REACTION_EMOJIS = ["❤️", "😂", "😮", "😢", "🙏", "👍"];
let messageMenuOpenAt = 0;
function openMessageMenu(id) {
  const m = findRoomMessage(id);
  if (!m) return;
  // Long-press + right-click + tap timer ek saath menu na kholein:
  // 600ms ke andar dusra menu nahi khulega.
  const nowMs = Date.now();
  if (nowMs - messageMenuOpenAt < 600) return;
  messageMenuOpenAt = nowMs;
  const mine = m.senderId === state.user.uid;
  const myReaction = m.reactions?.[state.user.uid] || "";
  const row = (action, iconName, label, danger = false) =>
    `<button type="button" class="msg-menu-row${danger ? " danger" : ""}" data-menu-act="${action}">${icon(iconName)}<span>${esc(label)}</span></button>`;
  // Compact bottom-sheet jaisa menu: msg-action-sheet class CSS ko
  // chhota/anchored sheet banane ke liye hai (modal-sheet:has(...)).
  const { root, close } = openModal(`
    <div class="msg-action-sheet">
    ${m.deletedEveryone ? "" : `<div class="reaction-bar reaction-bar-compact" role="group" aria-label="${esc(t("Reaction"))}">
      ${REACTION_EMOJIS.map((e) =>
        `<button type="button" class="reaction-choice${myReaction === e ? " mine" : ""}" data-menu-react="${e}" aria-label="${esc(t("Reaction {emoji}", { emoji: e }))}" aria-pressed="${myReaction === e}">${e}</button>`).join("")}
    </div>`}
    <div class="msg-menu msg-menu-compact">
      ${m.deletedEveryone ? "" : row("reply", "reply", t("Reply"))}
      ${m.text && !m.viewOnce ? `<button type="button" class="msg-menu-row" data-menu-act="copy">${chatIcon("copy")}<span>${esc(t("Copy"))}</span></button>` : ""}
      ${m.viewOnce || m.deletedEveryone || m.type === "video" ? "" : row("forward", "forward", t("Forward"))}
      ${m.viewOnce || m.deletedEveryone ? "" : row("star", "star", isStarred(m.id) ? t("Unstar") : t("Star"))}
      ${m.deletedEveryone || m.viewOnce ? "" : row("pin", "pinChat", t("Pin"))}
      ${row("info", "info", t("Message info"))}
      ${row("select", "check", t("Select"))}
      ${m.mediaUrl && !m.viewOnce && !m.deletedEveryone && m.type !== "video" ? row("download", "download", t("Original download")) : ""}
      ${mine && m.type === "text" && !m.deletedEveryone ? row("edit", "edit", t("Edit")) : ""}
      ${!mine && !m.deletedEveryone ? row("report", "flag", t("Report")) : ""}
      ${row("delete-me", "trash", t("Mere liye delete"), true)}
      ${mine && !m.deletedEveryone ? row("delete-all", "trash", t("Sabke liye delete"), true) : ""}
    </div>
    </div>`);
  $$("[data-menu-react]", root).forEach((b) => {
    let fired = false;
    const fire = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (fired) return; fired = true;
      b.classList.add("mine");
      close();
      handleMessageAction("react", id, b.dataset.menuReact);
    };
    b.addEventListener("pointerup", fire);
    b.addEventListener("click", fire);
  });
  $$("[data-menu-act]", root).forEach((b) => {
    b.onclick = () => {
      const action = b.dataset.menuAct;
      close();
      if (action === "info") openMessageInfo(id);
      else if (action === "select") {
        room.selected = new Set([id]);
        drawSelectBar(); renderMessages();
      } else handleMessageAction(action, id);
    };
  });
}

function openMessageInfo(id) {
  const conv = currentConv();
  const m = findRoomMessage(id);
  if (!m) return;
  const others = (conv.members || []).filter((u) => u !== state.user.uid);
  const readBy = m.readBy || [];
  const line = (label, value) =>
    `<div class="info-line"><span class="muted">${esc(label)}</span><b>${esc(value)}</b></div>`;
  openModal(`
    <div class="modal-title">${icon("info")} ${esc(t("Message info"))}</div>
    ${line(t("Bheja gaya"), fmtExactDateTime(toMillis(m.createdAt) || Date.now()))}
    ${m.edited ? line(t("edited"), "✓") : ""}
    ${m.senderId === state.user.uid ? `
      <div class="section-title" style="margin-top:14px">${esc(t("Padha gaya"))}</div>
      ${others.length ? others.map((uid) =>
        line(userName(uid), readBy.includes(uid)
          ? (m.readAt?.[uid] ? `${t("Seen")} · ${fmtExactDateTime(toMillis(m.readAt[uid]))}` : t("Seen"))
          : t("Abhi nahi padha"))).join("")
        : `<p class="muted">${esc(t("Abhi nahi padha"))}</p>`}` : ""}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${esc(t("Band karo"))}</button>`);
}

// Apni starred copy saaf/taaza karo (edit/delete ke baad purana
// text starred list me na rahe). Dusro ki starred copy unki
// private state me hai — client se wo saaf nahi ho sakti.
async function scrubOwnStarred(messageIds, newText = null) {
  const ids = new Set(messageIds);
  const list = state.profile?.starredMessages || [];
  if (!list.some((s) => ids.has(s.messageId))) return;
  const next = newText === null
    ? list.filter((s) => !ids.has(s.messageId))
    : list.map((s) => ids.has(s.messageId)
        ? { ...s, text: String(newText).slice(0, 200) } : s);
  if (state.profile) state.profile.starredMessages = next;
  await updateDoc(privateStateRef(state.user.uid),
    { starredMessages: next }).catch(() => {});
}

// Select multiple: upar bar me count + bulk action.
function drawSelectBar() {
  const holder = $("[data-select-bar]", $("#chat-room"));
  if (!holder || !room) return;
  const n = room.selected?.size || 0;
  if (!n) { holder.innerHTML = ""; return; }
  holder.innerHTML = `<div class="select-bar">
    <button type="button" class="icon-btn" data-select-close aria-label="${esc(t("Cancel"))}">${icon("close")}</button>
    <b class="grow">${esc(t("{count} select hue", { count: n }))}</b>
    <button type="button" class="icon-btn" data-select-copy aria-label="${esc(t("Copy"))}">${chatIcon("copy")}</button>
    <button type="button" class="icon-btn" data-select-star aria-label="${esc(t("Star"))}">${icon("star")}</button>
    <button type="button" class="icon-btn" data-select-forward aria-label="${esc(t("Forward"))}">${icon("forward")}</button>
    <button type="button" class="icon-btn" data-select-delete aria-label="${esc(t("Mere liye delete"))}">${icon("trash")}</button>
  </div>`;
  const selectedMsgs = () => [...room.selected]
    .map((id) => findRoomMessage(id)).filter(Boolean)
    .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
  const done = () => { room.selected = new Set(); drawSelectBar(); renderMessages(); };
  $("[data-select-close]", holder).onclick = done;
  $("[data-select-copy]", holder).onclick = async () => {
    // View-once ka text bhi copy se save nahi hoga.
    const text = selectedMsgs().filter((m) => !m.viewOnce && !m.deletedEveryone)
      .map((m) => m.text || "").filter(Boolean).join("\n");
    if (!text) { toast(t("Copy karne ke liye text nahi hai."), true); return; }
    try {
      await navigator.clipboard.writeText(text);
      toast(t("Message copy ho gaya."));
    } catch (_) {
      toast(t("Copy nahi hua — dobara try karo."), true);
    }
    done();
  };
  $("[data-select-star]", holder).onclick = async () => {
    const convId = room.convId;
    const msgs = selectedMsgs();
    // View-once select-star se save nahi hoga (mediaUrl/text copy
    // starred list me jaata tha) — use chhod kar baaki star karo.
    const skipped = msgs.filter((m) => m.viewOnce || m.deletedEveryone).length;
    let starred = 0;
    for (const m of msgs) {
      if (m.viewOnce || m.deletedEveryone || isStarred(m.id)) continue;
      try {
        await toggleStar(convId, m);
        updateDoc(doc(db, "conversations", convId, "messages", m.id),
          { keepForever: true }).catch(() => {});
        starred += 1;
      } catch (_) {}
    }
    if (skipped) {
      toast(t("{count} ek baar wala/delete message star nahi hua — wo save nahi ho sakta.", { count: skipped }), true);
    } else if (starred) {
      toast(t("Message star ho gaya. Chats tab me Starred me milega."));
    }
    done();
  };
  $("[data-select-forward]", holder).onclick = () => {
    const all = selectedMsgs();
    const msgs = all.filter((m) => !m.viewOnce && !m.deletedEveryone);
    if (msgs.length < all.length) {
      toast(t("Ek baar wala/delete message forward nahi hoga, baaki bhej rahe hain."), true);
    }
    done();
    if (msgs.length) openForwardPicker(msgs[0], msgs.slice(1));
  };
  $("[data-select-delete]", holder).onclick = async () => {
    if (!await confirmModal(t("Mere liye delete?"),
        t("{count} select hue", { count: n }), t("Delete karo"))) return;
    const convId = room.convId;
    const msgs = selectedMsgs();
    for (let i = 0; i < msgs.length; i += 100) {
      try {
        const batch = writeBatch(db);
        msgs.slice(i, i + 100).forEach((m) => {
          batch.update(doc(db, "conversations", convId, "messages", m.id),
            { deletedFor: arrayUnion(state.user.uid) });
        });
        await batch.commit();
      } catch (_) { /* tukda fail — baaki phir bhi try honge */ }
    }
    // Apni starred copy me bhi ye na rahe.
    await scrubOwnStarred(msgs.map((m) => m.id)).catch(() => {});
    done();
  };
}

function highlightSearch(html) {
  const q = room?.search?.trim();
  if (!q || q.length < 2) return html;
  const escQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Sirf tag ke bahar wala text highlight ho — link/attribute na toote.
  return html.split(/(<[^>]+>)/g).map((part) =>
    part.startsWith("<") ? part
      : part.replace(new RegExp(`(${escQ})`, "gi"), "<mark class=\"search-hit\">$1</mark>")).join("");
}

function messageHTML(m, conv, isNew = false, group = { first: true, last: true }) {
  const me = state.user.uid;
  const mine = m.senderId === me;
  if ((m.deletedFor || []).includes(me)) return "";
  if (m.type === "system" || m.sysKey) {
    const sysText = m.sysKey ? t(m.sysKey, m.sysParams || {}) : (m.text || "");
    return `<div style="text-align:center;margin:6px 0" id="msg-${esc(m.id)}" data-key="msg-${esc(m.id)}">
      <span class="chip">${esc(sysText)}</span></div>`;
  }
  const sender = state.users.get(m.senderId);
  const others = (conv.members || []).filter((u) => u !== me);
  const allRead = others.length > 0
    && others.every((u) => (m.readBy || []).includes(u));
  const pending = mine && (m._pending || !toMillis(m.createdAt));
  const readTick = mine
    ? (pending
        ? `<span class="msg-pending-tick" title="${esc(t("Bhej raha hai…"))}" aria-label="${esc(t("Bhej raha hai…"))}">${icon("timer")}</span>`
        : allRead
        ? `<span class="ticks" title="${esc(t("Padha gaya"))}" aria-label="${esc(t("Padha gaya"))}">✓✓</span>`
        : `<span title="${esc(t("Bhej diya"))}" aria-label="${esc(t("Bhej diya"))}">✓</span>`)
    : "";
  // Time + ticks bubble ke ANDAR neeche-dahine (screenshot look).
  const metaHTML = `<span class="msg-meta-in">${(conv.disappearAfterSec || m.expiresAt) ? `<span title="${esc(t("Gayab hone wala message"))}">${icon("timer")}</span>` : ""}<span>${esc(fmtTime(m.createdAt))}</span>${readTick}</span>`;
  const editedHTML = m.edited && !m.deletedEveryone
    ? `<span class="msg-edited">${esc(t("edited"))}</span>` : "";
  const seenHTML = mine && group.last && allRead && !m.deletedEveryone
    ? `<span class="msg-seen">${esc(t("Seen"))}</span>` : "";
  // Group me pehle message par bubble ke andar naam (rang ke
  // saath) + @username dahine — baar-baar naam nahi dohrata.
  const senderHTML = !mine && conv.type === "group" && group.first
    ? `<span class="msg-sender-in" style="--sender-hue:${senderHue(m.senderId)}"><span class="msg-sender-name">${nameHTML(sender, userName(m.senderId))}</span>${sender?.username ? `<span class="msg-sender-user">@${esc(sender.username)}</span>` : ""}</span>`
    : "";
  let body = "";
  if (m.deletedEveryone) {
    body = `<div class="bubble deleted">${senderHTML}${esc(t("Ye message delete kar diya gaya"))}${metaHTML}</div>`;
  } else {
    let media = "";
    const viewedOnce = (m.viewedBy || []).includes(me);
    if (m.viewOnce && m.mediaUrl && !mine && viewedOnce) {
      media = `<div class="view-once-done">${icon("eyeOff")} ${esc(t("Photo/video dekha ja chuka hai — ek baar wala tha, ab nahi khulega."))}</div>`;
    } else if (m.type === "video" && m.mediaUrl) {
      media = `<div class="video-blocked msg-video-blocked">${icon("video")}<b>${esc(t("Video band hai"))}</b><span>${esc(t("Video sirf story me chalta hai."))}</span></div>`;
    } else if (m.viewOnce && m.mediaUrl && !mine) {
      media = `<button class="view-once-btn" data-view-once="${esc(m.id)}">
        ${icon("eye")} ${esc(t("Ek baar dekhne wali photo — dekhne ke liye tap karo"))}</button>
        <span class="muted small" style="display:block;margin-top:4px">${esc(t("Sach ye hai: screenshot ya screen recording roki nahi ja sakti. View once sirf app me dobara khulna rokta hai."))}</span>`;
    } else if (m.type === "photo" && m.mediaUrl) {
      media = `<span class="msg-media-wrap"><img class="msg-media" src="${esc(previewUrl(m.mediaUrl, 640))}" alt="${esc(t("Photo"))}" loading="lazy" decoding="async" draggable="false"${m._localPending ? "" : ` data-view-media="${esc(m.id)}" tabindex="0" role="button"`} aria-label="${esc(t("Photo"))}" />${m._localPending ? `<span class="msg-upload-badge" data-upload-pct>${Math.round(m._uploadPct || 0)}%</span>` : ""}</span>`;
    } else if (m.type === "voice" && m.mediaUrl) {
      media = voiceHTML(m);
    } else if (m.type === "file" && m.mediaUrl) {
      media = `<a class="file-chip" href="${esc(originalDownloadUrl(m.mediaUrl, m.fileName))}" target="_blank" rel="noopener" download>
        ${icon("file")}<span>${esc(m.fileName || t("File"))}<br><span class="small" style="opacity:.75">${esc(fmtSize(m.fileSize))} · ${esc(t("Original download karo"))}</span></span></a>`;
    } else if (m.type === "poll") {
      media = pollHTML(m);
    }
    // Bada download button nahi — long-press menu me hai hi.
    // Photo/video par sirf chhota gol download icon.
    const downloadBtn = m.mediaUrl && !m.viewOnce && !m._localPending && m.type === "photo"
      ? `<a class="media-dl-icon" href="${esc(originalDownloadUrl(m.mediaUrl, m.fileName))}"
           target="_blank" rel="noopener" download aria-label="${esc(t("Original download"))}">${icon("download")}</a>`
      : "";
    // Quote spoof rok: asli message load ho to quote ka naam/text
    // usi se banao (stored replyTo jhootha ho sakta hai, edit/
    // delete ke baad purana bhi). Load na ho to stored quote
    // unverified class ke saath dikhega.
    const quoteSrc = m.replyTo?.id
      ? room?.messages.find((x) => x.id === m.replyTo.id) : null;
    const quote = m.replyTo
      ? (quoteSrc
        ? `<button type="button" class="reply-quote" data-jump-msg="${esc(quoteSrc.id)}"><b>${esc(userName(quoteSrc.senderId))}:</b> ${esc(quoteSrc.deletedEveryone ? t("Ye message delete kar diya gaya") : (quoteSrc.text || t("Media")))}</button>`
        : `<button type="button" class="reply-quote reply-quote-unverified" data-jump-msg="${esc(m.replyTo.id || "")}" title="${esc(t("Asli message abhi load nahi hua"))}"><b>${esc(userName(m.replyTo.senderId))}:</b> ${esc(m.replyTo.textKey ? t(m.replyTo.textKey) : (m.replyTo.text || t("Media")))}</button>`)
      : "";
    const fwd = m.forwarded ? `<span class="forwarded-label">${icon("forward")} ${esc(t("Forward kiya gaya"))}</span>` : "";
    const star = isStarred(m.id) ? `<span class="star-mark">${icon("star")}</span>` : "";
    const hasMedia = ["photo", "video"].includes(m.type) && !!m.mediaUrl;
    // Bubble khud button NAHI hai: uske andar poll option, link,
    // audio controls, quote jaise interactive hisse hote hain —
    // button ke andar button/link galat (nested interactive) hai.
    // Tap se actions phir bhi khulte hain, keyboard ke liye neeche
    // alag "Message options" button hai.
    body = `<div class="bubble${hasMedia ? " has-media" : ""}" data-bubble="${esc(m.id)}">${senderHTML}${fwd}${quote}${media}${m.text ? `<span class="msg-text">${highlightSearch(linkifyText(m.text, m.mentions))}</span>` : ""}${downloadBtn}${star}${metaHTML}</div>`;
  }
  const reactionEntries = m.deletedEveryone ? [] : Object.entries(m.reactions || {});
  const reactionGroups = new Map();
  for (const [uid, emoji] of reactionEntries) {
    if (!reactionGroups.has(emoji)) reactionGroups.set(emoji, []);
    reactionGroups.get(emoji).push(uid);
  }
  const reactionHTML = reactionGroups.size
    ? `<div class="reactions">${[...reactionGroups.entries()].map(([emoji, uids]) =>
        `<button type="button" class="reaction-pill${uids.includes(me) ? " mine" : ""}" data-reaction-pill="${esc(m.id)}" data-emoji="${esc(emoji)}" title="${esc(uids.map((u) => userName(u)).join(", "))}" aria-label="${esc(t("Reaction {emoji}", { emoji }))}">${esc(emoji)}${uids.length > 1 ? `<span class="reaction-count">${uids.length}</span>` : ""}</button>`).join("")}</div>` : "";
  const selecting = room.selected?.size > 0;
  const isSelected = !!room.selected?.has(m.id);
  return `
  <div class="msg-row ${mine ? "me" : "them"}${group.first ? " first" : ""}${group.last ? " last" : ""}${isNew ? " msg-new" : ""}${isSelected ? " selected" : ""}${reactionGroups.size ? " has-reactions" : ""}${pending ? " msg-pending" : ""}" id="msg-${esc(m.id)}" data-key="msg-${esc(m.id)}" data-msg-row="${esc(m.id)}">
    ${selecting ? `<span class="msg-check${isSelected ? " on" : ""}" aria-hidden="true">${isSelected ? "✓" : ""}</span>` : ""}
    <span class="swipe-reply-hint" aria-hidden="true">${icon("reply")}</span>
    ${!mine
      ? (group.last ? avatarHTML(sender, "sm") : `<span class="avatar sm avatar-spacer" aria-hidden="true"></span>`)
      : ""}
    <div class="msg-col">
      ${editedHTML}
      ${body}
      ${reactionHTML}
      ${seenHTML}
    </div>
  </div>`;
}

// Expired message delete ki koshish ek session me ek baar hi.
const sweepAttemptedMsgs = new Set();

// Auto-delete warning: sabse purana message 24 ghante ke andar
// delete hone wala ho to chat ke upar banner — exact date+time,
// PDF download ka button, aur "delete hone do" (dismiss). Ek din
// me ek bucket (24h / 1h) ki warning ek hi baar dikhti hai.
function drawRetentionWarning(conv, msgs, now = Date.now()) {
  const holder = $("[data-retention-warning]", $("#chat-room"));
  if (!holder) return;
  let nextExpiry = Infinity;
  for (const m of msgs) {
    const exp = messageExpiryMs(m, conv);
    if (exp > now && exp < nextExpiry) nextExpiry = exp;
  }
  if (!Number.isFinite(nextExpiry) || nextExpiry - now > DAY_MS) {
    holder.innerHTML = "";
    return;
  }
  // Warning ki pehchan asal expiry hai, din/bucket nahi:
  // PDF ya "Delete hone do" ke baad wahi warning dobara nahi.
  const expiryKey = String(Math.floor(nextExpiry / 60000));
  addSaveNotification(conv.id, expiryKey, fmtExactDateTime(nextExpiry));
  const seenKey = `yari-retention-warn-${conv.id}`;
  const seenValue = `done-${expiryKey}`;
  let seen = "";
  try { seen = localStorage.getItem(seenKey) || ""; } catch (_) {}
  if (seen === seenValue) { holder.innerHTML = ""; return; }
  holder.innerHTML = `
    <div class="retention-warning" role="alert">
      ${icon("timer")}
      <span class="grow">${esc(t(
        "Purane messages {when} par auto-delete ho jayenge. Rakhna hai to abhi PDF download kar lo — starred/pinned messages nahi hatenge.",
        { when: fmtExactDateTime(nextExpiry) }))}</span>
      <button class="btn btn-primary btn-sm" data-retention-pdf>${esc(t("PDF download karo"))}</button>
      <button class="btn btn-ghost btn-sm" data-retention-dismiss>${esc(t("Delete hone do"))}</button>
    </div>`;
  const markSeen = () => {
    try { localStorage.setItem(seenKey, seenValue); } catch (_) {}
    holder.innerHTML = "";
  };
  $("[data-retention-pdf]", holder).onclick = () => {
    markSeen(); // action shuru hote hi dobara nahi aayega
    exportChatPDF(conv, room.messages);
  };
  $("[data-retention-dismiss]", holder).onclick = markSeen;
}

// Chat ki PDF: print-friendly page khulta hai, browser ke
// "Save as PDF" se file ban jati hai (koi library nahi). Naam,
// date-time, messages, photo preview + original download link.
export function exportChatPDF(conv, messages) {
  const title = convTitle(conv);
  const rows = (messages || [])
    .filter((m) => !m.deletedEveryone
      && !(m.deletedFor || []).includes(state.user.uid)
      && !isMessageExpired(m, conv))
    .map((m) => {
      const when = fmtExactDateTime(toMillis(m.createdAt) || Date.now());
      const who = m.type === "system" ? "YARI" : userName(m.senderId);
      let body = "";
      if (m.type === "system") {
        body = `<i>${esc(m.sysKey ? t(m.sysKey, m.sysParams || {}) : m.text)}</i>`;
      } else if (m.type === "poll" && m.poll) {
        body = `<b>${esc(t("Poll"))}:</b> ${esc(m.poll.question)}<br>`
          + (m.poll.options || []).map((o) => `• ${esc(o)}`).join("<br>");
      } else {
        if (m.mediaUrl && m.type === "photo" && !m.viewOnce) {
          body += `<img src="${esc(previewUrl(m.mediaUrl, 600))}" style="max-width:320px;border-radius:10px;display:block;margin:6px 0" alt="" />`;
        }
        if (m.mediaUrl && !m.viewOnce) {
          body += `<div><a href="${esc(originalDownloadUrl(m.mediaUrl, m.fileName))}">${esc(t("Original download karo"))}${m.fileName ? ` — ${esc(m.fileName)}` : ""}</a></div>`;
        }
        if (m.viewOnce) body += `<i>${esc(t("Ek baar dekhne wala media"))}</i>`;
        if (m.text) body += `<div>${esc(m.text)}</div>`;
      }
      return `<div style="padding:10px 0;border-bottom:1px solid #ddd">
        <div style="font-size:13px;color:#555"><b style="color:#111">${esc(who)}</b> · ${esc(when)}</div>
        <div style="margin-top:4px;line-height:1.55">${body}</div></div>`;
    }).join("");
  const html = `<!DOCTYPE html><html lang="${esc(document.documentElement.lang || "en")}">
    <head><meta charset="utf-8"><title>${esc(title)} — YARI chat</title>
    <style>body{font-family:system-ui,sans-serif;margin:28px;color:#111}
    h1{font-size:22px;margin:0 0 4px}.sub{color:#555;font-size:13px;margin-bottom:14px}
    @media print{body{margin:14px}}</style></head><body>
    <h1>${esc(title)}</h1>
    <div class="sub">${esc(t("YARI chat export"))} · ${esc(fmtExactDateTime(Date.now()))}</div>
    ${rows || `<p>${esc(t("Is chat me koi message nahi hai."))}</p>`}
    <script>window.onload=()=>setTimeout(()=>window.print(),350)<\/script>
    </body></html>`;
  const win = window.open("", "_blank");
  if (!win) {
    toast(t("PDF wala page khul nahi paya — browser ne popup roka hai. Popup allow karke dobara try karo."), true);
    return;
  }
  win.document.write(html);
  win.document.close();
  toast(t("PDF page khul gaya — wahan se Save as PDF kar lo."));
}

// Search match: text, file naam, bhejne wale ka naam, poll sawaal,
// system message — load hue aur server se aaye dono par yahi.
function messageMatchesSearch(m, q) {
  return (m.text || "").toLowerCase().includes(q)
    || (m.fileName || "").toLowerCase().includes(q)
    || userName(m.senderId).toLowerCase().includes(q)
    || (m.poll?.question || "").toLowerCase().includes(q)
    || (m.sysKey ? t(m.sysKey, m.sysParams || {}).toLowerCase().includes(q) : false);
}
function findRoomMessage(id) {
  return room?.messages.find((x) => x.id === id)
    || room?.serverSearch?.results.find((x) => x.id === id);
}

// #15 Search sirf load hue 150 tak seemit nahi: Firestore me
// substring ("beech me shabd") search hota hi nahi, isliye server
// se page-page (200 ek baar me, doc cursor se) purane messages
// laakar yahin match karte hain. Had: 2000 messages scan ya 100
// match — usse purana message search me nahi milega, ye seema hai.
async function searchServerMessages(q) {
  if (!room || !q) return;
  const convId = room.convId;
  const token = ++room.searchToken;
  const found = new Map();
  room.serverSearch = { q, results: [], searching: true, scanned: 0, error: false };
  renderMessages();
  let cursor = null;
  let anyPageOk = false;
  try {
    for (let page = 0; page < 10 && found.size < 100; page++) {
      if (!room || room.convId !== convId || room.searchToken !== token) return;
      const qs = messageQueries(convId, currentConv(),
        { cursor, pageLimit: 200 });
      // Asal query pehle; permission se gire to A/B fallback.
      let pageDocs = null;
      try {
        pageDocs = (await getDocs(qs.main)).docs;
      } catch (err) {
        if (err?.code !== "permission-denied") throw err;
        const settled = await Promise.allSettled([getDocs(qs.a), getDocs(qs.b)]);
        if (settled.every((r) => r.status === "rejected")) throw settled[0].reason;
        pageDocs = settled.flatMap((r) =>
          r.status === "fulfilled" ? r.value.docs : []);
      }
      let keepDocs = [];
      if (page === 0) {
        try { keepDocs = (await getDocs(qs.keep)).docs; } catch (_) {}
      }
      if (!room || room.convId !== convId || room.searchToken !== token) return;
      anyPageOk = true;
      const seenDocs = new Map();
      [...pageDocs, ...keepDocs].forEach((d) => seenDocs.set(d.id, d));
      seenDocs.forEach((d) => {
        room.messageDocs.set(d.id, d);
        const m = normalizeMessage({ id: d.id, ...d.data() });
        if (messageMatchesSearch(m, q)) found.set(m.id, m);
      });
      room.serverSearch.results = [...found.values()];
      room.serverSearch.scanned += pageDocs.length;
      renderMessages();
      if (pageDocs.length < 200) break;
      cursor = [...pageDocs].sort((x, y) =>
        toMillis(x.data().createdAt) - toMillis(y.data().createdAt))[0];
    }
  } catch (_) {
    // Search fail ko "0 mile" mat dikhao — error flag sach batayega.
    if (room?.convId === convId && room.searchToken === token
        && room.serverSearch?.q === q && !anyPageOk) {
      room.serverSearch.error = true;
    }
  }
  if (room?.convId === convId && room.searchToken === token
      && room.serverSearch?.q === q) {
    room.serverSearch.searching = false;
    renderMessages();
  }
}

// #12 Keyed/incremental render: har message ka DOM node uski id se
// bacha rehta hai. Naya message aane par poori 150 ki list dobara
// nahi banti — sirf badla hua node badalta hai. Isse chalti hui
// voice, select kiya text aur scroll ki jagah bachi rehti hai.
function reconcileKeyed(holder, items) {
  if (!room.nodeSigs) room.nodeSigs = new Map();
  const existing = new Map();
  [...holder.children].forEach((el) => {
    if (el.dataset.key) existing.set(el.dataset.key, el);
  });
  const sel = window.getSelection?.();
  const selNode = sel && !sel.isCollapsed ? sel.anchorNode : null;
  const makeNode = (html) => {
    const tpl = document.createElement("template");
    tpl.innerHTML = html.trim();
    return tpl.content.firstElementChild;
  };
  let prev = null;
  const seen = new Set();
  for (const { key, html } of items) {
    seen.add(key);
    // msg-new animation class signature me nahi: warna agle render
    // par wahi node bina wajah badal jayega.
    const sig = html.replace(" msg-new", "");
    let el = existing.get(key);
    if (el && room.nodeSigs.get(key) !== sig) {
      if (selNode && el.contains(selNode)) {
        // User is node me text select kar raha hai — abhi purana
        // node rehne do, signature bhi purana rakho taaki agle
        // render par badlaav lag jaye.
      } else {
        const fresh = makeNode(html);
        // Node badalna pade tab bhi chalti voice/video aur load
        // ho chuki photo wahi purani element utha kar rakho —
        // playback position aur buffer bacha rahega.
        fresh.querySelectorAll("audio, video, img.msg-media").forEach((n) => {
          const old = [...el.querySelectorAll(n.tagName.toLowerCase())]
            .find((o) => o.getAttribute("src") === n.getAttribute("src"));
          if (old) n.replaceWith(old);
        });
        el.replaceWith(fresh);
        el = fresh;
        room.nodeSigs.set(key, sig);
      }
    } else if (!el) {
      el = makeNode(html);
      room.nodeSigs.set(key, sig);
    }
    // Sahi jagah par rakho; pehle se wahi ho to move mat karo
    // (move karne se audio/selection hil sakta hai).
    const ref = prev ? prev.nextSibling : holder.firstChild;
    if (ref !== el) holder.insertBefore(el, ref);
    prev = el;
  }
  [...holder.children].forEach((el) => {
    if (!seen.has(el.dataset.key)) {
      el.remove();
      room.nodeSigs.delete(el.dataset.key);
    }
  });
}

// Bubble ke saare gesture/click EK hi jagah delegation se bandhe
// hain (shell banne par ek baar). Pehle har render par persistent
// node par naye addEventListener judte the — long-press/swipe/
// menu kai-kai baar chalta tha.
function bindMessageGestures(holder) {
  if (!holder || holder.dataset.gesturesBound) return;
  holder.dataset.gesturesBound = "1";
  let gesture = null; // { id, row, startX, startY, dragging, menuOpened, swiped }
  const interactive = (e) =>
    e.target.closest("a, button, video, audio, input, textarea, select");

  holder.addEventListener("pointerdown", (e) => {
    const bubble = e.target.closest("[data-bubble]");
    if (!bubble || interactive(e) || !room) return;
    // Right-click long-press/swipe shuru nahi karega — uska menu
    // contextmenu se ek hi baar khulega.
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const id = bubble.dataset.bubble;
    gesture = {
      id, row: bubble.closest("[data-msg-row]"),
      startX: e.clientX, startY: e.clientY,
      dragging: true, menuOpened: false, swiped: false, timer: null,
    };
    gesture.timer = setTimeout(() => {
      if (gesture?.id === id && gesture.dragging && !gesture.swiped) {
        gesture.menuOpened = true;
        room.suppressTap = { id, at: Date.now() };
        navigator.vibrate?.(12);
        openMessageMenu(id);
      }
    }, 480);
  });
  holder.addEventListener("pointermove", (e) => {
    if (!gesture?.dragging || gesture.menuOpened) return;
    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;
    // Zara sa bhi hilna long-press cancel karega (scroll/swipe se
    // takraav band), upar-neeche scroll par swipe bhi cancel.
    if (Math.hypot(dx, dy) > 10) clearTimeout(gesture.timer);
    if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
      gesture.dragging = false;
      clearTimeout(gesture.timer);
      if (gesture.row) gesture.row.style.transform = "";
      return;
    }
    if (dx > 8) {
      const shift = Math.min(dx, 72);
      if (gesture.row) {
        gesture.row.style.transform = `translateX(${shift}px)`;
        gesture.row.classList.toggle("swipe-ready", shift >= 56);
      }
      if (shift >= 56) gesture.swiped = true;
    }
  });
  const endGesture = (e, replyIfSwipe) => {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    clearTimeout(g.timer);
    if (g.row) {
      g.row.style.transform = "";
      g.row.classList.remove("swipe-ready");
    }
    if (replyIfSwipe && g.dragging && !g.menuOpened
        && e.clientX - g.startX >= 56 && room) {
      room.suppressTap = { id: g.id, at: Date.now() };
      handleMessageAction("reply", g.id);
    }
  };
  holder.addEventListener("pointerup", (e) => endGesture(e, true));
  holder.addEventListener("pointercancel", (e) => endGesture(e, false));
  holder.addEventListener("contextmenu", (e) => {
    const bubble = e.target.closest("[data-bubble]");
    if (!bubble || interactive(e)) return;
    e.preventDefault();
    // Long-press menu khul chuka ho to right-click wala dusra
    // menu nahi khulega.
    if (gesture?.menuOpened) return;
    if (gesture) { clearTimeout(gesture.timer); gesture.menuOpened = true; }
    room.suppressTap = { id: bubble.dataset.bubble, at: Date.now() };
    openMessageMenu(bubble.dataset.bubble);
  });

  holder.addEventListener("click", (e) => {
    if (!room) return;
    // Long-press/context-menu ke baad ungli uthne par browser ek
    // click bhi bhejta hai. Pehle ye click media handler tak
    // pahunch jata tha, isliye reaction menu ke saath photo bhi
    // khul jati thi. Suppress check sabse pehle hai.
    const pressedBubble = e.target.closest("[data-bubble]");
    if (pressedBubble && room.suppressTap?.id === pressedBubble.dataset.bubble
        && Date.now() - room.suppressTap.at < 900) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const retry = e.target.closest("[data-retry-messages]");
    if (retry) { room.restartMessages?.(); return; }
    if (e.target.closest("[data-empty-attach]")) { openAttachMenu(); return; }
    if (e.target.closest("[data-load-older]")) {
      loadOlderMessages().catch(() => {});
      return;
    }
    const jump = e.target.closest("[data-jump-msg]");
    if (jump) {
      e.stopPropagation();
      const target = jump.dataset.jumpMsg
        && document.getElementById(`msg-${jump.dataset.jumpMsg}`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("msg-flash");
        setTimeout(() => target.classList.remove("msg-flash"), 1400);
      } else {
        toast(t("Asli message abhi load nahi hua — upar Purane messages dekho dabao."), true);
      }
      return;
    }
    if (room.selected?.size) {
      const selBubble = e.target.closest("[data-bubble]");
      if (selBubble) {
        const selId = selBubble.dataset.bubble;
        if (room.selected.has(selId)) room.selected.delete(selId);
        else room.selected.add(selId);
        drawSelectBar(); renderMessages();
        return;
      }
    }
    const pill = e.target.closest("[data-reaction-pill]");
    if (pill) {
      e.stopPropagation();
      handleMessageAction("react", pill.dataset.reactionPill, pill.dataset.emoji);
      return;
    }
    const voiceBtn = e.target.closest("[data-voice-play]");
    if (voiceBtn) {
      e.stopPropagation();
      const wrap = voiceBtn.closest("[data-voice]");
      const audio = wrap?.querySelector("[data-voice-audio]");
      if (!audio) return;
      const timeEl = wrap.querySelector("[data-voice-time]");
      const progress = wrap.querySelector("[data-voice-progress]");
      audio.ontimeupdate = () => {
        const pct = audio.duration
          ? (audio.currentTime / audio.duration) * 100 : 0;
        if (progress) progress.style.width = `${pct}%`;
        if (timeEl) timeEl.textContent = fmtDuration(
          Math.max(0, (audio.duration || 0) - audio.currentTime));
      };
      audio.onended = () => {
        voiceBtn.innerHTML = icon("play");
        if (progress) progress.style.width = "0%";
        if (timeEl) timeEl.textContent = fmtDuration(audio.duration || 0);
      };
      audio.onpause = () => { voiceBtn.innerHTML = icon("play"); };
      $$("[data-voice-audio]", holder).forEach((a) => {
        if (a !== audio && !a.paused) a.pause();
      });
      if (audio.paused) {
        audio.play().catch(() => toast(t("Voice message chal nahi paya."), true));
        voiceBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
      } else {
        audio.pause();
        voiceBtn.innerHTML = icon("play");
      }
      return;
    }
    const wave = e.target.closest(".voice-wave");
    if (wave) {
      e.stopPropagation();
      const audio = wave.closest("[data-voice]")
        ?.querySelector("[data-voice-audio]");
      if (!audio?.duration) return;
      const rect = wave.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0,
        (e.clientX - rect.left) / rect.width));
      audio.currentTime = ratio * audio.duration;
      const progress = wave.querySelector("[data-voice-progress]");
      if (progress) progress.style.width = `${ratio * 100}%`;
      return;
    }
    const viewOnceBtn = e.target.closest("[data-view-once]");
    if (viewOnceBtn) { openViewOnce(viewOnceBtn.dataset.viewOnce); return; }
    const pollBtn = e.target.closest("[data-poll-vote]");
    if (pollBtn) {
      votePoll(pollBtn.dataset.pollVote, Number(pollBtn.dataset.option));
      return;
    }
    const mediaEl = e.target.closest("[data-view-media]");
    if (mediaEl) {
      const m = findRoomMessage(mediaEl.dataset.viewMedia);
      if (m && !m.viewOnce) {
        openMediaViewer(m.mediaUrl, m.type === "video" ? "video" : "photo",
          convTitle(currentConv()), m.fileName);
      }
      return;
    }
    const bubble = e.target.closest("[data-bubble]");
    if (!bubble || interactive(e)) return;
    const id = bubble.dataset.bubble;
    if (room.suppressTap?.id === id
        && Date.now() - room.suppressTap.at < 700) return;
    if (room.selected?.size) {
      if (room.selected.has(id)) room.selected.delete(id);
      else room.selected.add(id);
      drawSelectBar(); renderMessages();
      return;
    }
    const now = Date.now();
    if (room.lastTapMsgId === id && now - (room.lastTapAt || 0) < 320) {
      room.lastTapMsgId = null;
      clearTimeout(room.tapMenuTimer);
      const m = findRoomMessage(id);
      if (m && !m.deletedEveryone) {
        navigator.vibrate?.(12);
        handleMessageAction("react", id, "❤️");
      }
      return;
    }
    room.lastTapMsgId = id;
    room.lastTapAt = now;
    clearTimeout(room.tapMenuTimer);
    const convId = room.convId;
    room.tapMenuTimer = setTimeout(() => {
      if (room?.convId === convId && room.lastTapMsgId === id) {
        room.lastTapMsgId = null;
        openMessageMenu(id);
      }
    }, 300);
  });
  holder.addEventListener("keydown", (e) => {
    const mediaEl = e.target.closest?.("[data-view-media]");
    if (mediaEl && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      mediaEl.click();
    }
  });
}

function renderMessages() {
  if (!room) return;
  const holder = $("[data-messages]", $("#chat-room"));
  if (!holder) return;
  const conv = currentConv();
  const prevTop = holder.scrollTop;
  const prevHeight = holder.scrollHeight;
  const nearBottom = prevHeight - prevTop - holder.clientHeight < 180;
  const q = room.search.trim().toLowerCase();
  const clearedAt = chatPref(conv.id).clearedAt || 0;
  const now = Date.now();
  // Search ho to load hue + server se mile hue dono jodo.
  const roomIds = new Set(room.messages.map((m) => m.id));
  let base = [...room.messages,
    ...localPendingFor(conv.id, roomIds)].sort(byMessageTime);
  if (q && room.serverSearch?.q === q && room.serverSearch.results.length) {
    const byId = new Map(base.map((m) => [m.id, m]));
    room.serverSearch.results.forEach((m) => {
      if (!byId.has(m.id)) byId.set(m.id, m);
    });
    base = [...byId.values()].sort(byMessageTime);
  }
  let msgs = base.filter((m) => {
    const created = toMillis(m.createdAt);
    if (clearedAt && created && created <= clearedAt) return false;
    // Retention/disappearing: time pura ho gaya to chhupao aur
    // Firestore se delete karo (rules expired message kisi bhi
    // member ko delete karne dete hain; starred/pinned bachega).
    // Ek session me ek message par ek hi koshish — rules purane
    // hon to baar-baar fail write na ho.
    if (isMessageExpired(m, conv, now)) {
      if (!sweepAttemptedMsgs.has(m.id)) {
        sweepAttemptedMsgs.add(m.id);
        deleteDoc(doc(db, "conversations", conv.id, "messages", m.id))
          .catch(() => {});
      }
      return false;
    }
    return true;
  });
  drawRetentionWarning(conv, msgs, now);
  if (q) msgs = msgs.filter((m) => messageMatchesSearch(m, q));
  const countEl = $("[data-search-count]", $("#chat-room"));
  if (countEl) {
    // Search fail aur "0 mile" alag baatein hain — sach batao.
    countEl.textContent = !q ? ""
      : room.serverSearch?.q === q && room.serverSearch.error
        ? t("Search pura nahi ho paya — internet check karke dobara likho.")
        : t("{count} mile", { count: msgs.length })
          + (room.serverSearch?.q === q && room.serverSearch.searching
            ? ` · ${t("Load ho raha hai…")}` : "");
  }

  holder.setAttribute("aria-busy",
    String(!room.messagesLoaded && !room.messagesError));
  const items = [];
  // Error/partial banner sachai ke saath: load fail ho to purane
  // messages dikhte hue bhi upar saaf likha rahe + retry button.
  // Partial = fallback query chal rahi hai, kuch purane (bina
  // expiresAt wale / disappearing) message chhoot sakte hain.
  if (room.messagesError || room.messagesPartial) {
    const bannerText = room.messagesError
      ? (room.messagesErrorKind === "offline"
          ? t("Internet nahi hai — messages taaza nahi ho rahe. Online hote hi khud try hoga.")
          : room.messagesErrorKind === "permission"
            ? t("Messages load karne ki permission nahi mili — shayad aap is chat ke member nahi rahe.")
            : t("Messages load nahi hue. Internet check karo — khud dobara try hoga."))
      : t("Kuch purane messages abhi nahi dikh rahe — chat chal rahi hai, purani history adhoori ho sakti hai.");
    items.push({ key: "msg-banner", html: `<div class="retention-warning msg-load-banner" role="alert" data-key="msg-banner">${icon("info")}<span class="grow">${esc(bannerText)}</span><button class="btn btn-ghost btn-sm" data-retry-messages>${esc(t("Dobara try karo"))}</button></div>` });
  }
  if (!q && room.messagesLoaded && !room.olderDone
      && (room.mainCount || 0) >= 150) {
    items.push({ key: "older", html: `<div style="text-align:center;margin:8px 0" data-key="older">
      <button class="btn btn-ghost btn-sm" data-load-older ${room.loadingOlder ? "disabled" : ""}>
      ${esc(room.loadingOlder ? t("Load ho raha hai…") : t("Purane messages dekho"))}</button></div>` });
  }
  let lastDay = "";
  const sameGroup = (a, b) => !!a && !!b
    && a.senderId === b.senderId
    && a.type !== "system" && b.type !== "system" && !a.sysKey && !b.sysKey
    && new Date(messageSortMs(a)).toDateString()
       === new Date(messageSortMs(b)).toDateString()
    && Math.abs(messageSortMs(a) - messageSortMs(b)) < 5 * 60 * 1000;
  msgs.forEach((m, i) => {
    const ms = messageSortMs(m);
    const day = ms ? new Date(ms).toDateString() : "";
    if (day && day !== lastDay) {
      lastDay = day;
      const label = day === new Date().toDateString() ? t("Aaj")
        : day === new Date(Date.now() - 864e5).toDateString() ? t("Kal")
        : new Date(ms).toLocaleDateString(languageLocale(),
            { day: "numeric", month: "long", year: "numeric" });
      items.push({ key: `day-${day}`,
        html: `<div class="day-chip-wrap" data-key="day-${esc(day)}"><span class="day-chip">${esc(label)}</span></div>` });
    }
    const html = messageHTML(m, conv,
      !!(room.renderedIds && !room.renderedIds.has(m.id)
        && i >= msgs.length - 2),
      { first: !sameGroup(msgs[i - 1], m), last: !sameGroup(m, msgs[i + 1]) });
    if (html) items.push({ key: `msg-${m.id}`, html });
  });
  if (room.renderedIds && !nearBottom && !q) {
    const fresh = room.messages.filter((m) =>
      !room.renderedIds.has(m.id) && m.senderId !== state.user.uid
      && m.type !== "system" && !m.sysKey);
    if (fresh.length) room.unreadBelow = (room.unreadBelow || 0) + fresh.length;
  }
  room.renderedIds = new Set(msgs.map((m) => m.id));
  const blockedDm = isBlockedDM(conv);
  if (!items.length) {
    items.push({ key: "empty", html: (!room.messagesLoaded && !msgs.length
        && !room.messagesError)
      ? chatSkeletonHTML()
      : `<div class="empty" style="margin:auto" data-key="empty">
      <div class="empty-icon">${icon(q ? "search" : "chat")}</div>
      ${q && room.serverSearch?.q === q && room.serverSearch.error
        ? `<b>${esc(t("Search pura nahi ho paya."))}</b><br>${esc(t("Internet check karke dobara likho — ye 'koi message nahi mila' nahi hai."))}`
        : q ? `<b>${esc(t("Is search me koi message nahi mila."))}</b><br>${esc(t("Kuch aur shabd try karo."))}`
        : blockedDm ? `<b>${esc(t("Aapne is user ko block kiya hua hai."))}</b><br>${esc(t("Message bhejne ke liye pehle unblock karo."))}`
        : `<b>${esc(t("Baatchit shuru karo!"))}</b><br>${esc(t("Neeche pehla message ya photo bhejo."))}<br><button class="btn btn-primary" data-empty-attach>${icon("plus")} ${esc(t("Photo ya file bhejo"))}</button>`}
    </div>` });
  }
  reconcileKeyed(holder, items);
  const lastMsg = msgs.at(-1) || room.messages.at(-1);
  const newLast = lastMsg && room.lastSeenMsgId !== lastMsg.id;
  if (lastMsg) room.lastSeenMsgId = lastMsg.id;
  if (nearBottom || lastMsg?.senderId === state.user.uid) {
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)").matches;
    if (newLast && prevHeight > 0 && !q && !reduceMotion
        && holder.scrollHeight > holder.clientHeight) {
      holder.scrollTo({ top: holder.scrollHeight, behavior: "smooth" });
    } else {
      holder.scrollTop = holder.scrollHeight;
    }
  } else if (prevHeight > 0) {
    // Upar purane messages padh rahe ho to jagah bani rahe —
    // naya message aane par screen uchhle nahi.
    holder.scrollTop = prevTop + (holder.scrollHeight - prevHeight);
  }
  if (nearBottom) room.unreadBelow = 0;
  updateScrollDownBtn();
}

async function loadOlderMessages() {
  if (!room || room.loadingOlder || room.olderDone) return;
  const convId = room.convId;
  const conv = currentConv();
  // Cursor asal page ka sabse purana message: keepForever wala
  // bahut purana doc cursor ban jaye to beech ke message skip ho
  // jate the — isliye cutoff ke andar ka sabse purana chuno.
  const cutoffMs = toMillis(messageRetentionCutoff(conv));
  const pageMsgs = room.messages.filter((m) =>
    toMillis(m.createdAt) > cutoffMs);
  const oldest = pageMsgs[0] || room.messages[0];
  if (!oldest?.createdAt) { room.olderDone = true; renderMessages(); return; }
  room.loadingOlder = true;
  renderMessages();
  try {
    const cursor = room.messageDocs.get(oldest.id) || oldest.createdAt;
    const qs = messageQueries(convId, conv, { cursor, pageLimit: 100 });
    let docs = null;
    let rawCount = 0;
    try {
      docs = (await getDocs(qs.main)).docs;
      rawCount = docs.length;
    } catch (err) {
      if (err?.code !== "permission-denied") throw err;
      const settled = await Promise.allSettled([getDocs(qs.a), getDocs(qs.b)]);
      if (settled.every((r) => r.status === "rejected")) throw settled[0].reason;
      docs = settled.flatMap((r) =>
        r.status === "fulfilled" ? r.value.docs : []);
      rawCount = Math.max(...settled.map((r) =>
        r.status === "fulfilled" ? r.value.docs.length : 0));
    }
    // Chat badal gayi ho to purane result nayi chat me mat ghusao.
    if (!room || room.convId !== convId) return;
    docs.forEach((d) => room.messageDocs.set(d.id, d));
    const byId = new Map(docs.map((d) =>
      [d.id, normalizeMessage({ id: d.id, ...d.data() })]));
    const older = [...byId.values()].sort(byMessageTime);
    if (rawCount < 100) room.olderDone = true;
    const known = new Set(room.messages.map((m) => m.id));
    const fresh = older.filter((m) => !known.has(m.id));
    room.olderMessages = [...fresh, ...room.olderMessages]
      .sort(byMessageTime);
    const olderIds = new Set(room.olderMessages.map((m) => m.id));
    room.messages = [...room.olderMessages,
      ...room.messages.filter((m) => !olderIds.has(m.id))]
      .sort(byMessageTime);
    if (!older.length) toast(t("Isse purane messages nahi hain."));
  } catch (err) {
    if (room?.convId === convId) toast(friendlyError(err), true);
  } finally {
    if (room?.convId === convId) {
      room.loadingOlder = false;
      renderMessages();
    }
  }
}

// Edit/delete ke baad conv preview + pinned + apni starred copy
// me purana text na rahe (jitna client se possible hai). Preview
// tabhi badlo jab wo isi message ka lagta ho (sender + purana
// preview match), warna kisi aur ke naye message ka preview
// galti se mit jayega.
async function cleanupMessageRefs(conv, m, { deleted = false, newText = null } = {}) {
  const updates = {};
  if (conv.pinnedMessage?.id === m.id) {
    updates.pinnedMessage = deleted ? null : {
      ...conv.pinnedMessage,
      text: String(newText || "Media message").slice(0, 120),
      textKey: newText ? "" : "Media message",
    };
  }
  const oldPreview = (m.text || "").slice(0, 90);
  const previewMatches = conv.lastSenderId === m.senderId
    && oldPreview && (conv.lastMessage || "") === oldPreview;
  if (previewMatches) {
    if (deleted) {
      updates.lastMessage = "Ye message delete kar diya gaya";
      updates.lastMessageKey = "Ye message delete kar diya gaya";
      updates.lastMessageParams = {};
    } else if (newText !== null) {
      updates.lastMessage = String(newText).slice(0, 90);
      updates.lastMessageKey = "";
      updates.lastMessageParams = {};
    }
  }
  if (Object.keys(updates).length) {
    await updateDoc(doc(db, "conversations", conv.id), updates).catch(() => {});
  }
  if (deleted) await scrubOwnStarred([m.id]).catch(() => {});
  else if (newText !== null) {
    await scrubOwnStarred([m.id], newText).catch(() => {});
  }
  if (room?.convId === conv.id) {
    if (deleted && room.replyTo?.id === m.id) {
      room.replyTo = null;
      drawContextBar();
    }
    if (deleted && room.selected?.has(m.id)) {
      room.selected.delete(m.id);
      drawSelectBar();
    }
  }
}

async function handleMessageAction(action, id, emoji) {
  const conv = currentConv();
  const m = findRoomMessage(id);
  if (!conv || !m) return;
  const msgRef = doc(db, "conversations", conv.id, "messages", id);
  try {
    if (action === "reply") {
      if (m.deletedEveryone) return;
      // View-once ke caption ko quote me save mat karo.
      room.replyTo = m.viewOnce
        ? { id: m.id, text: "Ek baar dekhne wala media",
            textKey: "Ek baar dekhne wala media", senderId: m.senderId }
        : { id: m.id,
            text: (m.text || (m.type === "photo" ? "Photo" : m.type === "video" ? "Video" : "File")).slice(0, 120),
            textKey: m.text ? "" : (m.type === "photo" ? "Photo" : m.type === "video" ? "Video" : "File"),
            senderId: m.senderId };
      room.actionId = null;
      drawContextBar();
      renderMessages();
      $("[data-input]", $("#chat-room"))?.focus();
    } else if (action === "react") {
      // Sirf apni reaction badlo — poora map likhne se dusre ki
      // ek saath aayi reaction mit sakti thi.
      const current = m.reactions?.[state.user.uid];
      const next = current === emoji ? "" : emoji;
      // Turant chip dikhao (optimistic), server fail ho to wapas.
      m.reactions = { ...(m.reactions || {}) };
      if (next) m.reactions[state.user.uid] = next;
      else delete m.reactions[state.user.uid];
      room.actionId = null; renderMessages();
      navigator.vibrate?.(10);
      try {
        await updateDoc(msgRef, {
          [`reactions.${state.user.uid}`]: next || deleteField(),
        });
      } catch (err) {
        if (current) m.reactions[state.user.uid] = current;
        else delete m.reactions[state.user.uid];
        renderMessages();
        throw err;
      }
    } else if (action === "copy") {
      if (m.viewOnce) {
        toast(t("Ek baar wala media copy/save nahi ho sakta."), true);
        return;
      }
      await navigator.clipboard.writeText(m.text || "");
      toast(t("Message copy ho gaya."));
      room.actionId = null; renderMessages();
    } else if (action === "pin") {
      if (m.viewOnce || m.deletedEveryone) {
        toast(t("Ek baar wala/delete message pin nahi ho sakta."), true);
        return;
      }
      // Pinned message retention se delete nahi hoga.
      updateDoc(msgRef, { keepForever: true }).catch(() => {});
      // Purana pinned ab pinned nahi raha — uska keepForever
      // hatane ki koshish (rules abhi rok sakte hain, upar dekho).
      const oldPinnedId = conv.pinnedMessage?.id;
      if (oldPinnedId && oldPinnedId !== m.id && !isStarred(oldPinnedId)) {
        updateDoc(doc(db, "conversations", conv.id, "messages", oldPinnedId),
          { keepForever: false }).catch(() => {});
      }
      await updateDoc(doc(db, "conversations", conv.id), {
        pinnedMessage: { id: m.id, text: (m.text || "Media message").slice(0, 120),
          textKey: m.text ? "" : "Media message", senderId: m.senderId },
      });
      toast(t("Message pin kar diya."));
      room.actionId = null; renderMessages();
    } else if (action === "star") {
      if (m.viewOnce || m.deletedEveryone) {
        toast(t("Ek baar wala/delete message star nahi ho sakta — wo save nahi hota."), true);
        return;
      }
      const starred = await toggleStar(conv.id, m);
      // Starred message retention se delete nahi hoga (flag par
      // uid nahi likhte — kisne star kiya, ye private rehta hai).
      if (starred) updateDoc(msgRef, { keepForever: true }).catch(() => {});
      else if (conv.pinnedMessage?.id !== m.id) {
        // Unstar par keepForever hatane ki koshish — maujooda
        // rules sirf lagana dete hain, hatana nahi; fail ho to
        // message retention se bacha rahega (sach report me hai).
        updateDoc(msgRef, { keepForever: false }).catch(() => {});
      }
      toast(starred ? t("Message star ho gaya. Chats tab me Starred me milega.") : t("Star hata diya."));
      room.actionId = null; renderMessages();
    } else if (action === "forward") {
      if (m.viewOnce || m.deletedEveryone) {
        toast(t("Ek baar wala media forward nahi ho sakta."), true);
        return;
      }
      room.actionId = null; renderMessages();
      openForwardPicker(m);
    } else if (action === "report") {
      room.actionId = null; renderMessages();
      openReportModal({
        targetType: "message", targetId: m.id, convId: conv.id,
        targetAuthorId: m.senderId,
        preview: m.text || m.poll?.question || `${m.type} message`,
      });
    } else if (action === "download") {
      if (m.viewOnce || !m.mediaUrl) return;
      window.open(originalDownloadUrl(m.mediaUrl, m.fileName), "_blank", "noopener");
    } else if (action === "edit") {
      room.editingId = m.id;
      room.actionId = null;
      const input = $("[data-input]", $("#chat-room"));
      input.value = m.text || "";
      fitAutoGrow(input, 168);
      room.syncSendMic?.();
      input.focus();
      drawContextBar();
      renderMessages();
    } else if (action === "delete-me") {
      await updateDoc(msgRef, { deletedFor: arrayUnion(state.user.uid) });
      // Meri starred copy / reply / select me bhi na rahe. Pinned
      // shared hai, wo dusro ke liye nahi hataya (render me mere
      // liye chhupa rahega).
      await scrubOwnStarred([m.id]).catch(() => {});
      if (room?.convId === conv.id && room.replyTo?.id === m.id) {
        room.replyTo = null;
        drawContextBar();
      }
      room.actionId = null;
      renderMessages();
    } else if (action === "delete-all") {
      if (await confirmModal(t("Sabke liye delete?"), t("Ye message sabke phone se hat jayega."), t("Delete karo"))) {
        // Media ki saari pehchan saaf karo — sirf mediaUrl nahi.
        // Rules sender ko ye fields sirf isi delete-for-everyone
        // me ''/0 karne dete hain; naya mediaUrl lagana ya dusre
        // ka media badalna band hai.
        await updateDoc(msgRef, {
          deletedEveryone: true, text: "", poll: null,
          mediaUrl: "", mediaPublicId: "", mediaResourceType: "",
          mediaFormat: "", fileName: "", fileSize: 0, duration: 0,
        });
        // Preview/pinned/starred/reply me purana text saaf karo.
        // Dusro ke reply-quote ka stored text client se nahi badal
        // sakta (rules replyTo update nahi dete) — render par
        // asli message load ho to quote deleted dikhta hai.
        await cleanupMessageRefs(conv, m, { deleted: true });
      }
      room.actionId = null;
    }
  } catch (err) { toast(friendlyError(err), true); }
}

function drawContextBar() {
  if (!room) return;
  const holder = $("[data-context-bar]", $("#chat-room"));
  if (!holder) return;
  if (room.editingId) {
    holder.innerHTML = `<div class="reply-bar">${icon("edit")}
      <span class="grow">${esc(t("Message edit kar rahe ho"))}</span>
      <button class="muted context-cancel" data-cancel-context>${esc(t("Cancel"))}</button></div>`;
  } else if (room.replyTo) {
    holder.innerHTML = `<div class="reply-bar">${icon("reply")}
      <span class="grow ellipsis">${esc(t("{name} ko reply: {text}", { name: userName(room.replyTo.senderId),
          text: room.replyTo.textKey ? t(room.replyTo.textKey) : room.replyTo.text }))}</span>
      <button class="muted context-cancel" data-cancel-context>${esc(t("Cancel"))}</button></div>`;
  } else {
    holder.innerHTML = "";
    return;
  }
  $("[data-cancel-context]", holder).onclick = () => {
    room.replyTo = null;
    room.editingId = null;
    const input = $("[data-input]", $("#chat-room"));
    if (input) { try { input.value = localStorage.getItem(draftKey(room.convId)) || ""; } catch (_) { input.value = ""; } fitAutoGrow(input, 168); room.syncSendMic?.(); }
    drawContextBar();
  };
}

async function handleSend() {
  if (!room) return;
  const conv = currentConv();
  const convId = room.convId;
  const input = $("[data-input]", $("#chat-room"));
  if (!conv || !input) return;
  const text = input.value.trim();
  if (!text) return;
  // 4000+ par saaf galti, text composer me hi rahega (mita nahi).
  if (text.length > MSG_TEXT_MAX) {
    toast(t(
      "Message bahut lamba hai — zyada se zyada {max} akshar bhej sakte ho. Ye {count} akshar ka hai, thoda chhota karke bhejo.",
      { max: MSG_TEXT_MAX, count: text.length }), true);
    input.focus();
    return;
  }
  // Ek saath kai message queue ho sakte hain (sendMessage ki
  // 700ms queue sambhalegi) — offline me dusra message likhna
  // band nahi hoga. Double-tap par input khaali milta hai.
  const editingId = room.editingId;
  const editingMsg = editingId ? findRoomMessage(editingId) : null;
  let replyTo = room.replyTo;
  // Reply wala message beech me delete ho gaya ho to quote mat
  // bhejo — purana text naye message me zinda ho jayega.
  if (replyTo) {
    const src = findRoomMessage(replyTo.id);
    if (!src || src.deletedEveryone) {
      replyTo = null;
      if (room.convId === convId) { room.replyTo = null; drawContextBar(); }
      toast(t("Jis message ko reply kar rahe the wo delete ho gaya — bina reply ke bhej rahe hain."), true);
    }
  }
  const hadFocus = document.activeElement === input;
  input.value = "";
  fitAutoGrow(input, 168);
  room.syncSendMic?.();
  if (!editingId) {
    try { localStorage.removeItem(draftKey(convId)); } catch (_) {}
  }
  try {
    if (editingId) {
      const mentions = resolveMentions(text, conv.members || []);
      const before = new Set(editingMsg?.mentions || []);
      await updateDoc(doc(db, "conversations", convId, "messages", editingId),
        { text, edited: true, mentions, editedAt: serverTimestamp() });
      await notifyMentions(
        mentions.filter((uid) => !before.has(uid) && !isBlockedUid(uid)),
        "chat", [convId, editingId], text);
      if (editingMsg) {
        await cleanupMessageRefs(conv, editingMsg, { newText: text });
      }
      if (room?.convId === convId && room.editingId === editingId) {
        room.editingId = null;
        drawContextBar();
      }
      toast(t("Message edit ho gaya."));
    } else {
      await sendMessage(conv, { text, replyTo });
      if (room?.convId === convId && room.replyTo === replyTo) {
        room.replyTo = null;
        drawContextBar();
      }
    }
    clearTyping(convId);
  } catch (err) {
    // Fail par text wapas — lekin chat badal gayi ho to nayi chat
    // ke composer me purana text mat ghusao, draft me rakho.
    if (room?.convId === convId && input.isConnected && !input.value) {
      input.value = text;
      input.dispatchEvent(new Event("input"));
    } else if (!editingId) {
      try { localStorage.setItem(draftKey(convId), text); } catch (_) {}
    }
    toast(friendlyError(err), true);
  } finally {
    if (room?.convId === convId) room.syncSendMic?.();
    if (hadFocus && input.isConnected && room?.convId === convId) {
      input.focus({ preventScroll: true });
    }
  }
}

function pickChatFiles(accept, multiple = false, capture = "") {
  if (!isMediaConfigured) { toast(t(MEDIA_PENDING_MSG), true); return; }
  // Room yahin bandh lo: picker khula rehte chat badal jaye to
  // file usi chat me jayegi jahan se choose shuru kiya tha.
  const boundConvId = room?.convId;
  const boundReplyTo = room?.replyTo || null;
  const input = document.createElement("input");
  input.type = "file"; input.accept = accept; input.multiple = multiple;
  // Camera button: phone ka asal camera khulega (gallery nahi).
  if (capture) input.setAttribute("capture", capture);
  input.className = "hidden";
  document.body.appendChild(input);
  input.onchange = () => {
    const files = [...input.files];
    input.remove();
    if (files.length) {
      confirmAndSendFiles(files, { convId: boundConvId, replyTo: boundReplyTo });
    }
  };
  input.oncancel = () => input.remove();
  input.click();
}

function openAttachMenu(presetAccept = "") {
  if (presetAccept) { pickChatFiles(presetAccept, true); return; }
  const boundConvId = room?.convId;
  const boundReplyTo = room?.replyTo || null;
  const { root, close } = openModal(`
    <div class="modal-title">${esc(t("Kya bhejna hai?"))}</div>
    <div class="attach-grid">
      <button class="btn btn-ghost attach-tile" data-camera-pick>${icon("camera")} ${esc(t("Camera se photo lo"))}</button>
      <button class="btn btn-ghost attach-tile" data-pick="image/*" data-multiple="1">${icon("image")} ${esc(t("Photo"))}</button>
      <button class="btn btn-ghost attach-tile" data-pick="*" data-multiple="1">${icon("file")} ${esc(t("Document"))}</button>
      <button class="btn btn-ghost attach-tile" data-poll>${icon("poll")} ${esc(t("Poll"))}</button>
      <button class="btn btn-ghost attach-tile" data-voice>${icon("mic")} ${esc(t("Voice"))}</button>
    </div>
    ${isMediaConfigured ? `
    <p class="muted small" style="margin-top:14px;line-height:1.55">
      ${esc(t("Photo original quality me jayega — koi compression nahi."))}
      ${esc(t('Saamne wale ko preview ke saath "Original download karo" ka link milega.'))}
      ${esc(t("Limit: ek baar me max 3 photo, har photo 25 MB, document 25 MB. Video band hai."))}
    </p>` : `<div class="form-error" style="margin-top:14px">${esc(t(MEDIA_PENDING_MSG))}</div>`}
    <input type="file" data-file-input class="hidden" />`);
  const input = $("[data-file-input]", root);
  $("[data-camera-pick]", root).onclick = () => {
    close();
    pickChatFiles("image/*", false, "environment");
  };
  $$("[data-pick]", root).forEach((b) => {
    b.onclick = () => {
      if (!isMediaConfigured) { toast(t(MEDIA_PENDING_MSG), true); return; }
      input.accept = b.dataset.pick === "*" ? "" : b.dataset.pick;
      input.multiple = !!b.dataset.multiple;
      input.removeAttribute("capture");
      input.click();
    };
  });
  $("[data-poll]", root).onclick = () => { close(); openPollComposer(); };
  $("[data-voice]", root).onclick = () => { close(); startVoiceRecording(); };
  input.onchange = () => {
    const files = [...input.files];
    close();
    if (files.length) {
      confirmAndSendFiles(files, { convId: boundConvId, replyTo: boundReplyTo });
    }
  };
}

function confirmAndSendFiles(files, bound = {}) {
  // Send dabane tak upload server se connection taiyaar rakho —
  // pehla upload TLS handshake me samay nahi khoyega.
  if (!document.querySelector('link[data-cloudinary-preconnect]')) {
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = "https://api.cloudinary.com";
    link.dataset.cloudinaryPreconnect = "1";
    document.head.appendChild(link);
  }
  const convId = bound.convId || room?.convId;
  const conv = state.conversations.find((c) => c.id === convId)
    || (room?.convId === convId ? currentConv() : null);
  if (!conv) { toast(t("Ye chat nahi mili."), true); return; }
  // Ek galat file poora batch na giraye: sahi wali aage, galat
  // wali naam ke saath bata kar chhod do.
  const valid = [];
  const rejected = [];
  let photoCount = 0;
  for (const f of files) {
    try {
      const kind = validateFile(f);
      if (kind === "photo" && ++photoCount > 3) {
        throw new Error(t("Ek baar me zyada se zyada 3 photo choose karo."));
      }
      valid.push({ file: f, kind });
    } catch (err) { rejected.push(`${truncateFileName(f.name, 60)}: ${friendlyError(err)}`); }
  }
  if (!valid.length) {
    toast(rejected[0] || t("Koi file choose nahi hui."), true);
    return;
  }
  if (rejected.length) {
    toast(t("{count} file nahi jayegi: {names}", {
      count: rejected.length, names: rejected.join(" · ").slice(0, 220),
    }), true);
  }
  const previewUrls = [];
  const previews = valid.map(({ file, kind }) => {
    const url = URL.createObjectURL(file);
    previewUrls.push(url);
    if (kind === "photo") return `<img src="${url}" alt="" />`;
    return `<div class="file-chip" style="background:var(--surface-2)">${icon("file")}<span>${esc(truncateFileName(file.name, 80))}<br><span class="small muted">${esc(fmtSize(file.size))}</span></span></div>`;
  }).join("");
  const canViewOnce = valid.length === 1 && valid[0].kind === "photo";
  const { root, close } = openModal(`
    <div class="modal-title">${esc(valid.length > 1 ? t("{count} files bhejo", { count: valid.length }) : t("Bhejne se pehle dekho"))}</div>
    <div class="muted small" style="margin-bottom:8px">${esc(t("{name} ko jayega", { name: convTitle(conv) }))}</div>
    <div class="attach-preview-grid">${previews}</div>
    <div class="field" style="margin-top:14px"><label>${esc(t("Caption (optional)"))}</label>
      <input class="input" data-caption placeholder="${esc(t("Kuch likhna hai iske saath?"))}" /></div>
    ${canViewOnce ? `
    <div class="setting-row">${icon("eye")}
      <span class="grow"><b>${esc(t("Ek baar dekhne wala (view once)"))}</b><br>
      <span class="muted small">${esc(t("Saamne wala ek baar dekh payega, phir band ho jayega. Download link nahi milega. (Screenshot phir bhi liya ja sakta hai.)"))}</span></span>
      <label class="switch"><input type="checkbox" data-view-once /><span class="track"></span></label>
    </div>` : ""}
    <button class="btn btn-primary btn-block" data-send-files style="margin-top:10px">${esc(t("Original quality me bhejo"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`,
    { onClose: () => previewUrls.forEach((u) => URL.revokeObjectURL(u)) });
  bindMentionInput($("[data-caption]", root), {
    allowedUids: () => conv.members || [],
  });
  $("[data-send-files]", root).onclick = async (e) => {
    const caption = $("[data-caption]", root).value.trim();
    if (caption.length > MSG_TEXT_MAX) {
      toast(t(
        "Message bahut lamba hai — zyada se zyada {max} akshar bhej sakte ho. Ye {count} akshar ka hai, thoda chhota karke bhejo.",
        { max: MSG_TEXT_MAX, count: caption.length }), true);
      return;
    }
    const viewOnce = !!$("[data-view-once]", root)?.checked;
    e.target.disabled = true;
    close();
    await uploadAndSend(valid, caption, viewOnce,
      { conv, replyTo: bound.replyTo || null });
  };
}

// Screen wali chhoti preview (max 640px) background me banao —
// asal upload original file ka hi hota hai, quality nahi ghategi.
// Badi photo ka poora decode bubble ko jank karta tha.
async function makeLocalPreview(file) {
  if (!/^image\/(jpeg|webp)$/.test(file.type || "")
      || typeof createImageBitmap !== "function") return "";
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
    if (scale >= 1 && file.size < 350 * 1024) { bmp.close?.(); return ""; }
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.72));
    return blob ? URL.createObjectURL(blob) : "";
  } catch (_) { return ""; }
}

async function uploadAndSend(valid, caption, viewOnce = false, bound = {}) {
  // Room binding: upload ke beech chat badal jaye to message usi
  // chat me jayega jahan se bhejna shuru kiya tha.
  const conv = bound.conv || currentConv();
  if (!conv) return;
  const convId = conv.id;
  const replyTo = bound.replyTo || null;
  const holderFor = () => (room?.convId === convId
    ? $("[data-upload]", $("#chat-room")) : null);
  const totalBytes = valid.reduce((sum, v) => sum + v.file.size, 0) || 1;
  const loaded = valid.map(() => 0);
  const abort = new AbortController();
  let cancelled = false;

  // v3.0.5: Send dabate hi har photo/file ka bubble turant chat
  // me dikhega (local preview + % badge). Upload background me
  // parallel chalega; jiski upload pehle khatm, uska message
  // pehle jayega — sabke khatm hone ka intezaar nahi.
  const pendings = valid.map(({ file, kind }, i) => {
    const objectUrl = kind === "photo" ? URL.createObjectURL(file) : "";
    const msg = {
      id: newMsgId(), senderId: state.user.uid,
      text: i === 0 ? caption : "", type: kind,
      mediaUrl: objectUrl, fileName: file.name, fileSize: file.size,
      viewOnce: viewOnce && valid.length === 1, viewedBy: [],
      replyTo: i === 0 ? replyTo : null, reactions: {}, edited: false,
      deletedFor: [], deletedEveryone: false,
      readBy: [state.user.uid], createdAt: null,
      _pending: true, _localPending: true, _uploadPct: 0,
      _objectUrl: objectUrl, _previewUrl: "",
    };
    addLocalPending(convId, msg);
    return msg;
  });
  if (room?.convId === convId) renderMessages();
  // Compressed preview parallel me; taiyaar hote hi bubble ki
  // photo halki wali se badal do (upload par koi asar nahi).
  pendings.forEach((msg, i) => {
    if (msg.type !== "photo") return;
    const idle = window.requestIdleCallback
      || ((fn) => setTimeout(fn, 60));
    idle(async () => {
      const url = await makeLocalPreview(valid[i].file);
      if (!url || msg._sent) { if (url) URL.revokeObjectURL(url); return; }
      msg._previewUrl = url;
      msg.mediaUrl = url;
      const img = document.querySelector(
        `#msg-${CSS.escape(msg.id)} img.msg-media`);
      if (img) img.src = url;
    });
  });

  const drawProgress = () => {
    const holder = holderFor();
    if (!holder) return;
    const pct = Math.min(100, Math.round(
      loaded.reduce((a, b) => a + b, 0) / totalBytes * 100));
    const existingBar = holder.querySelector("[data-upload-bar]");
    if (existingBar) {
      const labelEl = existingBar.querySelector("[data-upload-label]");
      if (labelEl) labelEl.textContent =
        `${t("Bhej raha hai…")} ${pct}%`;
      const prog = existingBar.querySelector("[data-progress]");
      if (prog) prog.style.width = `${pct}%`;
      return;
    }
    holder.innerHTML = `<div class="upload-bar upload-bar-cancellable" data-upload-bar>
      <span data-upload-label>${esc(t("Bhej raha hai…"))} ${pct}%</span>
      <button type="button" class="btn btn-ghost btn-sm" data-upload-cancel>${esc(t("Cancel"))}</button>
      <div class="progress"><div data-progress style="width:${pct}%"></div></div></div>`;
    const cancelBtn = $("[data-upload-cancel]", holder);
    if (cancelBtn) {
      cancelBtn.onclick = () => { cancelled = true; abort.abort(); };
    }
  };

  let sentCount = 0;
  let sendError = null;
  const failures = [];
  try {
    drawProgress();
    let next = 0;
    const worker = async () => {
      while (next < valid.length && !cancelled) {
        const i = next++;
        const { file, kind } = valid[i];
        const msg = pendings[i];
        let uploaded = false;
        try {
          const up = await uploadMedia(file, {
            kind, folder: "yari/chat", signal: abort.signal,
            onProgress: (pct) => {
              loaded[i] = file.size * pct / 100;
              msg._uploadPct = pct;
              const badge = document.querySelector(
                `#msg-${CSS.escape(msg.id)} [data-upload-pct]`);
              if (badge) badge.textContent = `${Math.round(pct)}%`;
              drawProgress();
            },
          });
          loaded[i] = file.size;
          uploaded = true;
          msg._uploadPct = 100;
          if (cancelled) { dropLocalPending(convId, msg.id); continue; }
          // Upload khatm = message turant (baaki files ka
          // intezaar nahi). Id wahi hai jo bubble ki hai.
          await sendMessage(conv, {
            msgId: msg.id,
            text: i === 0 ? caption : "", type: kind, mediaUrl: up.url,
            mediaPublicId: up.publicId, mediaResourceType: up.resourceType,
            mediaFormat: up.format, duration: up.duration || 0,
            fileName: up.fileName, fileSize: up.bytes,
            viewOnce: viewOnce && valid.length === 1,
            replyTo: i === 0 ? replyTo : null,
          });
          msg._sent = true;
          sentCount += 1;
          // Asal message snapshot me aa chuka ho to pending saaf;
          // na aaya ho to bubble wahi rahega, snapshot aate hi
          // mergeBranches use hata dega — beech me gayab nahi hoga.
          if (room?.convId === convId
              && room.messages.some((m) => m.id === msg.id)) {
            dropLocalPending(convId, msg.id);
          }
        } catch (err) {
          dropLocalPending(convId, msg.id);
          if (err?.code === "aborted") continue;
          // Bhejne ki galti aur upload ki galti alag batao.
          if (uploaded) sendError = sendError || err;
          else failures.push(err);
        }
        drawProgress();
        if (room?.convId === convId) renderMessages();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(3, valid.length) }, worker));
    if (room?.convId === convId && room.replyTo === replyTo) {
      room.replyTo = null;
      drawContextBar();
    }
    if (sendError) {
      toast(sentCount > 0
        ? t("{sent} file bhej di, baaki nahi gayi. Dobara sirf baaki bhejo — bheji hui dobara mat bhejo.",
            { sent: sentCount })
        : friendlyError(sendError), true);
      return;
    }
    if (cancelled) {
      toast(sentCount
        ? t("{sent} file bhej di, baaki cancel kar di.", { sent: sentCount })
        : t("Upload cancel kar diya — kuch nahi bheja gaya."), !!sentCount);
      return;
    }
    if (failures.length) {
      toast(sentCount
        ? t("{sent} file bhej di, {failed} upload nahi hui. Dobara sirf wahi bhejo.",
            { sent: sentCount, failed: failures.length })
        : friendlyError(failures[0]), true);
      return;
    }
    toast(t("Bhej diya — original quality me!"));
  } catch (err) {
    toast(friendlyError(err), true);
  } finally {
    const holder = holderFor();
    if (holder) holder.innerHTML = "";
    if (room?.convId === convId) renderMessages();
  }
}

// ---------- Voice message ----------

let recorder = null;

// Chat band/switch par recording cancel: mic stream turant band,
// aadhi voice kahin nahi jayegi.
function cancelVoiceRecording() {
  if (!recorder) return;
  const rec = recorder;
  rec.cancelled = true;
  clearInterval(rec.timer);
  stopRecWave(rec);
  try {
    if (rec.rec.state !== "inactive") rec.rec.stop();
  } catch (_) {}
  rec.stream?.getTracks().forEach((tr) => tr.stop());
  if (recorder === rec) recorder = null;
}

export async function startVoiceRecording() {
  if (!room || recorder) return;
  if (!isMediaConfigured) { toast(t(MEDIA_PENDING_MSG), true); return; }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    toast(t("Is browser me voice record nahi ho sakta. Chrome me khol kar try karo."), true);
    return;
  }
  // Room yahin bandh lo — permission prompt ke beech chat badal
  // jaye to recording shuru hi nahi hogi.
  const boundConvId = room.convId;
  const boundReplyTo = room.replyTo || null;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (_) {
    toast(t("Mic ki permission nahi mili. Browser settings me mic allow karo, phir try karo."), true);
    return;
  }
  if (room?.convId !== boundConvId || recorder) {
    stream.getTracks().forEach((tr) => tr.stop());
    return;
  }
  const chunks = [];
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]
    .find((mt) => MediaRecorder.isTypeSupported(mt)) || "";
  let rec;
  try {
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch (_) {
    stream.getTracks().forEach((tr) => tr.stop());
    toast(t("Is browser me voice record nahi ho sakta. Chrome me khol kar try karo."), true);
    return;
  }
  const startedAt = Date.now();
  const session = {
    rec, stream, chunks, startedAt, cancelled: false,
    convId: boundConvId, replyTo: boundReplyTo, timer: null,
    audioCtx: null, analyser: null, waveRaf: null,
  };
  recorder = session;
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onerror = () => {
    session.cancelled = true;
    stopRecWave(session);
    stream.getTracks().forEach((tr) => tr.stop());
  };
  rec.onstop = async () => {
    clearInterval(session.timer);
    stopRecWave(session);
    stream.getTracks().forEach((tr) => tr.stop());
    if (recorder === session) recorder = null;
    if (room?.convId === boundConvId) closeRecordingUI();
    if (session.cancelled) return;
    const duration = Math.round((Date.now() - startedAt) / 1000);
    if (duration < 1 || !chunks.length) {
      toast(t("Voice bahut chhoti thi, dobara bolo."), true);
      return;
    }
    const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
    const file = new File(chunks, `voice-${Date.now()}.${ext}`,
      { type: mime || "audio/webm" });
    // Bhejna usi chat me jahan record shuru kiya tha — upload ke
    // beech chat badal bhi jaye to galat chat me nahi jayegi,
    // progress bhi sirf usi chat me dikhega.
    const conv = state.conversations.find((c) => c.id === boundConvId)
      || (room?.convId === boundConvId ? currentConv() : null);
    if (!conv) {
      toast(t("Ye chat nahi mili."), true);
      return;
    }
    const holderFor = () => (room?.convId === boundConvId
      ? $("[data-upload]", $("#chat-room")) : null);
    try {
      validateFile(file, "voice");
      const holder = holderFor();
      if (holder) holder.innerHTML = `<div class="upload-bar">${esc(t("Voice message bhej rahe hain…"))}
        <div class="progress"><div data-progress style="width:0%"></div></div></div>`;
      const up = await uploadMedia(file, {
        kind: "voice", folder: "yari/voice",
        onProgress: (pct) => {
          const bar = holderFor()?.querySelector("[data-progress]");
          if (bar) bar.style.width = pct + "%";
        },
      });
      await sendMessage(conv, {
        type: "voice", mediaUrl: up.url, mediaPublicId: up.publicId,
        mediaResourceType: up.resourceType, mediaFormat: up.format,
        duration: up.duration || duration,
        fileName: up.fileName, fileSize: up.bytes,
        replyTo: boundReplyTo,
      });
      if (room?.convId === boundConvId && room.replyTo === boundReplyTo) {
        room.replyTo = null;
        drawContextBar();
      }
      const doneHolder = holderFor();
      if (doneHolder) doneHolder.innerHTML = "";
      toast(t("Voice message bhej diya!"));
    } catch (err) {
      toast(friendlyError(err), true);
      const holder = holderFor();
      if (holder) holder.innerHTML = "";
    }
  };
  try {
    rec.start();
  } catch (_) {
    if (recorder === session) recorder = null;
    stream.getTracks().forEach((tr) => tr.stop());
    toast(t("Voice record shuru nahi ho paya. Dobara try karo."), true);
    return;
  }
  openRecordingUI(session);
}

// Live wave (v2.9.0): mic ki asal awaaz AnalyserNode se naap kar
// bars upar-neeche hote hain — bolne par wave hile, chup rehne
// par shaant. AudioContext na mile/fail ho to CSS pulse fallback,
// recording kabhi iski wajah se nahi rukegi.
function startRecWave(session, waveEl) {
  if (!waveEl) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error("no AudioContext");
    const ctx = new AC();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    ctx.createMediaStreamSource(session.stream).connect(analyser);
    session.audioCtx = ctx;
    session.analyser = analyser;
    ctx.resume?.().catch(() => {});
    const bars = [...waveEl.children];
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (recorder !== session || !waveEl.isConnected) return;
      analyser.getByteFrequencyData(data);
      bars.forEach((bar, i) => {
        // Awaaz wali range (neeche ke bins) ko bars par phailao;
        // upar ke bins me awaaz kam hoti hai, unhe chhod do.
        const bin = 2 + Math.floor(Math.pow(i / bars.length, 1.35) * 58);
        const v = data[Math.min(bin, data.length - 1)] / 255;
        const level = Math.max(0.1, Math.min(1, Math.pow(v, 1.25) * 1.4));
        bar.style.transform = `scaleY(${level.toFixed(3)})`;
      });
      session.waveRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch (_) {
    waveEl.classList.add("no-analyser");
  }
}
function stopRecWave(session) {
  if (!session) return;
  if (session.waveRaf) cancelAnimationFrame(session.waveRaf);
  session.waveRaf = null;
  session.analyser = null;
  if (session.audioCtx) {
    session.audioCtx.close().catch(() => {});
    session.audioCtx = null;
  }
}

function openRecordingUI(session) {
  const holder = $("[data-context-bar]", $("#chat-room"));
  if (!holder) return;
  const bars = Array.from({ length: 24 }, (_, i) =>
    `<span class="rec-wave-bar" style="--i:${i}"></span>`).join("");
  holder.innerHTML = `<div class="recording-bar" role="status"
      aria-label="${esc(t("Voice record ho raha hai — awaaz ke saath wave hilegi"))}">
    <span class="rec-dot" aria-hidden="true"></span>
    <span class="rec-time" data-rec-time>0:00</span>
    <span class="rec-wave" data-rec-wave aria-hidden="true">${bars}</span>
    <button class="btn btn-ghost btn-sm" data-rec-cancel>${esc(t("Cancel"))}</button>
    <button class="btn btn-primary btn-sm" data-rec-send>${esc(t("Bhejo"))}</button>
  </div>`;
  startRecWave(session, $("[data-rec-wave]", holder));
  const timeEl = $("[data-rec-time]", holder);
  session.timer = setInterval(() => {
    if (recorder !== session) { clearInterval(session.timer); return; }
    const sec = Math.floor((Date.now() - session.startedAt) / 1000);
    if (timeEl?.isConnected) timeEl.textContent = fmtDuration(sec);
    if (sec >= 300) {
      clearInterval(session.timer);
      try { session.rec.stop(); } catch (_) {}
    }
  }, 500);
  $("[data-rec-cancel]", holder).onclick = () => cancelVoiceRecording();
  $("[data-rec-send]", holder).onclick = () => {
    try { session.rec.stop(); } catch (_) {}
  };
}
function closeRecordingUI() {
  const holder = $("[data-context-bar]", $("#chat-room"));
  if (holder) holder.innerHTML = "";
  drawContextBar();
}

// ---------- Poll ----------

export function openPollComposer() {
  const boundConvId = room?.convId;
  const boundReplyTo = room?.replyTo || null;
  const { root, close } = openModal(`
    <div class="modal-title">${icon("poll")} ${esc(t("Poll banao"))}</div>
    <div class="field"><label>${esc(t("Sawaal"))}</label>
      <input class="input" data-poll-q maxlength="200" placeholder="${esc(t("Jaise: Kal movie chalein?"))}" /></div>
    <div data-poll-options>
      <div class="field"><label>${esc(t("Option {count}", { count: 1 }))}</label><input class="input" data-poll-opt maxlength="80" placeholder="${esc(t("Haan"))}" /></div>
      <div class="field"><label>${esc(t("Option {count}", { count: 2 }))}</label><input class="input" data-poll-opt maxlength="80" placeholder="${esc(t("Nahi"))}" /></div>
    </div>
    <button class="btn btn-ghost btn-block" data-poll-add>${esc(t("+ Aur option jodo"))}</button>
    <div data-poll-error></div>
    <button class="btn btn-primary btn-block" data-poll-send style="margin-top:12px">${esc(t("Poll bhejo"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`);
  bindMentionInput($("[data-poll-q]", root), {
    allowedUids: () => currentConv()?.members || [],
  });
  $("[data-poll-add]", root).onclick = () => {
    const holder = $("[data-poll-options]", root);
    const n = holder.querySelectorAll("[data-poll-opt]").length + 1;
    if (n > 6) { toast(t("Zyada se zyada 6 options."), true); return; }
    const div = document.createElement("div");
    div.className = "field";
    div.innerHTML = `<label>${esc(t("Option {count}", { count: n }))}</label><input class="input" data-poll-opt maxlength="80" />`;
    holder.appendChild(div);
  };
  $("[data-poll-send]", root).onclick = async (e) => {
    const question = $("[data-poll-q]", root).value.trim();
    const options = $$("[data-poll-opt]", root).map((i) => i.value.trim()).filter(Boolean);
    const errBox = $("[data-poll-error]", root);
    if (!question) { errBox.innerHTML = `<div class="form-error">${esc(t("Sawaal likho."))}</div>`; return; }
    if (options.length < 2) { errBox.innerHTML = `<div class="form-error">${esc(t("Kam se kam 2 options likho."))}</div>`; return; }
    e.target.disabled = true;
    try {
      const conv = state.conversations.find((c) => c.id === boundConvId)
        || (room?.convId === boundConvId ? currentConv() : null);
      if (!conv) throw new Error(t("Ye chat nahi mili."));
      await sendMessage(conv, {
        type: "poll",
        poll: { question, options, votes: {} },
        replyTo: boundReplyTo,
      });
      if (room?.convId === boundConvId && room.replyTo === boundReplyTo) {
        room.replyTo = null;
        drawContextBar();
      }
      close();
      toast(t("Poll bhej diya!"));
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}

async function votePoll(messageId, optionIndex) {
  const conv = currentConv();
  const m = findRoomMessage(messageId);
  if (!conv || !m?.poll || m.deletedEveryone) return;
  const mine = m.poll.votes?.[state.user.uid];
  try {
    await updateDoc(doc(db, "conversations", conv.id, "messages", messageId),
      { [`poll.votes.${state.user.uid}`]:
          mine === optionIndex ? deleteField() : optionIndex });
  } catch (err) { toast(friendlyError(err), true); }
}

// ---------- View once ----------

const viewOnceOpening = new Set();
async function openViewOnce(messageId) {
  const conv = currentConv();
  const m = findRoomMessage(messageId);
  if (!conv || !m || viewOnceOpening.has(messageId)) return;
  if (m.type === "video") { toast(t("Video band hai"), true); return; }
  if ((m.viewedBy || []).includes(state.user.uid)) {
    toast(t("Photo/video dekha ja chuka hai — ek baar wala tha, ab nahi khulega."), true);
    return;
  }
  viewOnceOpening.add(messageId);
  try {
    // Pehle media load karke pakka karo, PHIR "dekha" mark karo.
    // Load fail ho to view barbaad nahi hoga — dobara try sakte ho.
    toast(t("Load ho raha hai…"));
    await preloadViewOnceMedia(m);
    await updateDoc(doc(db, "conversations", conv.id, "messages", messageId),
      { viewedBy: arrayUnion(state.user.uid) });
  } catch (err) {
    toast(err?.code === "view-once-load"
      ? t("Media load nahi hua — aapka ek baar wala view abhi bacha hai. Internet check karke dobara tap karo.")
      : friendlyError(err), true);
    return;
  } finally {
    viewOnceOpening.delete(messageId);
  }
  const root = $("#modal-root");
  root.innerHTML = `
    <div class="viewer view-once-viewer">
      <div class="viewer-head">
        <button class="icon-btn" data-close aria-label="${esc(t("Band karo"))}">${icon("back")}</button>
        <div class="grow"><b>${esc(t("Ek baar wala photo"))}</b>
          <div class="small" style="opacity:.8">${esc(t("Band karte hi ye dobara nahi khulega"))}</div>
          <div class="small" style="opacity:.8">${esc(t("Sach ye hai: screenshot ya screen recording roki nahi ja sakti. View once sirf app me dobara khulna rokta hai."))}</div></div>
      </div>
      <div class="viewer-body">
        <img src="${esc(previewUrl(m.mediaUrl, 1080))}" alt="${esc(t("Photo"))}" />
      </div>
      ${m.text ? `<div class="story-caption">${richTextHTML(m.text, m.mentions)}</div>` : ""}
    </div>`;
  const closeViewOnce = registerModalLayer(() => {
    root.innerHTML = "";
    renderMessages();
  });
  $("[data-close]", root).onclick = closeViewOnce;
}

function preloadViewOnceMedia(m) {
  return new Promise((resolve, reject) => {
    const fail = () => {
      const err = new Error("view-once load fail");
      err.code = "view-once-load";
      reject(err);
    };
    const timer = setTimeout(fail, 25000);
    const done = () => { clearTimeout(timer); resolve(); };
    const img = new Image();
    img.onload = done;
    img.onerror = fail;
    img.src = previewUrl(m.mediaUrl, 1080);
  });
}

// ---------- Forward ----------

export function openForwardPicker(message, extraMessages = []) {
  const allMsgs = [message, ...extraMessages]
    .filter((m) => m && !m.viewOnce && !m.deletedEveryone && m.type !== "video");
  if (!allMsgs.length) {
    toast(t("Ek baar wala media forward nahi ho sakta."), true);
    return;
  }
  if (allMsgs.length < 1 + extraMessages.length) {
    toast(t("Ek baar wala/delete message forward nahi hoga, baaki bhej rahe hain."), true);
  }
  const targets = [...state.conversations]
    .filter((c) => !isBlockedDM(c))
    .sort((a, b) => toMillis(b.lastMessageAt) - toMillis(a.lastMessageAt));
  if (!targets.length) { toast(t("Forward karne ke liye koi chat nahi hai."), true); return; }
  const { root, close } = openModal(`
    <div class="modal-title">${icon("forward")} ${esc(t("Kise forward karun?"))}</div>
    <input class="input" data-forward-search type="search" placeholder="${esc(t("Chat search karo…"))}" style="margin-bottom:10px" />
    <div class="list">
      ${targets.map((c) => `
        <button class="list-row" data-forward-to="${esc(c.id)}">
          ${convAvatar(c, "sm")}
          <span class="grow"><b>${esc(convTitle(c))}</b>
            <br><span class="muted small">${esc(c.type === "group" ? t("Group") : t("Private chat"))}</span></span>
          <span class="muted">${esc(t("Bhejo"))}</span>
        </button>`).join("")}
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${esc(t("Cancel"))}</button>`);
  $("[data-forward-search]", root).oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$("[data-forward-to]", root).forEach((b) => {
      b.classList.toggle("hidden", !!q && !b.textContent.toLowerCase().includes(q));
    });
  };
  // Aadha forward fail ho to dobara tap par bheje hue dobara
  // nahi jayenge (per-chat yaad rakho kya ja chuka).
  const sentByConv = new Map();
  $$("[data-forward-to]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    const conv = state.conversations.find((c) => c.id === b.dataset.forwardTo);
    if (!conv) { b.disabled = false; return; }
    if (!sentByConv.has(conv.id)) sentByConv.set(conv.id, new Set());
    const sent = sentByConv.get(conv.id);
    try {
      for (const msg of allMsgs) {
        if (sent.has(msg.id)) continue;
        await sendMessage(conv, {
          text: msg.text || "", type: msg.type || "text",
          mediaUrl: msg.mediaUrl || "",
          fileName: truncateFileName(msg.fileName || ""),
          fileSize: msg.fileSize || 0,
          mediaPublicId: msg.mediaPublicId || "",
          mediaResourceType: msg.mediaResourceType || "",
          mediaFormat: msg.mediaFormat || "",
          duration: msg.duration || 0,
          poll: msg.type === "poll" && msg.poll
            ? { question: msg.poll.question, options: msg.poll.options, votes: {} }
            : null,
          forwarded: true,
        });
        sent.add(msg.id);
      }
      toast(t('"{name}" ko forward kar diya.', { name: convTitle(conv) }));
      close();
    } catch (err) {
      toast(sent.size
        ? t("{sent} message forward ho gaya, baaki nahi gaya. Dobara tap karo — bheja hua dobara nahi jayega.", { sent: sent.size })
        : friendlyError(err), true);
      b.disabled = false;
    }
  });
}

// ---------- Group invite code ----------

// Invite code crypto-random (Math.random guess ho sakta tha).
const inviteCodeGen = () => {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return [...buf].map((n) => chars[n % chars.length]).join("");
};

const isGroupAdmin = (conv) =>
  (conv.admins || []).includes(state.user.uid);

export async function ensureInviteCode(conv) {
  // Invite sirf group admin ko dikhta/banta hai (rules bhi yahi
  // kehte hain; UI me button bhi sirf admin ko hai).
  if (!isGroupAdmin(conv)) {
    throw new Error(t("Invite link sirf group admin bana sakta hai."));
  }
  if (conv.inviteCode) {
    // Purana code (expiry/max-use se pehle ka) ya expire/full ho
    // chuka code join par fail hoga — pehle check karke naya
    // bana do, taaki admin purana link baant-ta na rahe.
    try {
      const snap = await getDoc(doc(db, "inviteCodes", conv.inviteCode));
      const d = snap.exists() ? snap.data() : null;
      const exp = toMillis(d?.expiresAt);
      if (d && exp > Date.now()
          && Number(d.uses || 0) < Number(d.maxUses || 0)) {
        return conv.inviteCode;
      }
    } catch (_) { /* check na ho paye to naya code hi surakshit hai */ }
  }
  return regenerateInviteCode(conv);
}

// Naya code: purana invite doc delete (purana link/code band),
// naya banao. Rules: invite doc sirf banane wala ya admin delete
// kar sakta hai — dusre admin ke banaye code par delete fail ho
// sakta hai, tab bhi naya code kaam karega aur purana group se
// juda nahi rahega... sach ye hai ki purana doc bacha to purane
// code se join rules se ho sakta hai, isliye fail par batao.
export async function regenerateInviteCode(conv) {
  if (!isGroupAdmin(conv)) {
    throw new Error(t("Invite link sirf group admin bana sakta hai."));
  }
  const old = conv.inviteCode || "";
  const code = inviteCodeGen();
  await setDoc(doc(db, "inviteCodes", code), {
    convId: conv.id, groupName: conv.name || "Group",
    createdBy: state.user.uid, createdAt: serverTimestamp(),
    // 7 din ki expiry (rules ki seema), zyada se zyada 50 join.
    // 1 minute kam rakha hai taaki client ki ghadi aage ho to
    // rules "7 din se zyada" keh kar code hi na rok dein.
    expiresAt: Timestamp.fromMillis(Date.now() + 7 * DAY_MS - 60 * 1000),
    maxUses: 50, uses: 0,
  });
  await updateDoc(doc(db, "conversations", conv.id), { inviteCode: code });
  if (old && old !== code) {
    try { await deleteDoc(doc(db, "inviteCodes", old)); }
    catch (_) {
      toast(t("Naya code ban gaya, lekin purana code band nahi ho paya (wo kisi aur admin ne banaya tha)."), true);
    }
  }
  return code;
}

export async function disableInviteCode(conv) {
  if (!isGroupAdmin(conv)) {
    throw new Error(t("Invite link sirf group admin bana sakta hai."));
  }
  const old = conv.inviteCode || "";
  await updateDoc(doc(db, "conversations", conv.id), { inviteCode: "" });
  if (old) {
    try { await deleteDoc(doc(db, "inviteCodes", old)); }
    catch (_) {
      toast(t("Invite band kar diya, lekin purana code doc delete nahi ho paya (wo kisi aur admin ne banaya tha)."), true);
    }
  }
}

export async function joinGroupByCode(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code) throw new Error(t("Invite code likho."));
  const snap = await getDoc(doc(db, "inviteCodes", code));
  if (!snap.exists()) throw new Error(t("Ye invite code galat hai ya band ho chuka hai."));
  const { convId, groupName } = snap.data();
  const convSnap = await getDoc(doc(db, "conversations", convId)).catch(() => null);
  if (convSnap?.exists() && (convSnap.data().members || []).includes(state.user.uid)) {
    return { convId, groupName, already: true };
  }
  // Purana code (expiry field hi nahi) ya expire/full: rules join
  // rok denge — permission-denied ki jagah saaf wajah batao.
  const invite = snap.data();
  if (!invite.expiresAt || toMillis(invite.expiresAt) <= Date.now()) {
    throw new Error(t("Ye invite code expire ho gaya hai. Group admin se naya code mango."));
  }
  if (Number(invite.uses || 0) >= Number(invite.maxUses || 0)) {
    throw new Error(t("Is invite code se join karne ki limit puri ho gayi hai. Group admin se naya code mango."));
  }
  // Join ek hi batch me (v2.3.0 rules): conv me khud judna +
  // lastJoinCode, invite ka uses +1, aur private rlJoinAt
  // (10 second me ek join). Teeno me se ek bhi alag write hua
  // to rules poora join rok denge.
  const batch = writeBatch(db);
  batch.update(doc(db, "conversations", convId), {
    members: arrayUnion(state.user.uid),
    lastJoinCode: code,
  });
  batch.update(doc(db, "inviteCodes", code), { uses: increment(1) });
  batch.set(privateStateRef(state.user.uid),
    { rlJoinAt: serverTimestamp() }, { merge: true });
  await batch.commit();
  await postSystemMessage(convId, "{name} group me jud gaya",
    { name: state.profile?.name || "Dost" });
  return { convId, groupName, already: false };
}

export function openJoinGroup(prefill = "") {
  const { root, close } = openModal(`
    <div class="modal-title">${icon("link")} ${esc(t("Invite code se group join karo"))}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${esc(t("Group admin se mila 12-akshar wala code yahan likho, ya invite link kholo — link se code khud bhar jayega."))}
    </p>
    <div class="field"><label>${esc(t("Invite code"))}</label>
      <input class="input mono" data-join-code maxlength="12" autocapitalize="characters"
        placeholder="${esc(t("Jaise: K7QX2MNP4RST"))}" value="${esc(prefill)}" /></div>
    <div data-join-error></div>
    <button class="btn btn-primary btn-block" data-join-btn>${esc(t("Group join karo"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`);
  $("[data-join-btn]", root).onclick = async (e) => {
    e.target.disabled = true;
    try {
      const res = await joinGroupByCode($("[data-join-code]", root).value);
      close();
      toast(res.already
        ? t('Aap pehle se "{name}" me ho.', { name: res.groupName })
        : t('"{name}" group join ho gaya!', { name: res.groupName }));
      state.openChat(res.convId);
    } catch (err) {
      $("[data-join-error]", root).innerHTML =
        `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}

// ---------- Chat info (DM + group management) ----------

const DISAPPEAR_OPTIONS = [
  { sec: 24 * 3600, label: "24 ghante baad gayab" },
  { sec: 7 * 24 * 3600, label: "7 din baad gayab" },
];

function disappearRowHTML(conv) {
  const current = DISAPPEAR_OPTIONS.find((o) => o.sec === ((conv.disappearAfterSec || 0) >= 604800 ? 604800 : 86400));
  return `<button class="setting-row" data-act="disappear">${icon("timer")}
    <span class="grow"><b>${esc(t("Gayab hone wale messages"))}</b><br>
    <span class="muted small">${esc(t("Abhi: {label} — naye messages par lagega",
      { label: current ? t(current.label) : t("Band") }))}</span></span></button>`;
}

function openDisappearPicker(conv, closeInfo) {
  const { root, close } = openModal(`
    <div class="modal-title">${icon("timer")} ${esc(t("Gayab hone wale messages"))}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${esc(t("Timer on karne ke baad bheje gaye naye messages chune hue time ke baad is chat se gayab ho jayenge (dono taraf se). Purane messages par asar nahi hoga."))}
    </p>
    ${DISAPPEAR_OPTIONS.map((o) => `
      <button class="setting-row" data-disappear="${o.sec}">
        <span class="grow"><b>${esc(t(o.label))}</b></span>
        ${((conv.disappearAfterSec || 0) >= 604800 ? 604800 : 86400) === o.sec ? "<b>✓</b>" : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${esc(t("Cancel"))}</button>`);
  $$("[data-disappear]", root).forEach((b) => b.onclick = async () => {
    try {
      await updateDoc(doc(db, "conversations", conv.id),
        { disappearAfterSec: Number(b.dataset.disappear) });
      toast(t("Setting save ho gayi."));
      close(); closeInfo?.();
    } catch (err) { toast(friendlyError(err), true); }
  });
}

const retentionLabel = (days) => days === 1
  ? t("24 ghante") : t("{count} din", { count: days });

function retentionRowHTML(conv) {
  const days = retentionDaysOf(conv);
  const canEdit = conv.type !== "group"
    || (conv.admins || []).includes(state.user.uid);
  return `<button class="setting-row" data-act="retention">${icon("timer")}
    <span class="grow"><b>${esc(t("Messages kitne din rahenge"))}</b><br>
    <span class="muted small">${esc(t("Abhi: {label} — uske baad purane messages auto-delete (starred/pinned bachega)",
      { label: retentionLabel(days) }))}${canEdit ? "" : ` · ${esc(t("Group admin hi badal sakta hai"))}`}</span></span></button>`;
}

function openRetentionPicker(conv, closeInfo) {
  const current = retentionDaysOf(conv);
  const { root, close } = openModal(`
    <div class="modal-title">${icon("timer")} ${esc(t("Messages kitne din rahenge"))}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${esc(t("Chune hue time ke baad purane messages is chat se auto-delete ho jayenge (dono taraf se), taaki app halka aur tez rahe. Starred/pinned messages kabhi delete nahi honge. Time ghataane par purane messages ko 24 ghante ki mohlat milegi — tab tak PDF download kar sakte ho."))}
    </p>
    ${RETENTION_DAYS.map((d) => `
      <button class="setting-row" data-retention="${d}">
        <span class="grow"><b>${esc(retentionLabel(d))}</b></span>
        ${d === current ? "<b>✓</b>" : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${esc(t("Cancel"))}</button>`);
  $$("[data-retention]", root).forEach((b) => b.onclick = async () => {
    try {
      await updateDoc(doc(db, "conversations", conv.id), {
        retentionDays: Number(b.dataset.retention),
        // Rules: retention badle to retentionChangedAt server
        // time hi hoga (client ki ghadi se backdate nahi hoga).
        retentionChangedAt: serverTimestamp(),
      });
      toast(t("Setting save ho gayi."));
      close(); closeInfo?.();
      renderMessages();
    } catch (err) { toast(friendlyError(err), true); }
  });
}

function commonInfoRowsHTML(conv) {
  return `
    ${retentionRowHTML(conv)}
    <button class="setting-row" data-act="export-pdf">${icon("download")}<span class="grow"><b>${esc(t("Chat PDF download karo"))}</b><br><span class="muted small">${esc(t("Load hue messages ek PDF file me save karo — purane ke liye pehle chat me Purane messages dekho dabao"))}</span></span></button>
    ${disappearRowHTML(conv)}
    <button class="setting-row" data-act="wallpaper">${icon("image")}<span class="grow"><b>${esc(t("Chat wallpaper badlo"))}</b><br><span class="muted small">${esc(state.profile?.verified === true ? t("Apni gallery photo bhi laga sakte ho (blue tick)") : t("Gallery photo sirf blue tick walon ke liye hai"))}</span></span></button>
    ${state.profile?.verified === true ? `<div class="setting-row">${icon("sun")}<span class="grow"><b>${esc(t("Wallpaper brightness"))}</b><br>
      <input type="range" min="40" max="150" step="5" value="${getSettings().appearance?.wallpaperBrightness || 100}" data-wallpaper-brightness style="width:100%" aria-label="${esc(t("Wallpaper brightness"))}" /></span></div>` : ""}
    <button class="setting-row" data-act="starred">${icon("star")}<span class="grow">${esc(t("Starred messages dekho"))}</span></button>
    <button class="setting-row" data-act="clear-chat">${icon("trash")}<span class="grow">${esc(t("Chat saaf karo (sirf mere liye)"))}</span></button>`;
}

function bindCommonInfoRows(root, conv, close) {
  const on = (act, fn) => {
    const b = root.querySelector(`[data-act="${act}"]`);
    if (b) b.onclick = fn;
  };
  on("disappear", () => openDisappearPicker(conv, close));
  on("retention", () => {
    const canEdit = conv.type !== "group"
      || (conv.admins || []).includes(state.user.uid);
    if (!canEdit) {
      toast(t("Group me ye setting sirf group admin badal sakta hai."));
      return;
    }
    openRetentionPicker(conv, close);
  });
  on("export-pdf", () => { close(); exportChatPDF(conv, room?.messages || []); });
  on("wallpaper", () => {
    close();
    openWallpaperPicker({
      uid: state.user.uid, getSettings, updateSettings,
      refresh: () => state.refresh(),
    });
  });
  const bright = root.querySelector("[data-wallpaper-brightness]");
  if (bright) {
    let brightTimer = null;
    bright.oninput = () => {
      document.documentElement.style.setProperty("--wallpaper-brightness", String(Number(bright.value) / 100));
      clearTimeout(brightTimer);
      brightTimer = setTimeout(() => {
        updateSettings(state.user.uid,
          { appearance: { wallpaperBrightness: Number(bright.value) } })
          .catch((err) => toast(friendlyError(err), true));
      }, 400);
    };
  }
  on("starred", () => { close(); openStarredMessages(); });
  on("clear-chat", async () => {
    if (await confirmModal(t("Chat saaf karo?"),
      t("Purane messages sirf aapke phone se chhup jayenge."), t("Saaf karo"))) {
      try {
        await setChatPref(conv.id, { clearedAt: Date.now() });
        toast(t("Chat saaf ho gayi (sirf aapke liye)."));
        close(); renderMessages();
      } catch (err) { toast(friendlyError(err), true); }
    }
  });
}


function openChatInfo() {
  const conv = currentConv();
  const me = state.user.uid;
  const muted = (conv.mutedBy || []).includes(me);
  const isAdmin = (conv.admins || []).includes(me);

  if (conv.type === "dm") {
    const other = state.users.get(convOtherUid(conv));
    const blocked = isBlockedUid(convOtherUid(conv));
    // Private profile ka about/bio DM info se leak nahi hoga:
    // sirf khud/dost/public profile par dikhega (friends.js wali
    // profile screen jaisa hi check), blocked par bhi nahi.
    const fullProfile = !blocked && canViewFullProfile(other);
    const { root, close } = openModal(`
      <div style="text-align:center">
        <div style="display:flex;justify-content:center">${avatarHTML(other, "lg")}</div>
        <div class="profile-name">${nameHTML(other)}</div>
        <div class="muted">@${esc(other?.username || "")} · ${esc(convSubtitle(conv))}</div>
        ${fullProfile && other?.about ? `<p style="margin:12px 0 2px;line-height:1.55"><b>${esc(t("About:"))}</b> ${esc(other.about)}</p>` : ""}
        ${fullProfile && other?.bio ? `<p style="margin:6px 0;line-height:1.55">${esc(other.bio)}</p>` : ""}
      </div>
      <div style="margin-top:18px">
        ${commonInfoRowsHTML(conv)}
        <button class="setting-row" data-act="mute">${icon("bell")}<span class="grow">${esc(muted ? t("Notifications on karo (unmute)") : t("Notifications band karo (mute)"))}</span></button>
        <button class="setting-row" data-act="block">${icon("block")}<span class="grow">${esc(blocked ? t("Unblock karo") : t("Block karo"))}</span></button>
        <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${esc(t("Band karo"))}</button>
      </div>`);
    bindCommonInfoRows(root, conv, close);
    $("[data-act='mute']", root).onclick = async () => { await toggleMute(conv); close(); };
    $("[data-act='block']", root).onclick = async () => {
      try {
        const { blockUser, unblockUser } = await import("./friends.js");
        if (blocked) await unblockUser(convOtherUid(conv));
        else if (await confirmModal(t("Block karo?"), t("Ye user aapko message nahi bhej payega."), t("Block karo"))) {
          await blockUser(convOtherUid(conv));
        } else return;
        close();
        refreshRoomHeader();
      } catch (err) { toast(friendlyError(err), true); }
    };
    return;
  }

  // Group info
  const memberRows = conv.members.map((uid) => {
    const p = state.users.get(uid);
    const admin = (conv.admins || []).includes(uid);
    return `
    <div style="padding:9px 0;border-bottom:1px solid var(--border)">
      <div class="row">
        ${avatarHTML(p, "sm")}
        <span class="grow" style="min-width:0"><b class="ellipsis" style="display:block">${uid === me ? esc(t("Aap")) + verifiedBadge(state.profile) : nameHTML(p)}</b>
          <span class="muted small ellipsis" style="display:block">@${esc(p?.username || "")}${admin ? esc(t(" · Admin")) : ""}</span></span>
      </div>
      ${isAdmin && uid !== me ? `<div class="row" style="gap:8px;margin-top:8px;padding-left:52px">
        ${admin ? "" : `<button class="btn btn-ghost btn-sm" data-make-admin="${esc(uid)}">${esc(t("Admin banao"))}</button>`}
        <button class="btn btn-danger btn-sm" data-remove-member="${esc(uid)}">${esc(t("Hatao"))}</button></div>` : ""}
    </div>`;
  }).join("");

  const { root, close } = openModal(`
    <div style="text-align:center">
      <div style="display:flex;justify-content:center">${convAvatar(conv, "lg")}</div>
      <div class="profile-name">${esc(conv.name)}</div>
      <div class="muted">${esc(t("{count} members", { count: conv.members.length }))}</div>
      ${conv.description ? `<p style="margin:10px 0;line-height:1.55">${esc(conv.description)}</p>` : ""}
    </div>
    <div class="section-title">${esc(t("Members"))}</div>
    ${memberRows}
    <div style="margin-top:16px">
      ${commonInfoRowsHTML(conv)}
      ${isAdmin ? `
      <button class="setting-row" data-act="invite">${icon("link")}<span class="grow"><b>${esc(t("Invite link / code"))}</b><br><span class="muted small">${esc(t("Link bhejo, dost khud group join kar lega"))}</span></span></button>
      <button class="setting-row" data-act="add-members">${icon("plus")}<span class="grow">${esc(t("Dost add karo"))}</span></button>
      <button class="setting-row" data-act="edit-group">${icon("edit")}<span class="grow">${esc(t("Group ka naam / photo badlo"))}</span></button>` : ""}
      <button class="setting-row" data-act="mute">${icon("bell")}<span class="grow">${esc(muted ? t("Notifications on karo (unmute)") : t("Notifications band karo (mute)"))}</span></button>
      <button class="setting-row" data-act="leave" style="color:var(--danger)">${icon("logout")}<span class="grow">${esc(t("Group chhod do"))}</span></button>
      ${isAdmin ? `<button class="setting-row" data-act="delete-group" style="color:var(--danger)">${icon("trash")}<span class="grow">${esc(t("Group delete karo (sabke liye)"))}</span></button>` : ""}
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${esc(t("Band karo"))}</button>
    </div>`);

  bindCommonInfoRows(root, conv, close);
  const inviteBtn = $("[data-act='invite']", root);
  if (inviteBtn) inviteBtn.onclick = async () => {
    inviteBtn.disabled = true;
    try {
      const code = await ensureInviteCode(conv);
      const link = `${location.origin}${location.pathname}?join=${code}`;
      close();
      const m = openModal(`
        <div class="modal-title">${icon("link")} ${esc(t("Group invite"))}</div>
        <p class="muted" style="line-height:1.55;margin-bottom:12px">
          ${esc(t("Ye link ya code jise bhejoge, wo khud is group me jud jayega. Code kisi anjaan ko mat do."))}
          ${esc(t("Ye code 7 din chalega aur zyada se zyada 50 log isse join kar sakte hain."))}
        </p>
        <div class="field"><label>${esc(t("Invite code"))}</label>
          <input class="input mono" readonly value="${esc(code)}" /></div>
        <div class="field"><label>${esc(t("Invite link"))}</label>
          <input class="input" readonly value="${esc(link)}" /></div>
        <button class="btn btn-primary btn-block" data-copy-invite>${esc(t("Link copy karo"))}</button>
        <button class="btn btn-ghost btn-block" data-regen-invite style="margin-top:10px">${esc(t("Naya code banao (purana band ho jayega)"))}</button>
        <button class="btn btn-ghost btn-block" data-disable-invite style="margin-top:10px;color:var(--danger)">${esc(t("Invite band karo"))}</button>
        <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Band karo"))}</button>`);
      $("[data-regen-invite]", m.root).onclick = async (e) => {
        if (!(await confirmModal(t("Naya code banao?"),
          t("Purana invite link/code band ho jayega. Jise bheja tha, use naya bhejna hoga."),
          t("Naya code banao")))) return;
        e.target.disabled = true;
        try {
          await regenerateInviteCode({ ...conv, inviteCode: code });
          m.close();
          toast(t("Naya invite code ban gaya. Invite dobara khol kar link copy karo."));
        } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
      };
      $("[data-disable-invite]", m.root).onclick = async (e) => {
        if (!(await confirmModal(t("Invite band karo?"),
          t("Invite link/code se koi group join nahi kar payega."),
          t("Band karo")))) return;
        e.target.disabled = true;
        try {
          await disableInviteCode({ ...conv, inviteCode: code });
          m.close();
          toast(t("Invite band ho gaya."));
        } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
      };
      $("[data-copy-invite]", m.root).onclick = async () => {
        try { await navigator.clipboard.writeText(link); toast(t("Invite link copy ho gaya.")); }
        catch (_) { toast(t("Copy nahi hua — link upar se khud copy kar lo."), true); }
      };
    } catch (err) { toast(friendlyError(err), true); inviteBtn.disabled = false; }
  };
  const convRef = doc(db, "conversations", conv.id);
  $$("[data-remove-member]", root).forEach((b) => b.onclick = async () => {
    const uid = b.dataset.removeMember;
    if (!(await confirmModal(t("Member hatao?"),
      t("{name} group se hat jayega.", { name: userName(uid) }), t("Hatao")))) return;
    try {
      const removedName = userName(uid);
      await updateDoc(convRef, { members: arrayRemove(uid), admins: arrayRemove(uid) });
      await postSystemMessage(conv.id, "{name} ne {member} ko group se hataya",
        { name: state.profile?.name || "Dost", member: removedName });
      toast(t("Member hata diya."));
      close(); refreshRoomHeader();
    } catch (err) { toast(friendlyError(err), true); }
  });
  $$("[data-make-admin]", root).forEach((b) => b.onclick = async () => {
    try {
      await updateDoc(convRef, { admins: arrayUnion(b.dataset.makeAdmin) });
      // System message yahan nahi bhej sakte: rules sysParams.name
      // ko bhejne wale ka naam maangte hain, isliye "{name} ab
      // admin hai" me naye admin ka naam likhna rules rok denge
      // aur apna naam likhna galat sandesh hoga. Toast hi kaafi hai.
      toast(t("Admin bana diya."));
      close();
    } catch (err) { toast(friendlyError(err), true); }
  });
  const muteBtn = $("[data-act='mute']", root);
  if (muteBtn) muteBtn.onclick = async () => { await toggleMute(conv); close(); };
  const addBtn = $("[data-act='add-members']", root);
  if (addBtn) addBtn.onclick = () => { close(); openAddMembers(conv); };
  const editBtn = $("[data-act='edit-group']", root);
  if (editBtn) editBtn.onclick = () => { close(); openEditGroup(conv); };
  $("[data-act='leave']", root).onclick = async () => {
    if (!(await confirmModal(t("Group chhod do?"), t("Aap is group ke messages nahi dekh paoge. Dobara add hone par hi wapas aa sakte ho."), t("Chhod do")))) return;
    try {
      const updates = { members: arrayRemove(me), admins: arrayRemove(me) };
      const remainingAdmins = (conv.admins || []).filter((a) => a !== me);
      const remainingMembers = conv.members.filter((m) => m !== me);
      if (!remainingAdmins.length && remainingMembers.length) {
        updates.admins = [remainingMembers[0]];
      }
      await updateDoc(convRef, updates);
      close();
      closeChatRoom();
      state.navigate("groups");
      toast(t("Group chhod diya."));
    } catch (err) { toast(friendlyError(err), true); }
  };
  const delBtn = $("[data-act='delete-group']", root);
  if (delBtn) delBtn.onclick = async () => {
    if (!(await confirmModal(t("Group delete karo?"), t("Group sab members ke liye delete ho jayega. Ye wapas nahi aayega."), t("Delete karo")))) return;
    try {
      if (conv.inviteCode) {
        try { await deleteDoc(doc(db, "inviteCodes", conv.inviteCode)); } catch (_) {}
      }
      await deleteDoc(convRef);
      close();
      closeChatRoom();
      state.navigate("groups");
      toast(t("Group delete ho gaya."));
    } catch (err) { toast(friendlyError(err), true); }
  };
}

async function toggleMute(conv) {
  const me = state.user.uid;
  const muted = (conv.mutedBy || []).includes(me);
  try {
    await updateDoc(doc(db, "conversations", conv.id), {
      mutedBy: muted ? arrayRemove(me) : arrayUnion(me),
    });
    toast(muted ? t("Notifications on kar di.") : t("Mute kar diya. Ab is chat ke notifications nahi aayenge."));
  } catch (err) { toast(friendlyError(err), true); }
}

function openAddMembers(conv) {
  const candidates = [...state.friends]
    .filter((uid) => !conv.members.includes(uid))
    .map((uid) => state.users.get(uid)).filter(Boolean);
  if (!candidates.length) {
    toast(t("Add karne ke liye koi dost bacha nahi hai — sab pehle se group me hain ya friend list khaali hai."), true);
    return;
  }
  const selected = new Set();
  const { root, close } = openModal(`
    <div class="modal-title">${esc(t("Dost add karo"))}</div>
    <input class="input" data-add-search type="search" placeholder="${esc(t("Dost search karo…"))}" style="margin-bottom:8px" />
    ${candidates.map((p) => `
      <button type="button" class="member-check" data-member="${esc(p.uid)}">
        <span class="checkbox"></span>${avatarHTML(p, "sm")}
        <span class="grow"><b>${nameHTML(p)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
      </button>`).join("")}
    <button class="btn btn-primary btn-block" data-add style="margin-top:14px">${esc(t("Selected dost add karo"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`);
  $$("[data-member]", root).forEach((btn) => {
    btn.onclick = () => {
      const uid = btn.dataset.member;
      const box = btn.querySelector(".checkbox");
      if (selected.has(uid)) { selected.delete(uid); box.classList.remove("on"); box.textContent = ""; }
      else { selected.add(uid); box.classList.add("on"); box.textContent = "✓"; }
    };
  });
  $("[data-add-search]", root).oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$("[data-member]", root).forEach((btn) => {
      btn.classList.toggle("hidden", !!q && !btn.textContent.toLowerCase().includes(q));
    });
  };
  $("[data-add]", root).onclick = async (e) => {
    if (!selected.size) { toast(t("Pehle dost choose karo."), true); return; }
    e.target.disabled = true;
    // Ek-ek karke add karo (v2.3.0 rules): har update me sirf ek
    // naya member + lastAddedUid, taaki rules us dost ki dosti
    // check kar sakein. Beech me ek fail ho (dosti khatm/block)
    // to jo add ho gaye wo rahenge, baaki par ruk kar batao.
    const added = [];
    try {
      for (const uid of selected) {
        await updateDoc(doc(db, "conversations", conv.id), {
          members: arrayUnion(uid), lastAddedUid: uid,
        });
        added.push(uid);
      }
    } catch (err) {
      if (added.length) {
        toast(t("{count} dost add ho gaye, baaki nahi ho paye — shayad wo ab dost nahi hain ya block hai.", { count: added.length }), true);
        close();
        refreshRoomHeader();
      } else {
        toast(friendlyError(err), true);
        e.target.disabled = false;
      }
      if (!added.length) return;
    }
    try {
      await postSystemMessage(conv.id, "{name} ne {members} ko add kiya", {
        name: state.profile?.name || "Dost",
        members: added.map((uid) => userName(uid)).join(", "),
      });
      for (const uid of added) {
        try {
          await notify(uid, "group", "Group me add hue",
            `${state.profile.name} ne aapko "${conv.name}" group me add kiya.`, conv.id);
        } catch (_) {}
      }
      if (added.length === selected.size) toast(t("Dost add ho gaye."));
      close();
      refreshRoomHeader();
    } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
  };
}

function openEditGroup(conv) {
  const { root, close } = openModal(`
    <div class="modal-title">${esc(t("Group badlo"))}</div>
    <div class="field"><label>${esc(t("Group ka naam"))}</label>
      <input class="input" data-e-name maxlength="60" value="${esc(conv.name)}" /></div>
    <div class="field"><label>${esc(t("Description"))}</label>
      <input class="input" data-e-desc maxlength="160" value="${esc(conv.description || "")}" /></div>
    <div class="field"><span class="field-label">${esc(t("Nayi group photo (optional)"))}</span>
      <label class="file-picker">
        <input class="file-picker-input" type="file" accept="image/*" data-e-photo />
        <span class="file-picker-icon">${icon("image")}</span>
        <span class="file-picker-text"><b>${esc(t("Photo choose karo"))}</b>
        <span class="muted small" data-file-picker-name>${esc(t("Koi photo choose nahi hui"))}</span></span>
      </label></div>
    <div data-e-error></div>
    <button class="btn btn-primary btn-block" data-e-save>${esc(t("Save karo"))}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${esc(t("Cancel"))}</button>`);
  bindFilePickerNames(root);
  $("[data-e-save]", root).onclick = async (e) => {
    const name = $("[data-e-name]", root).value.trim();
    if (!name) { $("[data-e-error]", root).innerHTML = `<div class="form-error">${esc(t("Naam khaali nahi ho sakta."))}</div>`; return; }
    e.target.disabled = true;
    try {
      const updates = { name, description: $("[data-e-desc]", root).value.trim() };
      const photo = $("[data-e-photo]", root).files[0];
      if (photo) {
        validateFile(photo, "photo");
        const up = await uploadMedia(photo, { kind: "photo", folder: "yari/groups" });
        updates.photoURL = up.url;
        updates.photoPublicId = up.publicId;
      }
      await updateDoc(doc(db, "conversations", conv.id), updates);
      toast(t("Group update ho gaya."));
      close();
      refreshRoomHeader();
    } catch (err) {
      $("[data-e-error]", root).innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}
