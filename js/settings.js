// YARI — user settings: hamesha save, kabhi reset nahi.
//
// Sidhant (user ki requirement): jo setting user ek baar choose kare
// — language, theme, privacy, notifications, chat pasand — wo kitni
// bhi baar logout/login kare, waisi hi rahe.
//
// Isliye har setting DO jagah save hoti hai:
//  1. Is device par, UID KE HISAAB SE ALAG: localStorage
//     "yari-settings:<uid>" har account ki apni copy rakhta hai,
//     aur "yari-settings" sirf login screen ke liye aakhri
//     language/theme yaad rakhta hai (usme ownerUid bhi rehta
//     hai). Shared device par dusra account login kare to pehle
//     user ki settings uske account par NAHI chadhti — reconcile
//     sirf usi uid ki device copy ko account se milata hai.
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
// discoverable / mentionPolicy). Baaki settings (language, theme, story/post
// download pasand, notifications…) sirf private state me rehti hain.

import { db, doc, updateDoc, deleteField } from "./firebase-init.js";
import { savePrivateState } from "./private-state.js";
import { applyLanguage, normalizeLanguage } from "./i18n.js";
import {
  applyTheme, normalizeTheme, applyGlassAlpha, normalizeGlassAlpha,
  GLASS_ALPHA_DEFAULT,
} from "./themes.js";
import {
  applyAppearance, normalizeWallpaper, normalizeFont, normalizeFontSize,
} from "./appearance.js";

export const DEFAULT_SETTINGS = {
  language: "en",                 // default English
  theme: "amoled", // default AMOLED Black (owner, v1.8.0)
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
    // mentionPolicy: mujhe @mention kaun kar sakta hai —
    // "everyone" (default, sab logged-in), "friends" (sirf
    // dost), "none" (koi nahi). Ye public mirror me bhi jata
    // hai taaki mention karne wale ko pehle se pata ho aur
    // rules bhi enforce kar saken.
    mentionPolicy: "everyone",
  },
  notifications: { messages: true, social: true, sound: true, vibration: true },
  chat: {
    enterToSend: false, readReceipts: true, disappearingDefault: 24,
    // retentionDefaultDays: nayi chat ke messages kitne din rahenge
    // (1 / 3 / 7 / 15 — "kabhi delete nahi" option jaan-bujh kar
    // NAHI hai, max 15 din, taaki backend halka rahe).
    retentionDefaultDays: 1,
    // autoDownload: aayi photo/video khud device me save ho.
    // autoDownloadWifiOnly: sirf Wi-Fi par (data bache).
    autoDownload: false, autoDownloadWifiOnly: true,
  },
  // glassAlpha: Glass theme ki pardarshita % (20–90, default 55 =
  // purana look). Sirf Glass theme par asar karta hai; dusre theme
  // par value yaad rehti hai taaki Glass par wapas aane par wahi mile.
  appearance: {
    wallpaper: "none", wallpaperUrl: "", font: "simple", fontSize: 1,
    glassAlpha: GLASS_ALPHA_DEFAULT,
    wallpaperBrightness: 100, accentColor: "",
    // snowfall: blue tick walo ki girti barf (default ON, kabhi
    // bhi Settings -> Blue tick se band kar sakte hain).
    snowfall: true,
  },
  updatedAt: 0,
};

const DEVICE_KEY = "yari-settings";
const deviceKeyForUid = (uid) => `${DEVICE_KEY}:${uid}`;

export const normalizeStoryVisibility = (v) =>
  ["public", "private"].includes(v) ? v : "friends";
export const normalizeStoryDownload = (v) =>
  ["public", "none"].includes(v) ? v : "friends";
// Post download ki choice bhi wahi 3 values rakhti hai.
export const normalizePostDownload = normalizeStoryDownload;
export const normalizeMentionPolicy = (v) =>
  ["friends", "none"].includes(v) ? v : "everyone";
// Chat retention ke allowed din (min 24 ghante = 1 din, max 15 din).
export const RETENTION_DAYS = [1, 3, 7];
export const normalizeRetentionDays = (v) =>
  Number(v) >= 7 ? 7 : RETENTION_DAYS.includes(Number(v)) ? Number(v) : 1;

