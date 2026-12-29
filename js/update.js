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
//  - "Baad me" localStorage me version + samay save hota hai —
//    24 ghante tak banner chup rehta hai, uske baad wahi version
//    phir yaad dilata hai (hamesha ke liye band nahi hota, warna
//    user purane version par atka reh jata tha). Settings se
//    haath se check (checkForUpdateNow) dismissed ko nazarandaaz
//    karke turant banner dikha deta hai.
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
// v3.0.8 hard-kill guard: mismatch par cache/SW saaf karke
// reload, lekin loop na bane isliye ek version par kill ke
// beech kam se kam 5 minute ka antar (deploy lag me version.json
// pehle aur files baad me aa sakti hain).
const KILL_KEY = "yari-update-kill";
const RUNNING_KEY = "yari-running-version";
const KILL_GAP_MS = 5 * 60 * 1000;

let registration = null;
let bannerEl = null;
let reloading = false;
let updateReady = false;
let pendingVersion = null; // live version jo banner dikha raha hai

const DISMISS_QUIET_MS = 24 * 60 * 60 * 1000; // "Baad me" = 1 din chup

// { version, at } save hota hai. Purana format sirf version
// string tha — use at=0 maano, matlab quiet samay khatm, banner
// phir dikh sakta hai (purani "hamesha band" wali haalat khud
// theek ho jayegi).
function storedMark(key) {
  try {
    const raw = localStorage.getItem(key) || "";
    if (!raw) return { version: "", at: 0 };
    if (raw.startsWith("{")) {
      const data = JSON.parse(raw);
      return { version: data.version || "", at: Number(data.at) || 0 };
    }
    return { version: raw, at: 0 };
  } catch (_) { return { version: "", at: 0 }; }
}
function storeVersion(key, version) {
  try {
    localStorage.setItem(key, JSON.stringify({ version, at: Date.now() }));
  } catch (_) { /* ignore */ }
}

// Is version ke liye banner dikhana hai ya nahi?
function shouldShowFor(version) {
  if (!version || !isNewerVersion(version, APP_VERSION)) return false;
  const dismissed = storedMark(DISMISSED_KEY);
  if (dismissed.version && !isNewerVersion(version, dismissed.version)
      && Date.now() - dismissed.at < DISMISS_QUIET_MS) return false;
  // v3.0.8: applied mark banner nahi rokega. Pehle refresh ke
  // baad bhi purana version chalta raha to banner 1 ghanta chup
  // rehta tha aur user purane version par atka rehta tha.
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
    // "Baad me" = 24 ghante chup, hamesha ke liye band nahi.
    if (pendingVersion) storeVersion(DISMISSED_KEY, pendingVersion);
    hideBanner();
  };
}

// Naya worker installed (waiting) hone tak ruko. Pehle bina
// ruke reload ho jata tha: slow phone par shell download pura
// hone se pehle reload, purana shell phir chal gaya, aur
// applied mark ki wajah se 1 ghanta koi banner bhi nahi —
// yahi "reinstall ke baad bhi purana version" wala atka tha.
function waitForWaitingWorker(timeoutMs) {
  return new Promise((resolve) => {
    if (!registration) return resolve(null);
    if (registration.waiting) return resolve(registration.waiting);
    let done = false;
    const finish = (w) => { if (!done) { done = true; resolve(w); } };
    const watch = (worker) => {
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed") finish(registration.waiting || worker);
        if (worker.state === "redundant") finish(null);
      });
    };
    watch(registration.installing);
    registration.addEventListener("updatefound", () => watch(registration.installing));
    setTimeout(() => finish(registration.waiting || null), timeoutMs);
  });
}

// Permanent kill: SW unregister + saare yari caches delete +
// cache-bust reload. Agla load seedha network se taaza shell
// laayega. Guard: ek version par 5 minute me ek hi kill.
async function hardKillUpdate(version) {
  const kill = storedMark(KILL_KEY);
  if (kill.version === version && Date.now() - kill.at < KILL_GAP_MS) {
    showUpdateBanner(version);
    return;
  }
  storeVersion(KILL_KEY, version);
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
  } catch (_) { /* phir bhi cache saaf karke reload karo */ }
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("yari-"))
      .map((k) => caches.delete(k).catch(() => {})));
  } catch (_) { /* ignore */ }
  const url = new URL(location.href);
  url.searchParams.set("v", version);
  location.replace(url.toString());
}

async function applyUpdate() {
  if (reloading) return;
  reloading = true;
  const version = pendingVersion;
  if (version) storeVersion(APPLIED_KEY, version);
  hideBanner();
  try { await registration?.update(); } catch (_) {}
  const waiting = await waitForWaitingWorker(20000);
  if (waiting) {
    try { waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
    // controllerchange par reload hoga; na aaye to fallback.
    setTimeout(() => location.reload(), 4000);
  } else if (version) {
    // Naya worker mila hi nahi (install fail / atka cache):
    // purana shell zabardasti saaf karke taaza load karo.
    reloading = false;
    await hardKillUpdate(version);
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
  // v3.0.2: naya version khud lag jaye (ek baar, loop-guard ke
  // saath) — purana cached client naye rules se mismatch hokar
  // chat band nahi karega. Banner sirf tab jab auto-apply usi
  // version par pehle try ho chuka ho.
  const applied = storedMark(APPLIED_KEY);
  pendingVersion = live;
  if (applied.version && !isNewerVersion(live, applied.version)) {
    // Is version ko lagane ki koshish pehle ho chuki, phir bhi
    // purana version chal raha hai = atka hua cache. Banner ke
    // peeche mat chhupo — hard kill karo (5-min guard ke saath;
    // guard rokhe to banner dikhega).
    setTimeout(() => hardKillUpdate(live), 800);
    return;
  }
  setTimeout(applyUpdate, 800);
}

let updateFlowStarted = false;

export function initUpdateFlow() {
  if (!("serviceWorker" in navigator) || updateFlowStarted) return;
  updateFlowStarted = true;
  try { localStorage.setItem(RUNNING_KEY, APP_VERSION); } catch (_) {}

  let controllerChanged = false;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController && !reloading) return;
    // Sirf tab reload jab user ne khud Refresh dabaya ho. Chup-chaap
    // activate hue worker par reload/banner kuch nahi.
    if (controllerChanged) return;
    controllerChanged = true;
    location.reload();
  });

  const startRegistration = async () => {
    try {
      // updateViaCache none: sw.js kabhi HTTP cache se na aaye,
// warna naya worker dikhega hi nahi aur purana shell atka rahega.
      registration = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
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

// Settings se haath se update check: "Baad me" wali chuppi
// yahan nahi chalti — naya version ho to banner turant dikhao.
// Return: { status: "update", version } | { status: "latest",
// version } | { status: "offline" }.
export async function checkForUpdateNow() {
  const live = await fetchLiveVersion();
  if (!live) return { status: "offline", version: APP_VERSION };
  if (!isNewerVersion(live, APP_VERSION)) {
    return { status: "latest", version: APP_VERSION };
  }
  try { localStorage.removeItem(DISMISSED_KEY); } catch (_) {}
  // Haath se check = user abhi update chahta hai: banner ke
  // bajaye turant apply, atke to hard kill (guard yahan bhi hai).
  pendingVersion = live;
  hideBanner();
  applyUpdate().catch(() => {});
  return { status: "update", version: live };
}
