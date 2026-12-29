// YARI — shared state, utilities, icons, toast/modal helpers.

import {
  db, collection, doc, addDoc, serverTimestamp, writeBatch,
  query, where, limit, getDocs,
} from "./firebase-init.js";
import { avatarUrl, originalDownloadUrl } from "./media.js";
import { t, languageLocale } from "./i18n.js";
import { pushHistory, syncPopHistory } from "./history.js";
import { savePrivateState, privateStateRef } from "./private-state.js";

export const state = {
  user: null,            // Firebase Auth user
  profile: null,         // users/{uid} document
  users: new Map(),      // uid -> profile (sab registered users)
  friends: new Set(),    // friend uids
  requestsIn: [],        // mujhe aayi pending requests
  requestsOut: [],       // maine bheji pending requests
  conversations: [],     // DMs + groups jisme main member hoon
  posts: [],
  stories: [],
  notifications: [],
  announcements: [],
  maintenance: false,
  isAdmin: false,        // admins/{uid} doc hai to true
  // Pehla snapshot aaya ya nahi — loading aur khaali (empty)
  // state alag dikhane ke liye.
  loaded: { conversations: false, posts: false, notifications: false },
  view: "home",
  activeChatId: null,
  unsubscribers: [],
  navigate: () => {},
  openChat: () => {},
  refresh: () => {},
};

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// XSS-safe: user ka likha hua har text isse guzrega.
export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// ---- Backward compatibility (update safety) ----
// Naya field hamesha OPTIONAL rakho aur yahan default do, taaki
// purana cached app naye data par, aur naya app purane data par,
// kabhi crash na ho. Naya field jodte waqt: (1) yahan normalize
// me default, (2) rules me field optional, (3) UI me ?. / ||.
export const asArray = (v) => (Array.isArray(v) ? v : []);
export const asObject = (v) => (v && typeof v === "object" ? v : {});

export function normalizeConversation(c) {
  c = asObject(c);
  return {
    ...c,
    members: asArray(c.members),
    admins: asArray(c.admins),
    type: c.type || "dm",
    name: c.name || "",
    lastMessage: c.lastMessage || "",
    unread: asObject(c.unread),
    mutedBy: asArray(c.mutedBy),
    // Chat retention: messages kitne din rahenge (1/3/7/15).
    // Purani chats me field nahi hai — default 7 din.
    retentionDays: Number(c.retentionDays) >= 7 ? 7
      : [1, 3].includes(Number(c.retentionDays)) ? Number(c.retentionDays) : 1,
  };
}
export function postPhotos(p) {
  p = asObject(p);
  const items = asArray(p.mediaItems)
    .filter((x) => x && typeof x === "object" && x.mediaUrl)
    .slice(0, 3)
    .map((x) => ({
      mediaUrl: x.mediaUrl || "",
      mediaPublicId: x.mediaPublicId || "",
      fileName: x.fileName || "",
      fileSize: Number(x.fileSize) || 0,
    }));
  if (items.length) return items;
  // Purani single-photo post.
  return p.mediaType === "photo" && p.mediaUrl ? [{
    mediaUrl: p.mediaUrl,
    mediaPublicId: p.mediaPublicId || "",
    fileName: p.fileName || "",
    fileSize: Number(p.fileSize) || 0,
  }] : [];
}
export function normalizePost(p) {
  p = asObject(p);
  const mediaItems = postPhotos(p);
  return {
    ...p,
    audience: asArray(p.audience),
    mentions: asArray(p.mentions),
    likes: asArray(p.likes),
    commentCount: Number(p.commentCount) || 0,
    visibility: p.visibility || "friends",
    download: p.download || "friends",
    // Purani post me field nahi = count public (dikhna).
    hideCounts: p.hideCounts === true,
    text: p.text || "",
    mediaUrl: mediaItems[0]?.mediaUrl || p.mediaUrl || "",
    mediaItems,
    // Video lambai (second) — purani post me na ho to 0, UI
    // tab metadata se naap kar dikhayega, "0:00" jhooth nahi.
    duration: Number(p.duration) || 0,
    featured: p.featured === true,
    featuredAt: p.featuredAt || null,
  };
}
export function normalizeStory(s) {
  s = asObject(s);
  return {
    ...s,
    audience: asArray(s.audience),
    mentions: asArray(s.mentions),
    viewers: asArray(s.viewers),
    visibility: s.visibility || "friends",
    download: s.download || "friends",
    text: s.text || "",
    mediaUrl: s.mediaUrl || "",
    duration: Number(s.duration) || 0,
  };
}
export function normalizeMessage(m) {
  m = asObject(m);
  return {
    ...m,
    text: m.text || "",
    type: m.type || "text",
    mentions: asArray(m.mentions),
    reactions: asObject(m.reactions),
    readBy: asArray(m.readBy),
    deletedFor: asArray(m.deletedFor),
    mediaUrl: m.mediaUrl || "",
    // keepForever: starred/pinned message retention se delete nahi
    // hoga (star/pin karne par ye flag lag jata hai).
    keepForever: m.keepForever === true,
  };
}

export function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
}

// Is device par save profile photo/cover (Cloudinary na ho tab).
// Sirf apni profile ke liye hota hai; account wali photoURL ho to
// wahi pehle dikhti hai kyunki wo sabko dikhti hai.
const localImageOverrides = new Map(); // uid -> { photo, cover }
export function setLocalImageOverride(uid, images) {
  localImageOverrides.set(uid, images || {});
}
export function localPhotoUrl(uid) {
  return localImageOverrides.get(uid)?.photo || "";
}
export function localCoverUrl(uid) {
  return localImageOverrides.get(uid)?.cover || "";
}