function mergeSettings(base, patch) {
  const out = { ...base, ...(patch || {}) };
  out.privacy = { ...base.privacy, ...(patch?.privacy || {}) };
  out.privacy.profileVisibility =
    out.privacy.profileVisibility === "public" ? "public" : "private";
  out.privacy.storyVisibility = normalizeStoryVisibility(out.privacy.storyVisibility);
  out.privacy.storyDownload = normalizeStoryDownload(out.privacy.storyDownload);
  out.privacy.postDownload = normalizePostDownload(out.privacy.postDownload);
  out.privacy.mentionPolicy = normalizeMentionPolicy(out.privacy.mentionPolicy);
  out.notifications = { ...base.notifications, ...(patch?.notifications || {}) };
  out.notifications.sound = out.notifications.sound !== false;
  out.notifications.vibration = out.notifications.vibration !== false;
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
  out.appearance.glassAlpha = normalizeGlassAlpha(out.appearance.glassAlpha);
  out.appearance.wallpaperBrightness = Math.min(150, Math.max(40, Number(out.appearance.wallpaperBrightness) || 100));
  out.appearance.accentColor = /^#[0-9a-f]{6}$/i.test(out.appearance.accentColor || "") ? out.appearance.accentColor : "";
  out.appearance.snowfall = out.appearance.snowfall !== false;
  out.language = normalizeLanguage(out.language);
  out.theme = normalizeTheme(out.theme);
  out.updatedAt = Number(out.updatedAt) || 0;
  delete out.ownerUid; // device storage ka nishan, settings nahi
  return out;
}

function readStoredSettings(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    if (raw && typeof raw === "object") {
      return {
        settings: mergeSettings(DEFAULT_SETTINGS, raw),
        ownerUid: typeof raw.ownerUid === "string" ? raw.ownerUid : null,
      };
    }
  } catch (_) { /* ignore */ }
  return null;
}

function readDeviceSettings() {
  const stored = readStoredSettings(DEVICE_KEY);
  if (stored) return stored;
  try {
    // Purana version: sirf alag keys the (yari-theme). Language ka
    // purana koi key nahi tha — default English hi rahega.
    // Owner maloom nahi, isliye ye copy kisi uid ki nahi maani
    // jayegi (shared device par galat account par na chadhe).
    const theme = localStorage.getItem("yari-theme");
    if (theme) {
      return {
        settings: mergeSettings(DEFAULT_SETTINGS, { theme }),
        ownerUid: null,
      };
    }
  } catch (_) { /* ignore */ }
  return { settings: mergeSettings(DEFAULT_SETTINGS, {}), ownerUid: null };
}

// Sirf isi uid ki device copy — dusre user ki copy kabhi nahi.
function readUidSettings(uid) {
  if (!uid) return null;
  const stored = readStoredSettings(deviceKeyForUid(uid));
  if (stored && (!stored.ownerUid || stored.ownerUid === uid)) {
    return stored.settings;
  }
  // Nayi uid-key na ho lekin global copy par isi uid ka nishan ho
  // (persisted login, bina logout ke wapas aaya) to wahi copy iski hai.
  if (globalOwnerUid === uid) return current;
  return null;
}

const initialDevice = readDeviceSettings();
let current = initialDevice.settings;
let globalOwnerUid = initialDevice.ownerUid;
// Abhi kis uid ki settings screen par hain (login se pehle null).
let currentUid = null;

export function getSettings() { return current; }

function saveDevice(settings) {
  current = settings;
  globalOwnerUid = currentUid;
  try {
    const stored = JSON.stringify({ ...settings, ownerUid: currentUid });
    localStorage.setItem(DEVICE_KEY, stored);
    if (currentUid) localStorage.setItem(deviceKeyForUid(currentUid), stored);
    localStorage.setItem("yari-language", settings.language);
    localStorage.setItem("yari-theme", settings.theme);
  } catch (_) { /* ignore */ }
}

// Logout / account badalne par: screen par sirf language/theme/font
// rakho (login screen waisa hi dikhe), baaki privacy/chat pasand
// defaults par le jao taaki dusra user (ya naya signup) pehle user
// ki settings na le le. Har uid ki apni device copy waise ki waisi
// rehti hai — wahi user wapas login kare to reconcile use la dega.
export function resetSettingsForLogin() {
  const keep = {
    language: current.language,
    theme: current.theme,
    appearance: {
      font: current.appearance?.font,
      fontSize: current.appearance?.fontSize,
      glassAlpha: current.appearance?.glassAlpha,
    },
  };
  currentUid = null;
  return applySettings(mergeSettings(DEFAULT_SETTINGS, keep));
}

