// YARI — shared state, utilities, icons, toast/modal helpers.

import {
  db, storage, collection, addDoc, serverTimestamp,
  ref, uploadBytesResumable, getDownloadURL,
} from "./firebase-init.js";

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

export function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
}

export function avatarHTML(profile, size = "") {
  if (!profile) return `<div class="avatar ${size}">?</div>`;
  if (profile.photoURL) {
    return `<img class="avatar ${size}" src="${esc(profile.photoURL)}" alt="${esc(profile.name || "")}" loading="lazy" />`;
  }
  return `<div class="avatar ${size}" aria-hidden="true">${esc(initials(profile.name || profile.username))}</div>`;
}

export function isOnline(profile) {
  if (!profile) return false;
  if (profile.privacy?.showLastSeen === false && profile.uid !== state.user?.uid) return false;
  const t = toMillis(profile.lastSeen);
  // Presence heartbeat har 5 minute me jata hai (free plan par writes
  // bachane ke liye), isliye "online" ki seema 6 minute rakhi hai.
  return t > 0 && Date.now() - t < 6 * 60 * 1000;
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
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  if (sameDay) return time;
  if (yesterday) return `Kal ${time}`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) + `, ${time}`;
}

export function fmtAgo(ts) {
  const ms = toMillis(ts);
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60e3) return "abhi";
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} min pehle`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} ghante pehle`;
  return fmtTime(ts);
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
  if (uid === state.user?.uid) return "Aap";
  const p = state.users.get(uid);
  return p?.name || p?.username || "Dost";
}

export function toast(message, isError = false) {
  const root = $("#toast-root");
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

// Modal sheet kholta hai; band karne ka function return karta hai.
export function openModal(html) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-backdrop"><div class="modal-sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const backdrop = $(".modal-backdrop", root);
  const close = () => { root.innerHTML = ""; };
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  $$("[data-close-modal]", root).forEach((b) => b.addEventListener("click", close));
  return { root, close };
}

export function confirmModal(title, body, confirmLabel = "Haan, karo") {
  return new Promise((resolve) => {
    const { root, close } = openModal(`
      <div class="modal-title">${esc(title)}</div>
      <p class="muted" style="line-height:1.55;margin-bottom:18px">${esc(body)}</p>
      <div class="row" style="gap:10px">
        <button class="btn btn-ghost grow" data-no>Cancel</button>
        <button class="btn btn-danger grow" data-yes>${esc(confirmLabel)}</button>
      </div>`);
    $("[data-no]", root).onclick = () => { close(); resolve(false); };
    $("[data-yes]", root).onclick = () => { close(); resolve(true); };
  });
}

// Photo/video full-screen viewer (download button ke saath).
export function openMediaViewer(url, type, title = "") {
  const root = $("#modal-root");
  const media = type === "video"
    ? `<video src="${esc(url)}" controls autoplay playsinline></video>`
    : `<img src="${esc(url)}" alt="${esc(title)}" />`;
  root.innerHTML = `
    <div class="viewer">
      <div class="viewer-head">
        <button class="icon-btn" data-close aria-label="Band karo">${icon("back")}</button>
        <div class="grow ellipsis"><b>${esc(title)}</b></div>
        <a class="btn btn-ghost btn-sm" href="${esc(url)}" target="_blank" rel="noopener" download>Download</a>
      </div>
      <div class="viewer-body">${media}</div>
    </div>`;
  $("[data-close]", root).onclick = () => { root.innerHTML = ""; };
}

// In-app notification banata hai (dusre user ke liye).
export async function notify(toUid, type, title, body, refId = "") {
  if (!toUid || toUid === state.user?.uid) return;
  try {
    await addDoc(collection(db, "notifications"), {
      to: toUid, actorId: state.user.uid, type, title, body, refId,
      read: false, createdAt: serverTimestamp(),
    });
  } catch (e) { console.warn("notification fail", e); }
}

// Free (Spark) plan ke hisaab se limits. Photo upload se pehle device
// par compress ho jati hai, isliye raw photo ki limit thodi zyada hai;
// asal upload aam taur par kuch sau KB ka hota hai.
export const LIMITS = { photo: 15 * 1024 * 1024, video: 20 * 1024 * 1024, file: 10 * 1024 * 1024 };

export function mediaKind(file) {
  if (file.type.startsWith("image/")) return "photo";
  if (file.type.startsWith("video/")) return "video";
  return "file";
}

export function validateFile(file) {
  const kind = mediaKind(file);
  if (file.size > LIMITS[kind]) {
    const label = kind === "photo" ? "Photo" : kind === "video" ? "Video" : "File";
    const tip = kind === "video"
      ? " Chhota video bhejo — free storage jaldi bhar jata hai."
      : kind === "file"
        ? " Chhoti file bhejo — free storage ke liye ye limit hai."
        : "";
    throw new Error(`${label} bahut badi hai. Limit ${fmtSize(LIMITS[kind])} hai, ye file ${fmtSize(file.size)} ki hai.${tip}`);
  }
  return kind;
}