// Photo load hone tak initials peeche dikhte rahein (khaali gola
// nahi): wrapper .avatar-has-photo ke andar .avatar-initials +
// .avatar-photo. Photo aate hi .is-loaded lagta hai, fail ho to
// img hat jata hai aur initials hi reh jate hain.
function photoAvatarHTML(src, name, size = "") {
  const ini = initials(name);
  return `<span class="avatar ${size} avatar-has-photo" style="position:relative;overflow:hidden">`
    + `<span class="avatar-initials" aria-hidden="true">${esc(ini)}</span>`
    + `<img class="avatar-photo" src="${esc(src)}" alt="${esc(name || "")}" data-initials="${esc(ini)}" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%" />`
    + `</span>`;
}

export function avatarHTML(profile, size = "") {
  if (!profile) return `<div class="avatar ${size}">?</div>`;
  const src = profile.photoURL
    ? avatarUrl(profile.photoURL, size === "lg" ? 320 : 160)
    : localImageOverrides.get(profile.uid)?.photo || "";
  if (src) return photoAvatarHTML(src, profile.name || profile.username, size);
  return `<div class="avatar ${size}" aria-hidden="true">${esc(initials(profile.name || profile.username))}</div>`;
}

// Group avatar: photo ho to load tak group naam ke initials,
// na ho to wahi initials wala gola (ek akshar wala "G" nahi).
export function groupAvatarHTML(conv, size = "") {
  const name = conv?.name || t("Group");
  if (conv?.photoURL) return photoAvatarHTML(conv.photoURL, name, size);
  return `<div class="avatar ${size} group-avatar-initials" aria-hidden="true">${esc(initials(name))}</div>`;
}

// Tooti hui avatar photo (purana/deleted URL, network fail) par
// toota icon na dikhe — img hat jaye, peeche wale initials dikhein.
// Inline onerror CSP rok deta hai, isliye capture-phase listener
// hai; dusri files ke purane img.avatar par bhi kaam karta hai.
if (typeof document !== "undefined") {
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains("avatar-photo")) { img.remove(); return; }
    if (!img.classList.contains("avatar")) return;
    const fallback = document.createElement("div");
    fallback.className = img.className;
    fallback.setAttribute("aria-hidden", "true");
    fallback.textContent = img.dataset.initials || initials(img.alt) || "?";
    img.replaceWith(fallback);
  }, true);
  document.addEventListener("load", (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement
        && img.classList.contains("avatar-photo")) {
      img.closest(".avatar-has-photo")?.classList.add("is-loaded");
    }
  }, true);
}

// Profile public hai ya private? Purane profiles me ye field nahi
// hai — unke liye default PRIVATE (purana behaviour: sirf dost).
// Profile photo isse kabhi nahi rukti: avatarHTML hamesha photo
// dikhata hai, chahe profile private ho ya dekhne wala dost na ho.
export function profileVisibility(profile) {
  return profile?.privacy?.profileVisibility === "public"
    ? "public" : "private";
}
export function isPublicProfile(profile) {
  return profileVisibility(profile) === "public";
}
// Cover/about/posts dekh sakta hai ya nahi: khud, dost, ya profile
// public ho to koi bhi logged-in user. Admin ko normal UI me koi
// khaas chhoot NAHI hai — admin bilkul normal user jaisa dikhta
// hai, taaki kisi ko pata na chale admin kaun hai. Admin ki asal
// power sirf Admin Panel me hai (wahan sab data/download milta hai).
export function canViewFullProfile(profile) {
  if (!profile) return false;
  const me = state.user?.uid;
  return profile.uid === me
    || state.friends.has(profile.uid) || isPublicProfile(profile);
}
// Kisi ek author ki posts server se (profile ke liye). Feed
// state.posts sirf taaza 60 rakhta hai — profile usi par nirbhar
// rahe to purani posts gayab aur count galat dikhta tha.
export async function fetchPostsByAuthor(uid, max = 50) {
  const snap = await getDocs(query(collection(db, "posts"),
    where("authorId", "==", uid), limit(max)));
  return snap.docs.map((d) => normalizePost({ id: d.id, ...d.data() }))
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
}

// Post public hai? Purani posts me visibility field nahi — wo
// friends-only hi maani jayengi.
export const isPublicPost = (post) => post?.visibility === "public";

// Presence: naya client har 10 second heartbeat bhejta hai
// (online: true + lastSeen) aur app band/background hote hi
// online: false likh deta hai — isliye band karte hi dusre ko
// offline dikhta hai. Agar app crash/kill ho jaye aur offline
// wala write na ja paye, to 18 second purana heartbeat bhi
// offline maan liya jata hai (main.js ka tick screen taaza
// kar deta hai). Purane version ke user ke paas online field
// nahi hai aur unka heartbeat 5 minute ka tha — unke liye
// purani 6 minute wali seema, warna update se pehle wo hamesha
// offline dikhenge.
export const PRESENCE_FRESH_MS = 120 * 1000; // heartbeat 45s hai
export function isOnline(profile) {
  if (!profile) return false;
  // Apna status khud ko hamesha dikhe — setting OFF ho tab bhi.
  // App screen par hai matlab main online hoon.
  if (profile.uid && profile.uid === state.user?.uid) {
    return typeof document === "undefined"
      || document.visibilityState === "visible";
  }
  // Jisne "Last seen dikhao" OFF kiya hai, uska online/last seen
  // kisi aur ko kabhi nahi dikhega. ON wale ka sabko dikhega.
  if (profile.privacy?.showLastSeen === false) return false;
  if (profile.online === false) return false;
  const t = toMillis(profile.lastSeen);
  const freshMs = profile.online === true ? PRESENCE_FRESH_MS : 6 * 60 * 1000;
  return t > 0 && Date.now() - t < freshMs;
}

export function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (ts.seconds) return ts.seconds * 1000;
  return Number(ts) || 0;
}