// Settings screen par lagao (language + theme turant badalte hain).
function paintSettings(settings) {
  applyTheme(settings.theme);
  // Glass pardarshita bhi turant (login/reconcile par bhi yahi
  // raasta hai, isliye dusre phone par bhi wahi sheesha milega).
  applyGlassAlpha(settings.appearance?.glassAlpha);
  applyLanguage(settings.language);
  applyAppearance(settings.appearance); // wallpaper + font (async, rukna nahi)
  return settings;
}
export function applySettings(settings) {
  saveDevice(settings);
  return paintSettings(settings);
}

// Page khulte hi device wali settings lagao (login screen bhi sahi
// language/theme me dikhegi). Yahan save NAHI karte — currentUid
// abhi maloom nahi, save karne se global copy ka ownerUid nishan
// mit jayega aur reconcile sahi uid ki copy pehchan nahi payega.
export function initSettings() {
  return paintSettings(current);
}

// Dusre users ko sirf ye 4 privacy fields chahiye — mirror utna hi.
export const publicPrivacyMirror = (privacy) => ({
  profileVisibility: privacy?.profileVisibility === "public" ? "public" : "private",
  showLastSeen: privacy?.showLastSeen !== false,
  discoverable: privacy?.discoverable !== false,
  mentionPolicy: normalizeMentionPolicy(privacy?.mentionPolicy),
});

async function writeProfile(uid, rawSettings) {
  // ownerUid sirf device storage ka nishan hai — account me kabhi nahi.
  const settings = { ...rawSettings };
  delete settings.ownerUid;
  const mirror = {
    privacy: publicPrivacyMirror(settings.privacy),
    // Last seen band ho to purana public lastSeen + online bhi
    // hata do, warna raw profile doc se wo phir bhi padha ja
    // sakta tha aur online dot atka reh sakta tha.
    ...(settings.privacy?.showLastSeen === false
      ? { lastSeen: deleteField(), online: deleteField() } : {}),
  };
  // Asli settings SIRF private state me. Private write fail ho to
  // purana legacy raasta (poori settings public profile doc me)
  // band hai — wahan se koi bhi signed-in user language/theme/
  // profileDetails padh sakta tha. Public doc me sirf 4-field
  // privacy mirror jata hai (wo dusro ko chahiye hi hai), aur
  // private fail ki khabar upar jaati hai taaki UI warning de.
  const ok = await savePrivateState(uid, { settings });
  await updateDoc(doc(db, "users", uid), mirror);
  if (!ok) throw new Error("settings-private-sync-failed");
}

// Ek ya zyada settings badlo: device + account dono me turant save.
// uid na ho (login screen par language badla) to sirf device par —
// signup/login ke baad reconcileSettings account me bhi pahuncha dega.
// Account sync fail hua ya nahi — UI isse dekh kar user ko bata
// sakta hai (privacy setting chup-chaap fail nahi honi chahiye).
export let settingsSyncFailed = false;
// Sync fail ki khabar sunne wale (profile.js toast dikhata hai).
// Pehle UI updateSettings() ke turant baad settingsSyncFailed
// padhta tha — write background me chalta hai, isliye us pal flag
// hamesha false hota tha aur warning kabhi dikhti hi nahi thi.
// Ab warning write ke asal result par, event se aati hai.
const syncFailListeners = new Set();
export function onSettingsSyncFailed(cb) {
  syncFailListeners.add(cb);
  return () => syncFailListeners.delete(cb);
}
// Har write ka number: purani write ka result nayi write ki
// haalat na badle (race). Sirf sabse nayi write hi flag/warning
// tay karti hai, aur account badal gaya ho to purani warning
// naye user ko nahi dikhti.
let syncSeq = 0;
// Tez-tez toggle par purani async write nayi ko overwrite na kare:
// writes ek queue me ek ke baad ek chalte hain.
let writeQueue = Promise.resolve();
// Saari pending writes khatm hone ka intezaar (logout/test ke liye).
export function flushSettingsSync() { return writeQueue; }
// Clock sanity: device ki ghadi aage ho to updatedAt bhavishya me
// chala jata tha aur wahi copy hamesha "nayi" jeet-ti rehti thi.
// Bhavishya wala timestamp (5 min se zyada aage) bharosa layak
// nahi — tulna me use 0 maano.
const saneUpdatedAt = (value, now = Date.now()) => {
  const at = Number(value) || 0;
  return at > now + 5 * 60 * 1000 ? 0 : at;
};
let lastQueuedUpdatedAt = 0;
function queueWrite(uid, settings) {
  // Purani (stale) write nayi ko overwrite na kare.
  if (saneUpdatedAt(settings.updatedAt)
      < saneUpdatedAt(lastQueuedUpdatedAt)) {
    return Promise.resolve();
  }
  lastQueuedUpdatedAt = settings.updatedAt;
  const run = writeQueue.then(() => writeProfile(uid, settings));
  writeQueue = run.catch(() => {});
  return run;
}