// Photo ko device par hi chhota karo (free storage + doston ka data
// bachane ke liye): sabse badi side maxDim tak, WebP/JPEG quality ~0.8.
// GIF/SVG waise hi rehte hain (animation/vector kharab na ho). Agar
// compressed file original se badi nikle ya kuch fail ho, to original
// file hi wapas milti hai — user ko kuch extra nahi dikhta.
export async function compressImage(file, maxDim = 1600) {
  if (!file?.type?.startsWith("image/")) return file;
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;
  try {
    let bitmap = null;
    let width = 0, height = 0;
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch (_) {
        bitmap = await createImageBitmap(file);
      }
      width = bitmap.width; height = bitmap.height;
    } else {
      const url = URL.createObjectURL(file);
      try {
        bitmap = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = url;
        });
        width = bitmap.naturalWidth; height = bitmap.naturalHeight;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (!width || !height) return file;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();

    const toBlob = (type) => new Promise((resolve) =>
      canvas.toBlob(resolve, type, 0.8));
    // WebP transparency bhi rakhta hai aur chhota bhi hota hai. Browser
    // WebP na bana paye to PNG (transparency wali) ya JPEG.
    let blob = await toBlob("image/webp");
    if (!blob || blob.type !== "image/webp") {
      blob = await toBlob(file.type === "image/png" ? "image/png" : "image/jpeg");
    }
    if (!blob || blob.size >= file.size) return file;
    const ext = blob.type === "image/webp" ? ".webp"
      : blob.type === "image/png" ? ".png" : ".jpg";
    const name = String(file.name || "photo").replace(/\.[^.]*$/, "") + ext;
    const out = new File([blob], name, { type: blob.type, lastModified: Date.now() });
    out._yariCompressed = true;
    return out;
  } catch (_) {
    return file;
  }
}

// Upload se pehle ki taiyaari: photo hai to compress, baaki waise hi.
export async function prepareUpload(file, { maxDim = 1600 } = {}) {
  if (file?._yariCompressed) return file;
  return compressImage(file, maxDim);
}

// Storage me upload + progress callback (0-100). Download URL return karta hai.
// Photo yahan bhi compress hoti hai, taaki koi upload point choot na jaye.
export async function uploadFile(path, file, onProgress, opts) {
  const prepared = await prepareUpload(file, opts);
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(ref(storage, path), prepared, { contentType: prepared.type });
    task.on("state_changed",
      (snap) => onProgress?.(Math.round((snap.bytesTransferred / snap.totalBytes) * 100)),
      (err) => reject(new Error(friendlyError(err))),
      async () => resolve(await getDownloadURL(task.snapshot.ref)));
  });
}

export function safeFileName(name) {
  return String(name || "file").replace(/[^\w.\-]+/g, "_").slice(-80);
}

export function friendlyError(err) {
  const code = err?.code || "";
  const map = {
    "auth/email-already-in-use": "Ye username pehle se liya hua hai. Koi aur username try karo.",
    "auth/invalid-credential": "Username ya password galat hai. Dobara check karo.",
    "auth/user-not-found": "Is username ka account nahi mila. Pehle account banao.",
    "auth/wrong-password": "Password galat hai.",
    "auth/weak-password": "Password kam se kam 6 characters ka hona chahiye.",
    "auth/too-many-requests": "Bahut zyada try ho gaya. Thodi der baad phir try karo.",
    "auth/network-request-failed": "Internet connection check karo aur dobara try karo.",
    "permission-denied": "Permission nahi mili. Shayad aap is chat/group ke member nahi ho, ya rules publish nahi hue.",
    "storage/unauthorized": "Upload ki permission nahi mili. Storage rules publish hue hain ya nahi, check karo.",
    "storage/quota-exceeded": "Storage full ho gaya hai (free limit khatm).",
    "unavailable": "Server se connect nahi ho pa raha. Internet check karo.",
  };
  return map[code] || err?.message || "Kuch galat ho gaya. Dobara try karo.";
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
  dots: '<circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="10" r="1.8"/><path d="m5 19 5-5 3 3 3-3 3 3"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
  file: '<path d="M6 2h8l4 4v16H6z"/><path d="M14 2v4h4"/>',
  heart: '<path d="M12 20.5S3 15 3 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 9 2.8C21 15 12 20.5 12 20.5z"/>',
  comment: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-5A8 8 0 1 1 21 12z"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/>',
  pin: '<path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  block: '<circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/>',
  eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18.5h2"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>',
  reply: '<path d="M9 17l-5-5 5-5"/><path d="M4 12h9a7 7 0 0 1 7 7v1"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15 7.5 10.5"/><path d="M4 19h16"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
};

export function icon(name) {
  const path = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
