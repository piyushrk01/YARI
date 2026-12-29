// YARI — device limit: ek account zyada se zyada 3 devices par
// (blue tick par 5, admin ke liye koi limit nahi).
//
// Kaise kaam karta hai (v2.3.0, audit #9):
//  - Har browser/device ka ek stable deviceId localStorage me rehta
//    hai (yari-device-id). Logout par deviceId nahi mitta, lekin
//    Firestore session doc hat jata hai taaki slot free ho jaye.
//  - Session doc ab SLOT doc hai: users/{uid}/devices/slot1..slot3
//    (verified: slot4/slot5 bhi). Rules sirf inhi ids par create
//    allow karte hain, isliye limit app ke bharose nahi, rules se
//    pakki hai — 3 se zyada session doc ban hi nahi sakta. Slot
//    dusri device tabhi le sakti hai jab purani 30 din stale ho.
//  - Purane (deviceId-id wale) session doc login par slot me
//    migrate ho jate hain aur purana doc hat jata hai.
//  - Login par: admin ho to bina limit; ye device pehle se ho to
//    allow; free/stale slot mile to claim karke allow; warna entry
//    block — dusri device ko chupke se kick nahi karte, user ko
//    saaf message + sirf logout.
//  - Apni session koi aur (Settings se khud dusri device par, ya
//    admin) hata de to is device par listener pakad leta hai aur
//    message ke saath logout ho jata hai.

import {
  auth, db, doc, collection, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, onSnapshot, serverTimestamp, signOut, writeBatch,
  runTransaction,
} from "./firebase-init.js";
import { $, esc, toast, toMillis } from "./core.js";
import { t } from "./i18n.js";

export const MAX_DEVICES = 3;
export const MAX_DEVICES_VERIFIED = 5; // blue tick feature (v2.0.0)
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 10 * 60 * 1000;
const SLOT_IDS = ["slot1", "slot2", "slot3", "slot4", "slot5"];
const isSlotId = (id) => SLOT_IDS.includes(id);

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