export async function updateSettings(uid, patch) {
  // Dusre uid ki settings screen par hon (account badla, reconcile
  // abhi nahi hua) to patch usi par mat lagao — isi uid ki device
  // copy ya defaults se shuru karo.
  let base = current;
  if (uid && uid !== currentUid) {
    base = readUidSettings(uid) || mergeSettings(DEFAULT_SETTINGS, {
      language: current.language, theme: current.theme,
    });
    currentUid = uid;
  }
  const next = mergeSettings(base, patch);
  // updatedAt hamesha aage badhe (ek hi ms me do change hon to
  // dusra pehle se naya maana jaye), lekin bhavishya wali ghadi
  // ka purana timestamp aage na ghaseete.
  const now = Date.now();
  const baseAt = saneUpdatedAt(base.updatedAt, now);
  next.updatedAt = Math.max(now, baseAt ? baseAt + 1 : 0);
  applySettings(next);
  if (uid) {
    // ATKA SCREEN FIX: account write ka intezaar mat karo.
    // Firestore write slow/offline ho to promise der tak atka
    // rehta tha aur modal/screen wahi ruk jati thi. Setting
    // device par turant lag chuki hai; account sync background
    // me hoga. Flag pehle se false NAHI karte — purani fail
    // haalat tabhi mitegi jab nayi write sach me sync ho jaye.
    const seq = ++syncSeq;
    queueWrite(uid, next).then(() => {
      if (seq === syncSeq && uid === currentUid) settingsSyncFailed = false;
    }).catch(() => {
      if (seq !== syncSeq || uid !== currentUid) return; // purani write
      settingsSyncFailed = true;
      syncFailListeners.forEach((cb) => { try { cb(); } catch (_) {} });
    });
  }
  return next;
}

// Login ke baad: account wali settings aur ISI UID ki device copy
// me jo nayi ho wahi rakho, aur haari hui jagah ko bhi update kar
// do. Dusre user ki device copy kabhi hisaab me nahi aati — shared
// device par pehle user ki privacy/chat pasand dusre ke account
// par nahi chadhegi. Purane account jinke paas settings field nahi
// hai, unke theme/privacy top-level fields se settings banti hai.
export async function reconcileSettings(uid, profile, privateSettings = null) {
  const device = readUidSettings(uid); // sirf isi uid ki copy, ya null
  currentUid = uid;
  let account = null;
  const stored = (privateSettings && typeof privateSettings === "object")
    ? privateSettings
    : (profile?.settings && typeof profile.settings === "object"
      ? profile.settings : null);
  if (stored) {
    account = mergeSettings(DEFAULT_SETTINGS, stored);
  } else if (profile && (profile.theme || profile.privacy)) {
    account = mergeSettings(DEFAULT_SETTINGS, {
      theme: profile.theme || current.theme,
      privacy: profile.privacy || DEFAULT_SETTINGS.privacy,
      language: current.language,
      updatedAt: 0,
    });
  }
  if (!account) {
    // Bilkul naya account: isi uid ki device copy ho to wahi,
    // warna sirf login screen par chuni language/theme — pehle
    // user ki privacy/chat pasand naye account me nahi jayegi.
    const base = device || mergeSettings(DEFAULT_SETTINGS, {
      language: current.language, theme: current.theme,
    });
    const next = { ...base, updatedAt: Date.now() };
    applySettings(next);
    try { await writeProfile(uid, next); } catch (_) { /* ignore */ }
    return next;
  }
  if (device && saneUpdatedAt(device.updatedAt)
      > saneUpdatedAt(account.updatedAt)) {
    applySettings(device);
    try { await writeProfile(uid, device); } catch (_) { /* ignore */ }
    return device;
  }
  applySettings(account);
  return account;
}

// Signup ke time profile doc me daalne ke liye settings. Login se
// pehle (currentUid null) sirf language/theme le jao — device par
// pehle user ki bachi privacy/chat pasand naye account ki nahi hai.
export function settingsForNewProfile() {
  if (currentUid) return { ...current, updatedAt: Date.now() };
  return {
    ...mergeSettings(DEFAULT_SETTINGS, {
      language: current.language, theme: current.theme,
    }),
    updatedAt: Date.now(),
  };
}
