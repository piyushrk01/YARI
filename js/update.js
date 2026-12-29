// YARI — smooth update flow (v1.2.1 popup fix).
//
// Purana bug: "Baad me" sirf session variable me yaad rehta tha,
// isliye refresh par banner phir aa jata tha. Aur waiting service
// worker hone par bina version check banner dikh jata tha — naya
// version aa jane ke baad bhi (waiting worker atka reh sakta hai).
//
// Naya niyam:
//  - Banner SIRF tab dikhega jab live version.json ka version
//    current APP_VERSION se bada ho AUR user ne usi version ko
//    "Baad me" na kiya ho.
//  - "Baad me" localStorage me us version ke naam save hota hai —
//    us version ke liye banner dobara kabhi nahi, refresh par bhi
//    nahi. Usse naya version aye tabhi phir dikhega.
//  - "Refresh karo" dabane par wo version "applied" mark ho jata
//    hai; refresh ke baad current == live ho to banner kabhi nahi.
//    Deploy lag se purana code load ho jaye tab bhi usi version ka
//    banner dobara nahi aayega.
//  - Waiting SW hai lekin live version naya nahi hai (atka hua /
//    same version) to use chup-chaap activate kar do, banner nahi.
//  - version.json fetch hamesha cache-bust + no-store.

import { t } from "./i18n.js";
import { APP_VERSION, isNewerVersion } from "./version.js";

const DISMISSED_KEY = "yari-update-dismissed";
const APPLIED_KEY = "yari-update-applied";

let registration = null;
let bannerEl = null;
let reloading = false;
let updateReady = false;
let pendingVersion = null; // live version jo banner dikha raha hai

function storedVersion(key) {
  try { return localStorage.getItem(key) || ""; } catch (_) { return ""; }
}
function storeVersion(key, version) {
  try { localStorage.setItem(key, version); } catch (_) { /* ignore */ }
}

// Is version ke liye banner dikhana hai ya nahi?
function shouldShowFor(version) {
  if (!version || !isNewerVersion(version, APP_VERSION)) return false;
  const dismissed = storedVersion(DISMISSED_KEY);
  if (dismissed && !isNewerVersion(version, dismissed)) return false;
  const applied = storedVersion(APPLIED_KEY);
  if (applied && !isNewerVersion(version, applied)) return false;
  return true;
}

function hideBanner() {
  bannerEl?.remove();
  bannerEl = null;
}

function showUpdateBanner(version) {
  if (bannerEl || reloading || !shouldShowFor(version)) return;
  pendingVersion = version;
  updateReady = true;
  bannerEl = document.createElement("div");
  bannerEl.className = "update-banner";
  bannerEl.setAttribute("role", "status");
  bannerEl.innerHTML = `
    <span class="update-banner-text">${t("Naya version aa gaya hai")}</span>
    <button type="button" class="btn btn-primary btn-sm" data-update-refresh>${t("Refresh karo")}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-update-later>${t("Baad me")}</button>`;
  document.body.appendChild(bannerEl);
  bannerEl.querySelector("[data-update-refresh]").onclick = applyUpdate;
  bannerEl.querySelector("[data-update-later]").onclick = () => {
    // Is version ko hamesha ke liye yaad rakho — refresh ke baad
    // bhi banner nahi aayega. Sirf isse naya version aye tab dikhega.
    if (pendingVersion) storeVersion(DISMISSED_KEY, pendingVersion);
    hideBanner();
  };
}

function applyUpdate() {
  if (reloading) return;
  reloading = true;
  if (pendingVersion) storeVersion(APPLIED_KEY, pendingVersion);
  hideBanner();
  const waiting = registration?.waiting;
  if (waiting) {
    try { waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
    setTimeout(() => location.reload(), 3000);
  } else {
    location.reload();
  }
}

// Live version padho (hamesha taaza, cache kabhi nahi).
async function fetchLiveVersion() {
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.version || null;
  } catch (_) {
    return null; // offline — chup raho
  }
}

async function checkForUpdate() {
  const live = await fetchLiveVersion();
  if (!live) return;
  if (!isNewerVersion(live, APP_VERSION)) {
    // Current version hi sabse naya hai — banner kabhi nahi.
    // Atka hua waiting worker hai to chup-chaap activate kar do
    // (reload nahi, banner nahi) taaki wo baar-baar na atke.
    hideBanner();
    updateReady = false;
    if (registration?.waiting && !reloading) {
      try { registration.waiting.postMessage({ type: "SKIP_WAITING" }); }
      catch (_) { /* worker ja chuka — banner/reload kuch nahi */ }
    }
    return;
  }
  // Naya version hai: SW ko download karne kaho aur banner dikhao
  // (dismissed/applied check showUpdateBanner ke andar hai).
  registration?.update().catch(() => {});
  showUpdateBanner(live);
}

let updateFlowStarted = false;

export function initUpdateFlow() {
  if (!("serviceWorker" in navigator) || updateFlowStarted) return;
  updateFlowStarted = true;

  let controllerChanged = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // Sirf tab reload jab user ne khud Refresh dabaya ho. Chup-chaap
    // activate hue worker par reload/banner kuch nahi.
    if (controllerChanged || !reloading) return;
    controllerChanged = true;
    location.reload();
  });

  const startRegistration = async () => {
    try {
      registration = await navigator.serviceWorker.register("sw.js");
    } catch (err) {
      console.warn("Service worker register nahi hua:", err);
      return;
    }
    // Waiting worker akela banner ki wajah nahi hai — pehle live
    // version se pakka karo ki sach me naya version hai.
    checkForUpdate().catch(() => {});
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          checkForUpdate().catch(() => {});
        }
      });
    });

    setInterval(checkForUpdate, 30 * 60 * 1000);
    let lastCheck = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastCheck < 5 * 60 * 1000) return;
      lastCheck = Date.now();
      registration?.update().catch(() => {});
      checkForUpdate().catch(() => {});
    });
  };

  // Race fix: app.js init ko idle/timeout par bulata hai — tab tak
  // window "load" ho chuka ho sakta hai, aur load listener kabhi
  // chalega hi nahi (SW register hi nahi hota tha). Load ho chuka
  // ho to turant register karo, warna load ka intezaar karo.
  if (document.readyState === "complete") startRegistration().catch(() => {});
  else window.addEventListener("load", () => startRegistration().catch(() => {}), { once: true });
}

export function isUpdateReady() { return updateReady; }