export function fmtTime(ts) {
  const ms = toMillis(ts);
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const yesterday = new Date(today - 864e5).toDateString() === d.toDateString();
  const locale = languageLocale();
  const time = d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (sameDay) return time;
  if (yesterday) return t("Kal {time}", { time });
  return d.toLocaleDateString(locale, { day: "numeric", month: "short" }) + `, ${time}`;
}

export function fmtAgo(ts) {
  const ms = toMillis(ts);
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60e3) return t("abhi");
  if (diff < 3600e3) return t("{n} min pehle", { n: Math.floor(diff / 60e3) });
  if (diff < 86400e3) return t("{n} ghante pehle", { n: Math.floor(diff / 3600e3) });
  return fmtTime(ts);
}

// Video lambai "1:05" / "1:02:03" — 0/na-maloom par khaali,
// taaki UI "0:00" ka jhooth na dikhaye.
export function fmtDuration(seconds) {
  const sec = Math.round(Number(seconds) || 0);
  if (sec <= 0) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function fmtSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export const pairId = (a, b) => [a, b].sort().join("_");
export const dmId = (a, b) => `dm_${pairId(a, b)}`;

export function userName(uid) {
  if (uid === state.user?.uid) return t("Aap");
  const p = state.users.get(uid);
  return p?.name || p?.username || t("Dost");
}

// ---------- Blue tick (verified badge) ----------
// verified sirf admin approve karne par profile me lagta hai
// (rules: user khud apna verified nahi badal sakta). Badge har
// jagah naam ke saath dikhta hai — admin ka tick bhi aam user
// jaisa hi, isse admin ki pehchan leak nahi hoti.
export function verifiedBadge(profile) {
  if (!profile || profile.verified !== true) return "";
  return `<span class="verified-badge" role="img" title="${esc(t("Verified account"))}" aria-label="${esc(t("Verified account"))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="${/^#[0-9a-f]{6}$/i.test(profile.badgeColor || "") ? profile.badgeColor : "#1d9bf0"}" d="M12 1.8l2.5 2 3.1-.5 1 3 3 1-.5 3.1 2 2.5-2 2.5.5 3.1-3 1-1 3-3.1-.5-2.5 2-2.5-2-3.1.5-1-3-3-1 .5-3.1-2-2.5 2-2.5-.5-3.1 3-1 1-3 3.1.5z"/><path fill="#fff" d="M10.6 15.6l-3-3 1.4-1.4 1.6 1.6 4.4-4.4 1.4 1.4z"/></svg></span>`;
}
// Naam + (ho to) blue tick, HTML me. Naam hamesha esc() se guzarta hai.
export function nameHTML(profile, fallback = "") {
  if (!profile) return esc(fallback || t("Dost"));
  return esc(profile.name || profile.username || fallback || t("Dost"))
    + verifiedBadge(profile);
}

// ---------- Auto-grow text box ----------
// Textarea jaise-jaise lines badhein khud bada ho (max ~6 lines,
// phir andar scroll). Bhejne ke baad value khaali karke dobara
// fitAutoGrow() bulao to box wapas chhota ho jayega. Drag karke
// bada karne ki zaroorat nahi (CSS me resize band hai).
export function fitAutoGrow(el, maxPx = 168) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, maxPx) + "px";
  el.style.overflowY = el.scrollHeight > maxPx ? "auto" : "hidden";
}
export function bindAutoGrow(el, maxPx = 168) {
  if (!el || el.dataset.autoGrowBound) return;
  el.dataset.autoGrowBound = "1";
  el.classList.add("auto-grow");
  el.addEventListener("input", () => fitAutoGrow(el, maxPx));
  fitAutoGrow(el, maxPx);
}

const TOAST_MAX = 1; // ek samay par sirf ek chhota popup
const toastLastShown = new Map();
const errorToastTimes = []; // burst rok: ghumte hue alag-alag error bhi spam na karein
export function toast(message, isError = false, opts = {}) {
  const root = $("#toast-root");
  if (!root || message === undefined || message === null || message === "") return;
  const now = Date.now();
  if (!opts.force) {
    // Wahi error baar-baar na aaye: 60 second me ek hi baar
    // (listener retry loop popup spam karta tha). Ginti badalne
    // wala wahi message ("3 file nahi gayi" -> "4 file...") bhi
    // ek hi maana jayega — ank ko # karke key banti hai.
    // Offline ho to saare error ek hi bucket me: har listener
    // apni bhasha me "internet check karo" bolkar popup ki
    // baarish nahi karega (form ke andar wala error phir bhi
    // dikhega, wo toast nahi hai).
    const offline = typeof navigator !== "undefined"
      && navigator.onLine === false;
    const key = isError && offline
      ? "__offline-error__"
      : String(message).replace(/\d+/g, "#");
    // Action ho jane ke baad wahi safalta/error popup dobara
    // nahi: safalta 30s, error 2 minute tak ek hi baar.
    const windowMs = isError ? (offline ? 60000 : 120000) : 30000;
    if (now - (toastLastShown.get(key) || 0) < windowMs) return;
    if (isError) {
      // Burst rok: 30 second me 2 se zyada error popup nahi,
      // chahe har baar shabd alag hon (rotating listener error).
      while (errorToastTimes.length && now - errorToastTimes[0] > 30000) {
        errorToastTimes.shift();
      }
      if (errorToastTimes.length >= 2) return;
      errorToastTimes.push(now);
    }
    toastLastShown.set(key, now);
    // Map bina had ke na badhe (har naam/ginti wala message
    // hamesha ke liye yaad rehta tha).
    if (toastLastShown.size > 120) {
      for (const [k, at] of toastLastShown) {
        if (now - at > 60000) toastLastShown.delete(k);
      }
      while (toastLastShown.size > 200) {
        toastLastShown.delete(toastLastShown.keys().next().value);
      }
    }
  }
  // Wahi message pehle se dikh raha ho to use dobara mat
  // lagao/chalao — action complete wala popup ek hi baar.
  if ([...root.children].some((el) => el.textContent === String(message))) return;
  while (root.children.length >= TOAST_MAX) root.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  // Error turant sunaya jaye (alert), aam khabar shaanti se
  // (status). Root par aria-live nahi hai — har toast apna
  // role khud rakhta hai, warna double announcement hota tha.
  el.setAttribute("role", isError ? "alert" : "status");
  el.setAttribute("aria-atomic", "true");
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), isError ? 4200 : 2800);
}

