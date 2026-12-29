// YARI — media upload/download (Cloudinary, original quality).
//
// Sidhant: jo file user ne choose ki, wahi bina compress / re-encode
// kiye upload hoti hai. Screen par dikhane ke liye Cloudinary URL
// transformation se halki preview banti hai, lekin "Original
// download karo" hamesha asal file deta hai (fl_attachment), bina
// quality khoye. Message/post/story doc me secure_url + public_id +
// original filename + size + type save hota hai.

import {
  CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET, isMediaConfigured,
} from "./media-config.js";
import { fmtSize } from "./core.js";
import { t, onLanguageChange } from "./i18n.js";

export { isMediaConfigured };

const MEDIA_PENDING_KEY =
  "Photo/video bhejna abhi setup ho raha hai — media storage (Cloudinary) abhi connect nahi hua hai. Text chat, groups aur feed ke text post abhi bhi chal rahe hain. Admin setup pura karte hi media bhi chalne lagega.";
// Live binding: language badle to ye message bhi nayi language me ho jata hai.
export let MEDIA_PENDING_MSG = t(MEDIA_PENDING_KEY);
onLanguageChange(() => { MEDIA_PENDING_MSG = t(MEDIA_PENDING_KEY); });

// Har file ki size limit. Original quality jaati hai, isliye
// video ki limit zyada rakhi hai — bade video soch kar bhejo.
export const LIMITS = {
  photo: 25 * 1024 * 1024,
  video: 100 * 1024 * 1024,
  file: 25 * 1024 * 1024,
  voice: 10 * 1024 * 1024,
};

// Story ki alag, sakht limits: story 24 ghante me database se hat
// jati hai lekin media file media account par reh sakti hai
// (unsigned upload se delete possible nahi), isliye story
// photo/video chhota rakha hai. Video story max 10 second.
export const STORY_LIMITS = {
  photo: 15 * 1024 * 1024,
  video: 100 * 1024 * 1024, // 100 MB se kam (strict)
  videoSeconds: 15,
};

export function mediaKind(file) {
  if (!file) return "file";
  if (file.type?.startsWith("image/")) return "photo";
  if (file.type?.startsWith("video/")) return "video";
  if (file.type?.startsWith("audio/")) return "voice";
  return "file";
}

// Sirf ye types allowed hain (v1.6.1 abuse hardening). Executable,
// script, HTML, SVG jaise types band — wo dusre ke phone par khulkar
// nuksan kar sakte hain. Extension +
// MIME dono check hote hain; asal signature upload se pehle
// sniffFileSignature() me milaya jata hai.
const ALLOWED = {
  photo: { mimes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
           exts: ["jpg", "jpeg", "png", "gif", "webp"] },
  video: { mimes: ["video/mp4", "video/quicktime", "video/webm", "video/3gpp"],
           exts: ["mp4", "mov", "webm", "3gp"] },
  voice: { mimes: ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav",
                   "audio/x-wav", "audio/webm", "audio/aac"],
           exts: ["mp3", "m4a", "ogg", "opus", "wav", "webm", "aac"] },
  file: { mimes: ["application/pdf", "text/plain", "application/zip",
                  "application/msword",
                  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                  "application/vnd.ms-excel",
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                  "application/vnd.ms-powerpoint",
                  "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
          exts: ["pdf", "txt", "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx"] },
};
const fileExt = (file) =>
  (String(file?.name || "").split(".").pop() || "").toLowerCase();

// Rules me fileName max 200 akshar hai — lamba naam poora message
// batch gira deta tha. Naam extension bacha kar kaato, file reject
// mat karo.
export function truncateMediaFileName(name, max = 200) {
  const raw = String(name || "file");
  if (raw.length <= max) return raw;
  const dot = raw.lastIndexOf(".");
  const ext = dot > 0 && raw.length - dot <= 12 ? raw.slice(dot) : "";
  return raw.slice(0, Math.max(1, max - ext.length)) + ext;
}

