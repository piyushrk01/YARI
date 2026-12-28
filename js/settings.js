// YARI — user settings: hamesha save, kabhi reset nahi.
//
// Sidhant (user ki requirement): jo setting user ek baar choose kare
// — language, theme, privacy, notifications, chat pasand — wo kitni
// bhi baar logout/login kare, waisi hi rahe.
//
// Isliye har setting DO jagah save hoti hai:
//  1. Is device par: localStorage "yari-settings" (+ purane
//     "yari-language"/"yari-theme" keys, taaki login screen aur
//     page khulte hi sahi language/theme lage, flash na aaye).
//  2. Account me: Firestore users/{uid}/private/state.settings —
//     dusre phone par login karne par wahi settings milti hain.
//     Private subdoc hai, isliye dusre users settings padh nahi sakte.
// Dono me updatedAt (ms) rehta hai; login par jo zyada naya ho wahi
// jeet-ta hai aur dusri jagah bhi likh diya jata hai.
// Logout par kuch bhi saaf nahi hota. "Device data saaf karo" bhi
// language/theme pasand rakhta hai (local-data.js dekho).
//
// profile.privacy ek chhota public mirror hai — sirf wahi 3 fields
// jo dusre users ko chahiye (profileVisibility / showLastSeen /
// discoverable). Baaki settings (language, theme, story/post
// download pasand, notifications…) sirf private state me rehti hain.

import { db, doc, updateDoc, deleteField } from "./firebase-init.js";
import { savePrivateState } from "./private-state.js";
import { applyLanguage, normalizeLanguage } from "./i18n.js";
import { applyTheme, normalizeTheme } from "./themes.js";
import {
  applyAppearance, normalizeWallpaper, normalizeFont, normalizeFontSize,
} from "./appearance.js";

export const DEFAULT_SETTINGS = {
  language: "en",                 // default English
  theme: "midnight",
  // profileVisibility: "private" (default, sirf dost) ya "public"
  // (koi bhi logged-in user profile + public posts dekh sakta hai).
  // Profile PHOTO hamesha sabko dikhti hai, is setting se nahi rukti.
  // storyVisibility: story kaun DEKH sakta hai — "friends" (default,
  // sirf dost), "public" (koi bhi logged-in user), "private" (sirf
  // khud). storyDownload: original download kaun kar sakta hai —
  // "friends" (default), "public" (koi bhi), "none" (koi bhi nahi;
  // khud ki story hamesha download kar sakte ho).
  privacy: {
    showLastSeen: true, discoverable: true, profileVisibility: "private",
    storyVisibility: "friends", storyDownload: "friends",
    // postDownload: post ki photo/video original download kaun kar
    // sakta hai — "friends" (default), "public", "none" (sirf khud;
    // admin Admin Panel se download karta hai, normal UI me nahi).
    postDownload: "friends",
  },
  notifications: { messages: true, social: true },
  chat: {
    enterToSend: false, readReceipts: true, disappearingDefault: 0,
    // retentionDefaultDays: nayi chat ke messages kitne din rahenge
    // (1 / 3 / 7 / 15 — "kabhi delete nahi" option jaan-bujh kar
    // NAHI hai, max 15 din, taaki backend halka rahe).
    retentionDefaultDays: 7,
    // autoDownload: aayi photo/video khud device me save ho.
    // autoDownloadWifiOnly: sirf Wi-Fi par (data bache).
    autoDownload: false, autoDownloadWifiOnly: true,
  },
  appearance: { wallpaper: "none", wallpaperUrl: "", font: "simple", fontSize: 1 },
  updatedAt: 0,
};

const DEVICE_KEY = "yari-settings";

export const normalizeStoryVisibility = (v) =>
  ["public", "private"].includes(v) ? v : "friends";
export const normalizeStoryDownload = (v) =>
  ["public", "none"].includes(v) ? v : "friends";
// Post download ki choice bhi wahi 3 values rakhti hai.
export const normalizePostDownload = normalizeStoryDownload;
// Chat retention ke allowed din (min 24 ghante = 1 din, max 15 din).
export const RETENTION_DAYS = [1, 3, 7, 15];
export const normalizeRetentionDays = (v) =>
  RETENTION_DAYS.includes(Number(v)) ? Number(v) : 7;

function mergeSettings(base, patch) {
  const out = { ...base, ...(patch || {}) };
  out.privacy = { ...base.privacy, ...(patch?.privacy || {}) };
  out.privacy.profileVisibility =
    out.privacy.profileVisibility === "public" ? "public" : "private";
  out.privacy.storyVisibility = normalizeStoryVisibility(out.privacy.storyVisibility);
  out.privacy.storyDownload = normalizeStoryDownload(out.privacy.storyDownload);
  out.privacy.postDownload = normalizePostDownload(out.privacy.postDownload);
  out.notifications = { ...base.notifications, ...(patch?.notifications || {}) };
  out.chat = { ...base.chat, ...(patch?.chat || {}) };
  out.chat.retentionDefaultDays =
    normalizeRetentionDays(out.chat.retentionDefaultDays);
  out.chat.autoDownload = out.chat.autoDownload === true;
  out.chat.autoDownloadWifiOnly = out.chat.autoDownloadWifiOnly !== false;
  out.appearance = { ...base.appearance, ...(patch?.appearance || {}) };
  out.appearance.wallpaper = normalizeWallpaper(out.appearance.wallpaper);
  out.appearance.font = normalizeFont(out.appearance.font);
  out.appearance.fontSize = normalizeFontSize(out.appearance.fontSize);
  out.appearance.wallpaperUrl = String(out.appearance.wallpaperUrl || "");
  out.language = normalizeLanguage(out.language);
  out.theme = normalizeTheme(out.theme);
  out.updatedAt = Number(out.updatedAt) || 0;
  return out;
}

function readDeviceSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(DEVICE_KEY) || "null");
    if (raw && typeof raw === "object") return mergeSettings(DEFAULT_SETTINGS, raw);
    // Purana version: sirf alag keys the (yari-theme). Language ka
    // purana koi key nahi tha — default English hi rahega.
    const theme = localStorage.getItem("yari-theme");
    if (theme) return mergeSettings(DEFAULT_SETTINGS, { theme });
  } catch (_) { /* ignore */ }
  return { ...DEFAULT_SETTINGS };
}

let current = readDeviceSettings();

export function getSettings() { return current; }

function saveDevice(settings) {
  current = settings;
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(settings));
    localStorage.setItem("yari-language", settings.language);
    localStorage.setItem("yari-theme", settings.theme);
  } catch (_) { /* ignore */ }
}

// Settings screen par lagao (language + theme turant badalte hain).
export function applySettings(settings) {
  saveDevice(settings);
  applyTheme(settings.theme);
  applyLanguage(settings.language);
  applyAppearance(settings.appearance); // wallpaper + font (async, rukna nahi)
  return settings;
}

// Page khulte hi device wali settings lagao (login screen bhi sahi
// language/theme me dikhegi).
export function initSettings() {
  return applySettings(current);
}

// Dusre users ko sirf ye 3 privacy fields chahiye — mirror utna hi.
export const publicPrivacyMirror = (privacy) => ({
  profileVisibility: privacy?.profileVisibility === "public" ? "public" : "private",
  showLastSeen: privacy?.showLastSeen !== false,
  discoverable: privacy?.discoverable !== false,
});

async function writeProfile(uid, settings) {
  const mirror = {
    privacy: publicPrivacyMirror(settings.privacy),
    // Last seen band ho to purana public lastSeen + online bhi
    // hata do, warna raw profile doc se wo phir bhi padha ja
    // sakta tha aur online dot atka reh sakta tha.
    ...(settings.privacy?.showLastSeen === false
      ? { lastSeen: deleteField(), online: deleteField() } : {}),
  };
  // Asli settings private state me. Rules publish pending hon to
  // savePrivateState purane profile field me likh deta hai (feature
  // chalta rahe); migration baad me scrub kar degi.
  const ok = await savePrivateState(uid, { settings },
    { settings, theme: settings.theme, privacy: settings.privacy });
  if (ok) await updateDoc(doc(db, "users", uid), mirror);
}

// Ek ya zyada settings badlo: device + account dono me turant save.
// uid na ho (login screen par language badla) to sirf device par —
// signup/login ke baad reconcileSettings account me bhi pahuncha dega.
// Account sync fail hua ya nahi — UI isse dekh kar user ko bata
// sakta hai (privacy setting chup-chaap fail nahi honi chahiye).
export let settingsSyncFailed = false;
// Tez-tez toggle par purani async write nayi ko overwrite na kare:
// writes ek queue me ek ke baad ek chalte hain.
let writeQueue = Promise.resolve();
function queueWrite(uid, settings) {
  const run = writeQueue.then(() => writeProfile(uid, settings));
  writeQueue = run.catch(() => {});
  return run;
}

export async function updateSettings(uid, patch) {
  const next = mergeSettings(current, patch);
  next.updatedAt = Date.now();
  applySettings(next);
  settingsSyncFailed = false;
  if (uid) {
    try { await queueWrite(uid, next); }
    catch (_) { settingsSyncFailed = true; /* device par save hai, login par sync hoga */ }
  }
  return next;
}

// Login ke baad: account wali settings aur device wali settings me
// jo nayi ho wahi rakho, aur haari hui jagah ko bhi update kar do.
// Purane account jinke paas settings field nahi hai, unke theme/
// privacy top-level fields se settings ban jati hai.
export async function reconcileSettings(uid, profile, privateSettings = null) {
  const device = current;
  let account = null;
  const stored = (privateSettings && typeof privateSettings === "object")
    ? privateSettings
    : (profile?.settings && typeof profile.settings === "object"
      ? profile.settings : null);
  if (stored) {
    account = mergeSettings(DEFAULT_SETTINGS, stored);
  } else if (profile && (profile.theme || profile.privacy)) {
    account = mergeSettings(DEFAULT_SETTINGS, {
      theme: profile.theme || device.theme,
      privacy: profile.privacy || device.privacy,
      language: device.language,
      updatedAt: 0,
    });
  }
  if (!account) {
    // Bilkul naya account: device wali pasand account me daal do.
    const next = { ...device, updatedAt: Date.now() };
    applySettings(next);
    try { await writeProfile(uid, next); } catch (_) { /* ignore */ }
    return next;
  }
  if (device.updatedAt > account.updatedAt) {
    applySettings(device);
    try { await writeProfile(uid, device); } catch (_) { /* ignore */ }
    return device;
  }
  applySettings(account);
  return account;
}

// Signup ke time profile doc me daalne ke liye current settings.
export function settingsForNewProfile() {
  return { ...current, updatedAt: Date.now() };
}