// ---- Modal/viewer layer + Android back ----
// Jo bhi #modal-root me khulta hai (modal, picker, photo viewer,
// story viewer, view-once) wo ek history layer hai: phone ka back
// dabane par pehle wahi band hoga, app nahi.
let modalLayerClose = null; // abhi khule layer ko band karne wala fn
export function isModalOpen() { return !!modalLayerClose; }

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]),'
  + ' select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function modalFocusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)]
    .filter((el) => el.getClientRects().length > 0);
}

// Layer register karo: closeFn asal band karne ka kaam karega.
// Return hua close() button se band karne ke liye hai (history
// entry bhi sync ho jati hai). Back se band ho to onClose chalega.
export function registerModalLayer(closeFn, onClose, hash, opts = {}) {
  let done = false;
  // Band hone par focus wahi wapas jaye jahan se modal khula tha.
  const previouslyFocused = document.activeElement;
  const onKeydown = (e) => {
    if (done || modalLayerClose !== finish) return;
    if (e.key === "Escape") { e.preventDefault(); finish(false); return; }
    if (e.key !== "Tab") return;
    // Focus trap: Tab modal ke andar hi ghume, peeche ke page par
    // na jaye (keyboard/screen-reader user atka na rahe).
    const root = $("#modal-root");
    if (!root) return;
    const items = modalFocusables(root);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first
        || !root.contains(document.activeElement))) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && (document.activeElement === last
        || !root.contains(document.activeElement))) {
      e.preventDefault(); first.focus();
    }
  };
  const finish = (fromBack) => {
    if (done) return;
    done = true;
    document.removeEventListener("keydown", onKeydown, true);
    if (modalLayerClose === finish) modalLayerClose = null;
    closeFn();
    if (!fromBack) syncPopHistory("modal");
    onClose?.();
    if (previouslyFocused?.isConnected
        && typeof previouslyFocused.focus === "function") {
      previouslyFocused.focus({ preventScroll: true });
    }
  };
  modalLayerClose = finish;
  document.addEventListener("keydown", onKeydown, true);
  pushHistory({ kind: "modal", hash, onPop: () => finish(true) });
  // Initial focus: caller ne jagah di ho to wahan, warna sheet par
  // (screen reader title sunega; phone par keyboard khud nahi
  // khulega), sheet na ho (viewer/story) to pehle button par.
  requestAnimationFrame(() => {
    if (done || modalLayerClose !== finish) return;
    const root = $("#modal-root");
    if (!root || root.contains(document.activeElement)) return;
    const target = (opts.initialFocus && $(opts.initialFocus, root))
      || $("[autofocus]", root) || $(".modal-sheet", root)
      || modalFocusables(root)[0];
    target?.focus({ preventScroll: true });
  });
  return () => finish(false);
}
// Back handler ke liye: khula modal band karo (history pehle hi pop ho chuki).
export function closeModalLayer() {
  if (!modalLayerClose) return false;
  modalLayerClose(true);
  return true;
}
// Logout/teardown: bina history chhede modal saaf karo.
export function clearModalLayer() {
  modalLayerClose = null;
  const root = $("#modal-root");
  if (root) root.innerHTML = "";
}

// Modal sheet kholta hai; band karne ka function return karta hai.
let modalTitleSeq = 0;
export function openModal(html, opts = {}) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-backdrop"><div class="modal-sheet" role="dialog" aria-modal="true" tabindex="-1">${html}</div></div>`;
  const sheet = $(".modal-sheet", root);
  // Screen reader modal ka naam title se padhe.
  const title = $(".modal-title", sheet);
  if (title) {
    if (!title.id) title.id = `modal-title-${++modalTitleSeq}`;
    sheet.setAttribute("aria-labelledby", title.id);
  } else if (opts.label) {
    sheet.setAttribute("aria-label", opts.label);
  }
  const backdrop = $(".modal-backdrop", root);
  const close = registerModalLayer(() => { root.innerHTML = ""; },
    opts.onClose, opts.hash, { initialFocus: opts.initialFocus });
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  $$("[data-close-modal]", root).forEach((b) => b.addEventListener("click", close));
  return { root, close };
}

export function confirmModal(title, body, confirmLabel) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    // Back dabakar band karo to "Cancel" hi maana jayega.
    const { root, close } = openModal(`
      <div class="modal-title">${esc(title)}</div>
      <p class="muted" style="line-height:1.55;margin-bottom:18px">${esc(body)}</p>
      <div class="row" style="gap:10px">
        <button class="btn btn-ghost grow" data-no>${t("Cancel")}</button>
        <button class="btn btn-danger grow" data-yes>${esc(confirmLabel || t("Haan, karo"))}</button>
      </div>`, { onClose: () => done(false), initialFocus: "[data-no]" });
    $("[data-no]", root).onclick = () => { done(false); close(); };
    $("[data-yes]", root).onclick = () => { done(true); close(); };
  });
}