export function validateFile(file, kindHint, opts = {}) {
  // v2.7.0 owner rule: video sirf story me allowed hai
  // (max 15 second, 100 MB se kam). Post/chat/profile me band.
  // Voice recording (audio) isse alag hai.
  const detected = mediaKind(file);
  const looksVideo = kindHint === "video" || detected === "video"
    || (/\.(mp4|mov|webm|3gp|mkv|avi)$/i.test(file?.name || "")
        && kindHint !== "voice");
  if (looksVideo && !opts.allowStoryVideo) {
    throw new Error(t("Video sirf story me chalega. Yahan sirf photo bhejo."));
  }
  const kind = kindHint || detected;
  const allow = ALLOWED[kind] || ALLOWED.file;
  const mime = String(file?.type || "").toLowerCase();
  // Voice recording ka naam aksar bina extension ka hota hai aur
  // MIME browser deta hai — dono me se ek sahi ho to chalega, lekin
  // dono galat hon to band. Photo/video/file me extension bhi chahiye
  // jab MIME khaali ho (kuch Android picker MIME nahi dete).
  const mimeOk = mime !== "" && allow.mimes.includes(mime);
  const extOk = allow.exts.includes(fileExt(file));
  if (!mimeOk && !extOk) {
    throw new Error(t("Ye file type allowed nahi hai. Photo, voice ya document bhejo."));
  }
  if (mime && !mimeOk && kind !== "file") {
    throw new Error(t("Ye file type allowed nahi hai. Photo, voice ya document bhejo."));
  }
  const limit = LIMITS[kind] || LIMITS.file;
  if (kind === "video" ? file.size >= limit : file.size > limit) {
    const label = { photo: t("Photo"), video: t("Video"), file: t("File"), voice: t("Voice message") }[kind];
    const tip = kind === "video"
      ? t("Chhota video bhejo — original quality jaati hai.")
      : t("Chhoti file bhejo.");
    throw new Error(
      t("{label} bahut badi hai. Limit {limit} hai, ye {size} ki hai.", {
        label, limit: fmtSize(limit), size: fmtSize(file.size),
      }) + " " + tip);
  }
  return kind;
}

// Cloudinary resource type: photo=image, video/voice=video (audio bhi
// Cloudinary me "video" type me jata hai), document/raw=file.
function resourceTypeFor(kind) {
  if (kind === "photo") return "image";
  if (kind === "video" || kind === "voice") return "video";
  return "raw";
}

