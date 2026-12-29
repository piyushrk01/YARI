// YARI — device limit: ek account zyada se zyada 3 devices par
// (admin ke liye koi limit nahi).
//
// Kaise kaam karta hai:
//  - Har browser/device ka ek stable deviceId localStorage me rehta
//    hai (yari-device-id). Logout par deviceId nahi mitta, lekin
//    Firestore session doc hat jata hai taaki slot free ho jaye.
//  - Session: users/{uid}/devices/{deviceId} — label (browser/OS),
//    firstSeen, lastSeen (login par + har ~10 minute heartbeat,
//    sirf jab app dikh raha ho — free plan friendly).
//  - Login par: admin ho to bina limit; ye device pehle se ho to
//    allow; active devices (30 din ke andar lastSeen) 3 se kam hon
//    to register karke allow; warna entry block — dusri device ko
//    chupke se kick nahi karte, user ko saaf message + sirf logout.
//  - 30 din se purani (stale) devices count nahi hotin aur
//    best-effort saaf ho jati hain.
//  - Apni device session koi aur (Settings se khud dusri device par,
//    ya admin) hata de to is device par listener pakad leta hai aur
//    message ke saath logout ho jata hai.

import {
  auth, db, doc, collection, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, onSnapshot, serverTimestamp, signOut, writeBatch,
} from "./firebase-init.js";
import { $, esc, toast, toMillis } from "./core.js";
import { t } from "./i18n.js";

export const MAX_DEVICES = 3;
export const MAX_DEVICES_VERIFIED = 5; // blue tick feature (v2.0.0)
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 10 * 60 * 1000;