// Post/story media original download kar sakte hain ya nahi.
// Sirf AUTHOR hamesha kar sakta hai (permission kuch bhi ho).
// "public" = koi bhi signed-in, "none" = sirf author,
// "friends"/purana bina field = dost (audience me ho ya author dost ho).
// Admin ko normal UI me khaas download button NAHI milta (admin
// pehchan chhupi rahe) — admin sab kuch Admin Panel se download
// karta hai, wahan har media par original link hai.
// Ye app-level rok hai: direct Cloudinary link jiske paas ho wo
// file khol sakta hai (README me saaf likha hai).
export function canDownloadMedia(item, opts = {}) {
  if (!item?.mediaUrl) return false;
  if ((item.mediaType === "video" || item.type === "video")
      && !opts.allowStoryVideo) return false;
  const me = state.user?.uid;
  if (item.authorId === me) return true;
  const dl = ["public", "none"].includes(item.download) ? item.download : "friends";
  if (dl === "public") return true;
  if (dl === "none") return false;
  return (item.audience || []).includes(me) || state.friends.has(item.authorId);
}

// Photo/video full-screen viewer (download button ke saath, agar
// allowDownload false ho to button nahi dikhta — permission caller
// tay karta hai, jaise feed/profile me canDownloadMedia).
// Photo par double-tap/double-click aur pinch se zoom, zoom hone
// par drag se ghumao; bina zoom ke neeche swipe ya band (X) button
// ya phone ka back — teeno se band hota hai.
export function openMediaViewer(url, type, title = "", fileName = "", opts = {}) {
  const root = $("#modal-root");
  const isVideo = type === "video";
  // Purana video bhi app me play nahi hoga (v2.7.0).
  const media = isVideo
    ? `<div class="video-blocked">${icon("video")}<b>${esc(t("Video band hai"))}</b><span>${esc(t("Video sirf story me chalta hai."))}</span></div>`
    : `<img src="${esc(url)}" alt="${esc(title)}" draggable="false" />`;
  root.innerHTML = `
    <div class="viewer" role="dialog" aria-modal="true" aria-label="${esc(title || t(isVideo ? "Video" : "Photo"))}">
      <div class="viewer-head">
        <button class="icon-btn viewer-close" data-close aria-label="${esc(t("Band karo"))}">${icon("close")}</button>
        <div class="grow ellipsis"><b>${esc(title)}</b></div>
        ${isVideo || opts.allowDownload === false ? "" : `<a class="btn btn-primary btn-sm" href="${esc(originalDownloadUrl(url, fileName))}" target="_blank" rel="noopener" download>${esc(t("Original download karo"))}</a>`}
      </div>
      <div class="viewer-body${isVideo ? "" : " viewer-zoom"}">${media}</div>
    </div>`;
  const close = registerModalLayer(() => { root.innerHTML = ""; });
  $("[data-close]", root).onclick = close;
  if (isVideo) return;

  const body = $(".viewer-body", root);
  const img = $("img", body);
  let scale = 1, tx = 0, ty = 0;
  const pointers = new Map();
  let pinchDist = 0, pinchScale = 1, moved = 0, lastTap = 0;
  let startX = 0, startY = 0, startTx = 0, startTy = 0;

  const apply = () => {
    const r = img.getBoundingClientRect();
    const maxX = Math.max(0, (r.width / scale) * (scale - 1) / 2);
    const maxY = Math.max(0, (r.height / scale) * (scale - 1) / 2);
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    img.classList.toggle("zoomed", scale > 1.01);
  };
  const setScale = (next) => {
    scale = Math.min(4, Math.max(1, next));
    if (scale <= 1.01) { scale = 1; tx = 0; ty = 0; }
    apply();
  };

  body.addEventListener("pointerdown", (e) => {
    body.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      startX = e.clientX; startY = e.clientY;
      startTx = tx; startTy = ty; moved = 0;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      pinchScale = scale;
    }
  });
  body.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      moved = 99;
      setScale(pinchScale * dist / pinchDist);
    } else if (pointers.size === 1) {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      moved = Math.max(moved, Math.hypot(dx, dy));
      if (scale > 1.01) { tx = startTx + dx; ty = startTy + dy; apply(); }
    }
  });
  const endPointer = (e) => {
    const wasSingle = pointers.size === 1 && pointers.has(e.pointerId);
    const dy = e.clientY - startY, dx = e.clientX - startX;
    pointers.delete(e.pointerId);
    if (!wasSingle) return;
    // Bina zoom ke neeche swipe = band.
    if (scale <= 1.01 && dy > 90 && dy > Math.abs(dx) * 1.5) { close(); return; }
    // Double-tap / double-click = zoom on/off.
    if (moved < 12) {
      const now = Date.now();
      if (now - lastTap < 350) { lastTap = 0; setScale(scale > 1.01 ? 1 : 2.5); }
      else lastTap = now;
    }
  };
  body.addEventListener("pointerup", endPointer);
  body.addEventListener("pointercancel", (e) => pointers.delete(e.pointerId));
  body.addEventListener("wheel", (e) => {
    e.preventDefault();
    setScale(scale * (e.deltaY < 0 ? 1.15 : 0.87));
  }, { passive: false });
}