// Is device ka slot yaad rakho (heartbeat/watcher usi doc par).
let currentSlotId = null;
try { currentSlotId = localStorage.getItem("yari-device-slot") || null; } catch (_) {}
function rememberSlot(slotId) {
  currentSlotId = slotId;
  try {
    if (slotId) localStorage.setItem("yari-device-slot", slotId);
    else localStorage.removeItem("yari-device-slot");
  } catch (_) { /* private mode: memory me hi rahega */ }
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
const slotRef = (uid, slotId) => doc(db, "users", uid, "devices", slotId);
// Apni session doc: slot mila ho to wahi, warna purana deviceId doc.
const ownRef = (uid) =>
  doc(db, "users", uid, "devices", currentSlotId || getDeviceId());
const isActive = (d) => Date.now() - toMillis(d.lastSeen) < STALE_MS;

// id = asal deviceId (profile/settings UI "ye device" isse pehchanta
// hai), slotId = Firestore doc id.
export async function listDevices(uid) {
  const snap = await getDocs(devicesCol(uid));
  return snap.docs
    .map((d) => ({ ...d.data(), id: d.data().deviceId || d.id, slotId: d.id }))
    .sort((a, b) => toMillis(b.lastSeen) - toMillis(a.lastSeen));
}

export const activeDevices = (devices) => devices.filter(isActive);

// Login gate. Return { allowed, isAdmin, devices, maxDevices }.
// Permission-denied par entry BAND hai (fail-open nahi): pehle
// rules ki galti par limit chup-chaap hat jati thi aur kitni
// bhi devices chal jati thi. Sach screen par dikhega
// (rulesPending) aur sirf logout ka rasta rahega. Network
// (offline) wali galti alag hai — wo main.js sambhalta hai,
// kyunki offline me cache wali app khulni chahiye.
export async function ensureDeviceAllowed(uid) {
  const myId = getDeviceId();
  try {
    const adminSnap = await getDoc(doc(db, "admins", uid)).catch(() => null);
    const isAdmin = !!adminSnap?.exists();
    const profileSnap = await getDoc(doc(db, "users", uid)).catch(() => null);
    const maxDevices = profileSnap?.data()?.verified === true
      ? MAX_DEVICES_VERIFIED : MAX_DEVICES;
    const devices = await listDevices(uid);
    const active = activeDevices(devices);
    const mine = devices.find((d) => d.id === myId);

    // Stale purane (non-slot) docs saaf karo — slot wale stale
    // claim ke waqt khud reuse ho jayenge.
    devices.filter((d) => !isActive(d) && d.id !== myId && !isSlotId(d.slotId))
      .forEach((d) => deleteDoc(slotRef(uid, d.slotId)).catch(() => {}));

    if (mine && isSlotId(mine.slotId)) {
      rememberSlot(mine.slotId);
      await updateDoc(slotRef(uid, mine.slotId), {
        label: deviceLabel(), lastSeen: serverTimestamp(),
      }).catch(() => {});
      return { allowed: true, isAdmin, devices: active, maxDevices };
    }
    if (!isAdmin && !mine && active.length >= maxDevices) {
      return { allowed: false, isAdmin, devices: active, maxDevices };
    }

    // Slot claim transaction me: do device ek saath ek hi slot
    // na le lein. Admin ko saare 5 slot, verified ko 5, baaki 3.
    const slotCount = isAdmin ? SLOT_IDS.length : maxDevices;
    const claimed = await runTransaction(db, async (tx) => {
      const snaps = [];
      for (const slotId of SLOT_IDS.slice(0, slotCount)) {
        snaps.push([slotId, await tx.get(slotRef(uid, slotId))]);
      }
      const free = snaps.find(([, snap]) => !snap.exists()
        || snap.data().deviceId === myId
        || Date.now() - toMillis(snap.data().lastSeen) >= STALE_MS);
      if (!free) return null;
      const [slotId, snap] = free;
      const sameDevice = snap.exists() && snap.data().deviceId === myId;
      tx.set(slotRef(uid, slotId), {
        deviceId: myId,
        label: deviceLabel(),
        firstSeen: sameDevice ? snap.data().firstSeen : serverTimestamp(),
        lastSeen: serverTimestamp(),
      });
      return slotId;
    }).catch(() => null);

    if (claimed) {
      rememberSlot(claimed);
      // Purana deviceId-id wala doc migrate ho gaya — hata do.
      if (mine && !isSlotId(mine.slotId)) {
        deleteDoc(slotRef(uid, mine.slotId)).catch(() => {});
      }
      return { allowed: true, isAdmin, devices: active, maxDevices };
    }
    if (mine) {
      // Purana session doc pehle se hai lekin saare slot bhare
      // hain (migration ke samay ka overflow) — apni device ko
      // bahar mat karo; slot khaali hote hi agle login par
      // migrate ho jayegi.
      rememberSlot(null);
      return { allowed: true, isAdmin, devices: active, maxDevices };
    }
    if (isAdmin) {
      // Admin exempt: 5 slot bhi bhar jayein to purane tareeke ka
      // doc (rules admin ko allow karte hain).
      rememberSlot(null);
      await setDoc(ownRef(uid), {
        deviceId: myId, label: deviceLabel(),
        firstSeen: mine?.firstSeen || serverTimestamp(),
        lastSeen: serverTimestamp(),
      }, { merge: true }).catch(() => {});
      return { allowed: true, isAdmin, devices: active, maxDevices };
    }
    return { allowed: false, isAdmin, devices: active, maxDevices };
  } catch (err) {
    if (err?.code === "permission-denied") {
      return { allowed: false, isAdmin: false, devices: [],
        maxDevices: MAX_DEVICES, rulesPending: true };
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
  try { await deleteDoc(ownRef(uid)); } catch (_) { /* ignore */ }
  rememberSlot(null);
}

// deviceId se hatao (UI ke paas asal deviceId hota hai, slot nahi).
export async function removeDevice(uid, deviceId) {
  const devices = await listDevices(uid);
  const target = devices.find((d) => d.id === deviceId || d.slotId === deviceId);
  await deleteDoc(slotRef(uid, target ? target.slotId : deviceId));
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
    updateDoc(ownRef(uid), { lastSeen: serverTimestamp() }).catch(() => {});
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

// Apni session par nazar: koi aur hata de (ya slot kisi aur device
// ko mil jaye) to message + logout.
export function watchOwnDevice(uid) {
  suppressRemoval = false;
  const myId = getDeviceId();
  let seen = false;
  const unsub = onSnapshot(ownRef(uid), async (snap) => {
    if (snap.exists() && snap.data().deviceId === myId) { seen = true; return; }
    if (!seen || suppressRemoval) return;
    // Session hatayi gayi (dusri device ke Settings se ya admin ne).
    unsub();
    stopDeviceHeartbeat();
    rememberSlot(null);
    toast(t("Is device ko account se hata diya gaya hai, isliye logout ho raha hai."), true);
    try { await signOut(auth); } catch (_) { /* ignore */ }
  }, () => { /* rules pending ho to chup raho */ });
  return unsub;
}

// Block screen: devices pehle se active hain. Sirf logout ka rasta.
export function renderDeviceLimitScreen(devices = [], gate = {}) {
  const root = $("#auth-screen");
  const maxDevices = gate.maxDevices || MAX_DEVICES;
  root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">${gate.rulesPending
        ? t("Device check nahi ho paya") : t("Device limit poori ho gayi")}</div>
      <p class="auth-sub">${gate.rulesPending
        ? t("Suraksha check is samay poora nahi ho paya, isliye entry roki gayi hai. Thodi der baad dobara login karo, ya admin se kaho.")
        : t("Ye account pehle se {max} devices par use ho raha hai. Ek account zyada se zyada {max} devices par chal sakta hai.", { max: maxDevices })}</p>
      ${devices.length ? `<div class="card" style="text-align:left;margin-bottom:14px">
        ${devices.slice(0, maxDevices).map((d) => `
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
