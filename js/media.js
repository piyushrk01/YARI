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

// Free tier ke hisaab se samajhdari wali limits. Original quality
// jaati hai, isliye video ki limit zyada rakhi hai lekin free
// storage/bandwidth jaldi bhar sakta hai — bade video soch kar bhejo.
export const LIMITS = {
  photo: 25 * 1024 * 1024,
  video: 100 * 1024 * 1024,
  file: 25 * 1024 * 1024,
  voice: 10 * 1024 * 1024,
};

// Story ki alag, sakht limits: story 24 ghante me database se hat
// jati hai lekin media file Cloudinary par reh sakti hai (unsigned
// upload se delete possible nahi), isliye free quota bachane ke liye
// story photo/video chhota rakha hai. Video story max 10 second.
export const STORY_LIMITS = {
  photo: 15 * 1024 * 1024,
  video: 25 * 1024 * 1024,
  videoSeconds: 10,
};

export function mediaKind(file) {
  if (!file) return "file";
  if (file.type?.startsWith("image/")) return "photo";
  if (file.type?.startsWith("video/")) return "video";
  if (file.type?.startsWith("audio/")) return "voice";
  return "file";
}

export function validateFile(file, kindHint) {
  const kind = kindHint || mediaKind(file);
  const limit = LIMITS[kind] || LIMITS.file;
  if (file.size > limit) {
    const label = { photo: t("Photo"), video: t("Video"), file: t("File"), voice: t("Voice message") }[kind];
    const tip = kind === "video"
      ? t("Chhota video bhejo — original quality jaati hai, free storage jaldi bharta hai.")
      : t("Chhoti file bhejo — free storage ke liye ye limit hai.");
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

// Original file upload karo (koi compression nahi).
// Return: { url, publicId, resourceType, format, bytes, fileName,
//           width, height, duration }
export function uploadMedia(file, { kind, folder = "yari", onProgress } = {}) {
  const k = kind || validateFile(file);
  if (!isMediaConfigured) return Promise.reject(new Error(MEDIA_PENDING_MSG));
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
          fileName: file.name || data.original_filename || "file",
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
              ? t("File Cloudinary ki free limit se badi hai. Chhoti file bhejo.")
              : t("Upload nahi ho paya. Internet check karke dobara try karo.")
              + (msg ? ` (${msg})` : "")));
      }
    };
    xhr.onerror = () => reject(new Error(t("Upload nahi ho paya. Internet check karke dobara try karo.")));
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