let lastNotifyWarnAt = 0;
// Like-unlike-like jaisi harkat par notification spam na ho:
// ek hi bande ko, ek hi post par, 10 minute me ek hi "like"
// notification (session bhar yaad). Comment par ye rok nahi —
// har comment asal khabar hai.
const notifyThrottle = new Map();
// In-app notification banata hai (dusre user ke liye).
export async function notify(toUid, type, title, body, refId = "") {
  if (!toUid || toUid === state.user?.uid) return;
  if (type === "like" || type === "friend_request" || type === "mention") {
    const key = `${type}:${toUid}:${refId}`;
    const now = Date.now();
    if (now - (notifyThrottle.get(key) || 0) < 10 * 60 * 1000) return;
    notifyThrottle.set(key, now);
    if (notifyThrottle.size > 200) {
      for (const [k, at] of notifyThrottle) {
        if (now - at > 10 * 60 * 1000) notifyThrottle.delete(k);
      }
    }
  }
  // Recipient ki notification pasand uske private state me hai —
  // bhejne wala use padh nahi sakta (aur padhna chahiye bhi nahi).
  // Notification hamesha banta hai; band type wali notifications
  // recipient ko app me dikhti hi nahi (notifications.js filter).
  try {
    await addDoc(collection(db, "notifications"), {
      to: toUid,
      // Admin sandesh me actorId kabhi nahi — warna notification
      // doc se admin ki uid leak ho jati thi (pehchan chhupi rahe).
      actorId: type === "admin" ? "" : state.user.uid,
      type, title, body, refId,
      read: false, createdAt: serverTimestamp(),
    });
  } catch (e) {
    // Offline/unavailable par har message ke saath console me
    // ek hi chetaavni baar-baar nahi — minute me ek baar kaafi.
    const now = Date.now();
    if (now - lastNotifyWarnAt > 60000) {
      lastNotifyWarnAt = now;
      console.warn("notification fail", e?.code || e);
    }
  }
}

// Media (photo/video/voice/file) Cloudinary par original quality me
// jata hai — upload/limits/download ke tools js/media.js me hain.

const friendlyWarnLast = new Map();
function warnFriendlyOnce(key, detail) {
  const now = Date.now();
  if (now - (friendlyWarnLast.get(key) || 0) < 60000) return;
  friendlyWarnLast.set(key, now);
  if (friendlyWarnLast.size > 60) friendlyWarnLast.clear();
  console.warn("friendlyError:", detail);
}