// File ke pehle bytes se asal type milao — naam/MIME jhootha ho
// sakta hai. Sirf pehchane jaane wale formats par sakhti hai;
// document (zip-based docx/xlsx, txt) par signature hamesha pakka
// nahi hota, isliye wahan sirf executable/script signature band hai.
async function sniffFileSignature(file, kind) {
  let head;
  try {
    head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch (_) { return; }
  const hex = [...head].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ascii = String.fromCharCode(...head);
  const bad = () => {
    throw new Error(t("Ye file type allowed nahi hai. Photo, voice ya document bhejo."));
  };
  // Executable / script har haal me band (MZ, ELF, shebang, HTML).
  if (hex.startsWith("4d5a") || hex.startsWith("7f454c46")
      || ascii.startsWith("#!") || /^\s*</.test(ascii)) bad();
  if (kind === "photo") {
    const ok = hex.startsWith("ffd8ff")            // JPEG
      || hex.startsWith("89504e47")                // PNG
      || ascii.startsWith("GIF8")                  // GIF
      || (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP");
    if (!ok) bad();
  } else if (kind === "video" || kind === "voice") {
    const ok = ascii.slice(4, 8) === "ftyp"        // MP4/MOV/M4A/3GP
      || hex.startsWith("1a45dfa3")                // WebM/Matroska
      || ascii.startsWith("OggS") || ascii.startsWith("RIFF")
      || ascii.startsWith("ID3") || hex.startsWith("fffb")
      || hex.startsWith("fff3") || hex.startsWith("fff2");
    if (!ok) bad();
  } else if (fileExt(file) === "pdf" && !ascii.startsWith("%PDF")) {
    bad();
  }
}

// Upload rate limit (app-side): thode samay me bahut zyada upload
// rokta hai. Ye sirf app ka brake hai — unsigned preset jaanne
// wala bahar se phir bhi upload kar sakta hai (SECURITY.md).
const RATE_KEY = "yari-upload-rate";
let activeUploads = 0;
const uploadWaiters = [];
// Ek saath zyada se zyada 3 upload; chautha fail nahi hoga, queue
// me ruk kar chalega (multi-file + voice ek saath takrate the).
// Cancel (AbortSignal) par queue se hat jayega.
function acquireUploadSlot(signal) {
  if (signal?.aborted) {
    const err = new Error(t("Upload cancel kar diya."));
    err.code = "aborted";
    return Promise.reject(err);
  }
  if (activeUploads < 3) {
    activeUploads += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    uploadWaiters.push(waiter);
    signal?.addEventListener("abort", () => {
      const i = uploadWaiters.indexOf(waiter);
      if (i >= 0) {
        uploadWaiters.splice(i, 1);
        const err = new Error(t("Upload cancel kar diya."));
        err.code = "aborted";
        reject(err);
      }
    }, { once: true });
  });
}
function releaseUploadSlot() {
  const next = uploadWaiters.shift();
  if (next) next.resolve(); // slot seedha agle ko, count wahi
  else activeUploads = Math.max(0, activeUploads - 1);
}
function checkUploadRate(file) {
  const now = Date.now();
  let log = [];
  try { log = JSON.parse(localStorage.getItem(RATE_KEY) || "[]"); } catch (_) {}
  log = log.filter((e) => now - e.t < 60 * 60 * 1000);
  const recent = log.filter((e) => now - e.t < 10 * 60 * 1000);
  const hourBytes = log.reduce((s, e) => s + (e.b || 0), 0);
  if (recent.length >= 12
      || hourBytes + file.size > 250 * 1024 * 1024) {
    throw new Error(t("Bahut zyada upload ho gaya hai. Thodi der ruk kar dobara try karo."));
  }
  log.push({ t: now, b: file.size });
  try { localStorage.setItem(RATE_KEY, JSON.stringify(log.slice(-60))); } catch (_) {}
}

// Original file upload karo (koi compression nahi).
// Return: { url, publicId, resourceType, format, bytes, fileName,
//           width, height, duration }
export async function uploadMedia(file,
    { kind, folder = "yari", onProgress, signal, allowStoryVideo = false } = {}) {
  const k = validateFile(file, kind, { allowStoryVideo });
  if (!isMediaConfigured) throw new Error(MEDIA_PENDING_MSG);
  await sniffFileSignature(file, k);
  checkUploadRate(file);
  await acquireUploadSlot(signal);
  try {
    return await uploadMediaNow(file, k, folder, onProgress, signal);
  } finally {
    releaseUploadSlot();
  }
}

function uploadMediaNow(file, k, folder, onProgress, signal) {
  const resourceType = resourceTypeFor(k);
  const endpoint =
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/${resourceType}/upload`;

  const form = new FormData();
  form.append("file", file);
  form.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
  form.append("folder", folder);
  // Original filename Firestore doc me save hota hai (fileName),
  // download link usi naam se banta hai.

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", endpoint);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && data?.secure_url) {
        resolve({
          url: data.secure_url,
          publicId: data.public_id || "",
          resourceType: data.resource_type || resourceType,
          format: data.format || "",
          bytes: data.bytes || file.size,
          fileName: truncateMediaFileName(
            file.name || data.original_filename || "file"),
          width: data.width || 0,
          height: data.height || 0,
          duration: data.duration || 0,
        });
      } else {
        const msg = data?.error?.message || "";
        reject(new Error(
          /preset/i.test(msg)
            ? t("Media setup me gadbad hai (upload preset nahi mila). Admin ko Cloudinary settings check karni hongi.")
            : /file size|too large/i.test(msg)
              ? t("File bahut badi hai. Chhoti file bhejo.")
              : t("Upload nahi ho paya. Internet check karke dobara try karo.")
              + (msg ? ` (${msg})` : "")));
      }
    };
    xhr.onerror = () => reject(new Error(t("Upload nahi ho paya. Internet check karke dobara try karo.")));
    xhr.onabort = () => {
      const err = new Error(t("Upload cancel kar diya."));
      err.code = "aborted";
      reject(err);
    };
    if (signal) {
      if (signal.aborted) { xhr.abort(); return; }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(form);
  });
}

const isCloudinary = (url) =>
  typeof url === "string" && url.includes("res.cloudinary.com") && url.includes("/upload/");

// Screen par dikhane wali halki preview (original file server par
// waise ki waisi rehti hai). width = zyada se zyada chaudaai px.
export function previewUrl(url, width = 800) {
  if (!isCloudinary(url)) return url;
  return url.replace("/upload/", `/upload/w_${width},c_limit,q_auto,f_auto/`);
}

// Profile/group photo ke liye gol crop wali chhoti preview.
export function avatarUrl(url, size = 160) {
  if (!isCloudinary(url)) return url;
  return url.replace("/upload/", `/upload/w_${size},h_${size},c_fill,g_auto,q_auto,f_auto/`);
}

// Story video ki halki (compressed) preview stream: Cloudinary
// delivery transformation se width 720 tak + q_auto quality. Asal
// uploaded file server par original hi rehti hai aur "Original
// download" wahi deta hai — sirf story me dikhne wali stream halki
// hai, taaki data/bandwidth bache. (Unsigned preset se upload ke
// samay re-encode/eager transformation nahi lag sakta, isliye
// compression delivery par hai, upload par nahi.)
export function videoPreviewUrl(url, width = 720) {
  if (!isCloudinary(url)) return url;
  return url.replace("/upload/", `/upload/w_${width},c_limit,q_auto,f_auto,vc_auto/`);
}

// Video ka poster frame (thumbnail) — video chalaye bina preview.
export function videoPosterUrl(url, width = 640) {
  if (!isCloudinary(url)) return "";
  return url
    .replace("/upload/", `/upload/so_0,w_${width},c_limit,q_auto,f_jpg/`)
    .replace(/\.[a-z0-9]+(\?.*)?$/i, ".jpg");
}

// Original quality download link. fl_attachment browser ko file
// download karne par majboor karta hai, asal filename ke saath,
// bina koi transformation/quality loss ke.
export function originalDownloadUrl(url, fileName = "") {
  if (!url) return url;
  if (!isCloudinary(url)) return url;
  const safe = String(fileName || "")
    .replace(/\.[^.]*$/, "")
    .replace(/[^\w\- ]+/g, "_")
    .trim()
    .slice(0, 60);
  const flag = safe ? `fl_attachment:${encodeURIComponent(safe)}` : "fl_attachment";
  return url.replace("/upload/", `/upload/${flag}/`);
}