export function getDeviceId() {
  try {
    let id = localStorage.getItem("yari-device-id");
    if (!id) {
      id = (crypto?.randomUUID?.()
        || `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
      localStorage.setItem("yari-device-id", id);
    }
    return id;
  } catch (_) {
    // Private mode: is session ke liye ek id bana lo.
    if (!getDeviceId._fallback) {
      getDeviceId._fallback = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    }
    return getDeviceId._fallback;
  }
}

// Rough label: "Chrome · Android" jaisa. Sirf dikhane ke liye hai.
export function deviceLabel() {
  const ua = navigator.userAgent || "";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser/.test(ua) ? "Samsung Internet"
    : /Firefox\//.test(ua) ? "Firefox"
    : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : t("Browser");
  const os = /Android/.test(ua) ? "Android"
    : /iPhone|iPad|iPod/.test(ua) ? "iPhone/iPad"
    : /Windows/.test(ua) ? "Windows"
    : /Mac OS/.test(ua) ? "Mac"
    : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} · ${os}` : browser;
}

const devicesCol = (uid) => collection(db, "users", uid, "devices");
const deviceRef = (uid, deviceId = getDeviceId()) =>
  doc(db, "users", uid, "devices", deviceId);
const isActive = (d) => Date.now() - toMillis(d.lastSeen) < STALE_MS;

export async function listDevices(uid) {
  const snap = await getDocs(devicesCol(uid));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => toMillis(b.lastSeen) - toMillis(a.lastSeen));
}

export const activeDevices = (devices) => devices.filter(isActive);

// Login gate. Return { allowed, isAdmin, devices }.
// Rules publish hone se pehle devices collection par permission-
// denied aa sakta hai — tab entry rokna galat hoga, allow kar do
// (rules publish hote hi limit lagne lagegi).
export async function ensureDeviceAllowed(uid) {
  const myId = getDeviceId();
  try {
    const adminSnap = await getDoc(doc(db, "admins", uid)).catch(() => null);
    const isAdmin = !!adminSnap?.exists();
    const profileSnap = await getDoc(doc(db, "users", uid)).catch(() => null);
    const maxDevices = profileSnap?.data()?.verified === true ? MAX_DEVICES_VERIFIED : MAX_DEVICES;
    const devices = await listDevices(uid);
    const active = activeDevices(devices);
    const mine = devices.find((d) => d.id === myId);

    // Stale devices saaf karo (best-effort, apni wali chhod kar —
    // wo neeche taaza ho jayegi).
    devices.filter((d) => !isActive(d) && d.id !== myId)
      .forEach((d) => deleteDoc(deviceRef(uid, d.id)).catch(() => {}));

    if (!isAdmin && !mine && active.length >= maxDevices) {
      return { allowed: false, isAdmin, devices: active, maxDevices };
    }
    await setDoc(deviceRef(uid, myId), {
      deviceId: myId,
      label: deviceLabel(),
      firstSeen: mine?.firstSeen || serverTimestamp(),
      lastSeen: serverTimestamp(),
    }, { merge: true });
    return { allowed: true, isAdmin, devices: active };
  } catch (err) {
    if (err?.code === "permission-denied") {
      return { allowed: true, isAdmin: false, devices: [], rulesPending: true };
    }
    throw err;
  }
}

// Logout par apni session hatao taaki slot free ho. Watcher ko
// pehle band karo warna khud ka logout "device hataya gaya" lagega.
let suppressRemoval = false;
export async function removeOwnDeviceSession(uid) {
  suppressRemoval = true;
  stopDeviceHeartbeat();
  try { await deleteDoc(deviceRef(uid)); } catch (_) { /* ignore */ }
}

export async function removeDevice(uid, deviceId) {
  await deleteDoc(deviceRef(uid, deviceId));
}

// Admin: user ki saari devices reset karo.
export async function clearAllDevices(uid) {
  const snap = await getDocs(devicesCol(uid));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  return snap.size;
}

// Heartbeat: har ~10 minute lastSeen taaza (sirf app dikh raha ho).
let heartbeatTimer = null;
let heartbeatHandler = null;
export function startDeviceHeartbeat(uid) {
  stopDeviceHeartbeat();
  const beat = () => {
    if (document.visibilityState !== "visible") return;
    updateDoc(deviceRef(uid), { lastSeen: serverTimestamp() }).catch(() => {});
  };
  heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
  heartbeatHandler = () => { if (document.visibilityState === "visible") beat(); };
  document.addEventListener("visibilitychange", heartbeatHandler);
}
export function stopDeviceHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  if (heartbeatHandler) {
    document.removeEventListener("visibilitychange", heartbeatHandler);
    heartbeatHandler = null;
  }
}

// Apni session par nazar: koi aur hata de to message + logout.
export function watchOwnDevice(uid) {
  suppressRemoval = false;
  let seen = false;
  const unsub = onSnapshot(deviceRef(uid), async (snap) => {
    if (snap.exists()) { seen = true; return; }
    if (!seen || suppressRemoval) return;
    // Session hatayi gayi (dusri device ke Settings se ya admin ne).
    unsub();
    stopDeviceHeartbeat();
    toast(t("Is device ko account se hata diya gaya hai, isliye logout ho raha hai."), true);
    try { await signOut(auth); } catch (_) { /* ignore */ }
  }, () => { /* rules pending ho to chup raho */ });
  return unsub;
}

// Block screen: 3 devices pehle se active hain. Sirf logout ka rasta.
export function renderDeviceLimitScreen(devices = []) {
  const root = $("#auth-screen");
  root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">${t("Device limit poori ho gayi")}</div>
      <p class="auth-sub">${t("Ye account pehle se 3 devices par use ho raha hai. Ek account zyada se zyada 3 devices par chal sakta hai.")}</p>
      ${devices.length ? `<div class="card" style="text-align:left;margin-bottom:14px">
        ${devices.slice(0, MAX_DEVICES).map((d) => `
          <div class="setting-row"><span class="grow"><b>${esc(d.label || t("Device"))}</b></span></div>`).join("")}
      </div>` : ""}
      <p class="muted small" style="line-height:1.55;margin-bottom:16px">
        ${t("Kisi dusri device par YARI khol kar logout karo (ya wahan Settings → Meri devices se koi device hatao), phir yahan dobara login karo.")}
      </p>
      <button type="button" class="btn btn-primary btn-block" data-device-limit-logout>${t("Logout karo")}</button>
    </div>`;
  root.querySelector("[data-device-limit-logout]").onclick = async () => {
    try { await signOut(auth); } catch (_) { /* ignore */ }
  };
}