export function friendlyError(err) {
  // Kuch SDK "firestore/unavailable" jaisa prefix jod dete hain.
  const code = String(err?.code || "").replace(/^firestore\//, "");
  const map = {
    "auth/email-already-in-use": t("Is email se account pehle se bana hai. Login karo, ya password bhool gaye ho to reset karo."),
    "auth/invalid-credential": t("Username ya password galat hai. Dobara check karo."),
    "auth/user-not-found": t("Is username ka account nahi mila. Pehle account banao."),
    "auth/wrong-password": t("Password galat hai."),
    "auth/weak-password": t("Password kam se kam 8 characters ka rakho, jisme letter aur number dono hon."),
    "auth/too-many-requests": t("Bahut zyada try ho gaya. Thodi der baad phir try karo."),
    "auth/network-request-failed": t("Internet connection check karo aur dobara try karo."),
    "permission-denied": t("Permission nahi mili. Shayad aap is chat/group ke member nahi ho, ya rules publish nahi hue."),
    "unavailable": t("Server se connect nahi ho pa raha. Internet check karo."),
    "auth/invalid-email": t("Email sahi nahi lag raha. Dobara check karo."),
    "auth/missing-password": t("Password likho."),
    "auth/user-disabled": t("Ye account band kar diya gaya hai. Admin se baat karo."),
    "auth/popup-closed-by-user": t("Google login band kar diya gaya. Koi baat nahi — jab chaaho phir try karo."),
    "auth/cancelled-popup-request": t("Google login ruka hua hai. Ek baar phir try karo."),
    "auth/popup-blocked": t("Browser ne Google login ki window rok di. Popup allow karke phir try karo."),
    "auth/account-exists-with-different-credential": t("Is email se account dusre tareeke se bana hai (jaise Google ya email-password). Wahi tareeka use karke login karo."),
    "auth/credential-already-in-use": t("Ye account pehle se kisi aur login se juda hai. Usi se login karo."),
    "auth/operation-not-allowed": t("Ye login tareeka abhi on nahi hai. Admin se kaho Firebase me on kare."),
    "auth/requires-recent-login": t("Suraksha ke liye ek baar phir login karke try karo."),
    "auth/user-mismatch": t("Ye dusra account hai. Apne hi account se confirm karo, phir try karo."),
    "auth/provider-already-linked": t("Ye login tareeka pehle se is account se juda hai."),
    "auth/invalid-login-credentials": t("Username ya password galat hai. Dobara check karo."),
    "auth/missing-email": t("Email likho."),
    "auth/internal-error": t("Kuch galat ho gaya. Dobara try karo."),
    "auth/expired-action-code": t("Ye link purana ho gaya hai. Naya link mangao aur phir try karo."),
    "auth/invalid-action-code": t("Ye link sahi nahi hai ya pehle use ho chuka hai. Naya link mangao."),
    "auth/quota-exceeded": t("Aaj ki limit poori ho gayi. Kal phir try karo."),
    "already-exists": t("Ye pehle se maujood hai."),
    "not-found": t("Ye cheez nahi mili. Shayad delete ho chuki hai."),
    "invalid-argument": t("Kuch galat bhar diya hai. Dobara check karo."),
    "failed-precondition": t("Kuch load nahi ho paya. Thodi der baad khud theek ho jayega."),
    "aborted": t("Kaam beech me ruk gaya. Dobara try karo."),
    "cancelled": t("Kaam ruk gaya. Dobara try karo."),
    "deadline-exceeded": t("Bahut der lag gayi. Internet check karke dobara try karo."),
    "resource-exhausted": t("Aaj ki limit poori ho gayi. Kuch der baad phir try karo."),
    "unauthenticated": t("Pehle login karo."),
    "storage/unauthorized": t("Permission nahi mili."),
    "storage/canceled": t("Upload ruk gaya. Dobara try karo."),
    "storage/object-not-found": t("Ye file nahi mili. Shayad delete ho chuki hai."),
    "storage/quota-exceeded": t("Storage ki limit poori ho gayi. Admin se baat karo."),
    "storage/retry-limit-exceeded": t("Upload nahi ho paya. Internet check karke dobara try karo."),
    "storage/unknown": t("Upload nahi ho paya. Dobara try karo."),
    "network-request-failed": t("Internet connection check karo aur dobara try karo."),
    "internal": t("Kuch galat ho gaya. Dobara try karo."),
    "unknown": t("Kuch galat ho gaya. Dobara try karo."),
    "data-loss": t("Kuch galat ho gaya. Dobara try karo."),
    "out-of-range": t("Kuch galat bhar diya hai. Dobara check karo."),
    "unimplemented": t("Ye cheez abhi available nahi hai."),
    "auth/timeout": t("Bahut der lag gayi. Internet check karke dobara try karo."),
    "auth/network-timeout": t("Bahut der lag gayi. Internet check karke dobara try karo."),
  };
  if (map[code]) return map[code];
  // Code wala error SDK ka hai — uska raw English message user ko
  // kabhi mat dikhao (pehle err.message seedha leak hota tha).
  // Asli wajah console me rakho taaki debug ho sake.
  if (code) {
    warnFriendlyOnce(code, `${code} ${err?.message || err}`);
    if (code.startsWith("auth/")) return t("Login me dikkat aayi. Dobara try karo.");
    if (code.startsWith("storage/")) return t("File ka kaam nahi ho paya. Dobara try karo.");
    return t("Kuch galat ho gaya. Dobara try karo.");
  }
  // Browser ke apne error (mic/clipboard/share/storage): naam se
  // pehchano, unka raw English message user ko kabhi mat dikhao.
  const byName = {
    NotAllowedError: t("Permission nahi mili. Browser settings me allow karke phir try karo."),
    SecurityError: t("Permission nahi mili. Browser settings me allow karke phir try karo."),
    AbortError: t("Kaam ruk gaya. Dobara try karo."),
    QuotaExceededError: t("Phone me jagah kam hai. Kuch jagah khaali karke dobara try karo."),
    NetworkError: t("Internet connection check karo aur dobara try karo."),
    TimeoutError: t("Bahut der lag gayi. Internet check karke dobara try karo."),
    InvalidStateError: t("Kuch galat ho gaya. Dobara try karo."),
    NotFoundError: t("Ye cheez nahi mili. Shayad delete ho chuki hai."),
  };
  if (err?.name && byName[err.name]) return byName[err.name];
  const message = String(err?.message || err || "").trim();
  // Bina code ke app ke apne friendly message (t() wale) waise hi
  // dikhao, lekin JS/SDK ke raw English error aur andar ke
  // ALL_CAPS code user ko mat dikhao.
  const rawLeak = !message
    || /^[A-Z][A-Z0-9_]{2,}$/.test(message)
    // Andar ka ek-shabd wala code ("missing", "no-share") user
    // ke liye koi matlab nahi rakhta — validation ke message
    // hamesha poora vaakya hote hain, wo yahan nahi phanste.
    || /^[A-Za-z][A-Za-z0-9_-]{1,40}$/.test(message)
    || /^[A-Z][A-Z0-9_]{2,}: /.test(message)
    || /^(TypeError|ReferenceError|RangeError|SyntaxError|Firebase|AbortError|QuotaExceededError|Missing or insufficient|The operation|The user|User denied|Document is not focused|ResizeObserver|Script error|ChunkLoadError|Loading chunk|Network request failed|Failed to fetch|Failed to load|Load failed|Cannot |undefined is not|null is not)/.test(message)
    || /(is not a function|is not defined|Cannot read properties|Cannot set properties)/.test(message)
    || /firebase/i.test(message);
  if (rawLeak) {
    if (message) warnFriendlyOnce(message, message);
    return t("Kuch galat ho gaya. Dobara try karo.");
  }
  return message;
}

// Inline SVG icons (emoji icons nahi).
const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z"/>',
  chat: '<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><circle cx="17.5" cy="9" r="2.8"/><path d="M16 15.2c2.6.2 4.6 1.7 5.3 4.8"/>',
  group: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2.4"/><path d="M4.5 18c.6-2.4 2.3-3.6 4.5-3.6s3.9 1.2 4.5 3.6"/><path d="M15.5 8.5h3M17 7v3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.2-6 8-6s7 2 8 6"/>',
  bell: '<path d="M18 16v-5a6 6 0 1 0-12 0v5l-2 3h16z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  dots: '<circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="10" r="1.8"/><path d="m5 19 5-5 3 3 3-3 3 3"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
  file: '<path d="M6 2h8l4 4v16H6z"/><path d="M14 2v4h4"/>',
  heart: '<path d="M12 20.5S3 15 3 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 9 2.8C21 15 12 20.5 12 20.5z"/>',
  comment: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-5A8 8 0 1 1 21 12z"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/>',
  pin: '<path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  block: '<circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/>',
  eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18.5h2"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>',
  reply: '<path d="M9 17l-5-5 5-5"/><path d="M4 12h9a7 7 0 0 1 7 7v1"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15 7.5 10.5"/><path d="M4 19h16"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z"/>',
  forward: '<path d="m15 17 5-5-5-5"/><path d="M20 12H11a7 7 0 0 0-7 7v1"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10h14V9M10 13h4"/>',
  pinChat: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v8"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 6M21 9l-5 6"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9.5 9.5 0 0 1 0 13"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h13l-2.5 4L18 12H5"/>',
  shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="m9 12 2 2 4-4"/>',
  megaphone: '<path d="m3 11 14-6v14L3 13z"/><path d="M7 13v6a2 2 0 0 0 4 0v-4.5"/>',
  poll: '<path d="M5 20V10M12 20V4M19 20v-8"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>',
  link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7L12.5 18.5"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r=".8" fill="currentColor"/><circle cx="12" cy="7.5" r=".8" fill="currentColor"/><circle cx="15.5" cy="10" r=".8" fill="currentColor"/><path d="M12 21c4 0 9-2.5 9-9"/>',
  play: '<path d="M7 4.5v15l13-7.5z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.7M6.6 6.9A16.6 16.6 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v5h-5"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="14" r="3.5"/>',
};

export function icon(name) {
  const path = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

// ---------- Chat prefs (pin/archive/clear/mark-unread) ----------
// Ye pasand private state (users/{uid}/private/state) ke chatPrefs
// map me rehti hai — profile doc me nahi, taaki dusre users na padh sakein:
// chatPrefs[convId] = { pinned, archived, markedUnread, clearedAt,
//                       deletedAt }  (clearedAt/deletedAt = ms number)
// Isse har chat ke liye alag document nahi banana padta .

export const chatPref = (convId) => state.profile?.chatPrefs?.[convId] || {};

export async function setChatPref(convId, patch) {
  const next = { ...chatPref(convId), ...patch };
  // Local state pehle badlo taaki UI turant dikhe, phir server par bhejo.
  if (state.profile) {
    state.profile.chatPrefs = { ...(state.profile.chatPrefs || {}), [convId]: next };
  }
  await savePrivateState(state.user.uid,
    { chatPrefs: { [convId]: next } },
    { [`chatPrefs.${convId}`]: next });
}

// ---------- Starred messages ----------
// private state starredMessages = [{ convId, messageId, text, senderId, at }]
// (zyada se zyada 200, sabse naye pehle)

export const isStarred = (messageId) =>
  (state.profile?.starredMessages || []).some((s) => s.messageId === messageId);

export async function toggleStar(convId, message) {
  const list = [...(state.profile?.starredMessages || [])];
  const idx = list.findIndex((s) => s.messageId === message.id);
  if (idx >= 0) list.splice(idx, 1);
  else {
    list.unshift({
      convId, messageId: message.id,
      text: (message.text || "").slice(0, 200),
      type: message.type || "text",
      mediaUrl: message.mediaUrl || "",
      fileName: message.fileName || "",
      senderId: message.senderId,
      at: Date.now(),
    });
  }
  const trimmed = list.slice(0, 200);
  if (state.profile) state.profile.starredMessages = trimmed;
  await savePrivateState(state.user.uid,
    { starredMessages: trimmed }, { starredMessages: trimmed });
  return idx < 0;
}

// ---------- Invite / share ----------
// Doston ko YARI ka link bhejo: phone ka share sheet, warna
// link copy. Koi server nahi chahiye.
export async function shareYari() {
  const url = location.origin + location.pathname;
  const username = state.profile?.username || "";
  const text = username
    ? t("YARI par aao — doston ke liye private chat app hai. Mera username: @{username}",
      { username })
    : t("YARI par aao — doston ke liye private chat app hai.");
  if (navigator.share) {
    try {
      await navigator.share({ title: "YARI", text, url });
      return; // share sheet khula aur user ne bheja/band kiya
    } catch (err) {
      if (err?.name === "AbortError") return; // user ne band kiya
      // Share fail (permission/browser) — copy wala raasta try karo.
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast(t("Invite link copy ho gaya! Doston ko bhej do."));
  } catch (_) {
    // Copy bhi fail: link saaf dikhao taaki haath se copy ho sake,
    // "copy ho gaya" ka jhooth kabhi nahi.
    toast(t("Copy nahi hua — link ye hai: {url}", { url }), true, { force: true });
  }
}

// ---------- Report (admin ko shikayat) ----------

export function openReportModal({ targetType, targetId, convId = "", targetAuthorId = "", preview = "" }) {
  const reasons = ["Galat / bura content", "Spam", "Pareshan kar raha hai", "Fake / dhokha", "Kuch aur"];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("flag")} ${t("Report karo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${t("Ye report sirf app admin ko jayegi. Jiski report kar rahe ho use pata nahi chalega.")}
    </p>
    <div class="field"><span class="field-label" id="report-reason-label">${t("Wajah choose karo")}</span>
      <div style="display:flex;flex-wrap:wrap;gap:8px" role="group" aria-labelledby="report-reason-label">
        ${reasons.map((r, i) => `<button type="button" class="chip-btn ${i === 0 ? "on" : ""}" data-reason="${esc(r)}">${esc(t(r))}</button>`).join("")}
      </div>
    </div>
    <div class="field"><label for="report-note">${t("Kuch aur batana hai? (optional)")}</label>
      <textarea class="input" id="report-note" data-report-note maxlength="300" placeholder="${t("Admin ke liye note…")}"></textarea></div>
    <button class="btn btn-danger btn-block" data-report-send>${t("Report bhejo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  let reason = reasons[0];
  $$("[data-reason]", root).forEach((b) => b.onclick = () => {
    reason = b.dataset.reason;
    $$("[data-reason]", root).forEach((x) => x.classList.toggle("on", x === b));
  });
  $("[data-report-send]", root).onclick = async (e) => {
    e.target.disabled = true;
    try {
      // Report + rate-limit nishan ek hi batch me (v2.3.0 rules:
      // 30 second me ek report; private state ka rlReportAt usi
      // batch me server time par set hona chahiye).
      const batch = writeBatch(db);
      batch.set(doc(collection(db, "reports")), {
        reporterId: state.user.uid,
        targetType, targetId, convId, targetAuthorId,
        preview: String(preview || "").slice(0, 200),
        reason,
        note: $("[data-report-note]", root).value.trim(),
        status: "open",
        createdAt: serverTimestamp(),
      });
      batch.set(privateStateRef(state.user.uid),
        { rlReportAt: serverTimestamp() }, { merge: true });
      await batch.commit();
      close();
      toast(t("Report admin ko bhej di. Dhanyavaad!"));
    } catch (err) {
      toast(friendlyError(err), true);
      e.target.disabled = false;
    }
  };
}
