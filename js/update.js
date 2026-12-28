// YARI — smooth update flow.
//
// Kaise kaam karta hai:
//  - Service worker naya version background me download karta hai
//    lekin khud se activate NAHI hota (sw.js install me
//    skipWaiting nahi hai). Purana version bina dikkat chalta
//    rehta hai; download fail ho to bhi purana hi chalta hai.
//  - Naya version taiyaar ho (SW "waiting") ya version.json me
//    bada version dikhe, to user ko chhota banner dikhta hai:
//    "Naya version aa gaya — Refresh karo".
//  - Refresh user ke tap par hi hota hai, ek hi baar. Chat type
//    karte waqt auto-reload kabhi nahi hota. Reload se
//    localStorage/IndexedDB (settings, drafts, offline chat)
//    safe rehta hai — sirf app code naya aata hai.
//  - "Baad me" dabane par banner is session ke liye chhup jata
//    hai; agli baar app khulne par phir dikhega.

import { t } from "./i18n.js";
import { APP_VERSION, isNewerVersion } from "./version.js";

let registration = null;
let bannerEl = null;
let dismissed = false;
let reloading = false;
let updateReady = false;

function showUpdateBanner() {
  if (dismissed || bannerEl || reloading) return;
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
    dismissed = true;
    bannerEl.remove();
    bannerEl = null;
  };
}

function applyUpdate() {
  if (reloading) return;
  reloading = true;
  const waiting = registration?.waiting;
  if (waiting) {
    // Naye SW ko activate karo; controllerchange par ek baar reload.
    waiting.postMessage({ type: "SKIP_WAITING" });
    // Agar controllerchange kisi wajah se na aaye to 3 second baad
    // khud reload kar do — user atka na rahe.
    setTimeout(() => location.reload(), 3000);
  } else {
    location.reload();
  }
}

async function checkVersionJson() {
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data && isNewerVersion(data.version, APP_VERSION)) {
      updateReady = true;
      // Naya SW download karne ko kaho; waiting ho jaye to banner
      // wahi se aayega, warna version banner hi dikha do.
      registration?.update().catch(() => {});
      setTimeout(showUpdateBanner, 1500);
    }
  } catch (_) { /* offline — chup raho, purana version chalta rahe */ }
}

export function initUpdateFlow() {
  if (!("serviceWorker" in navigator)) return;

  // Naya SW control le le to ek hi baar reload (loop protection).
  let controllerChanged = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (controllerChanged || !reloading) return;
    controllerChanged = true;
    location.reload();
  });

  window.addEventListener("load", async () => {
    try {
      registration = await navigator.serviceWorker.register("sw.js");
    } catch (err) {
      console.warn("Service worker register nahi hua:", err);
      return;
    }
    // Pehle se waiting update hai (pichli baar "Baad me" kiya tha).
    if (registration.waiting && navigator.serviceWorker.controller) {
      updateReady = true;
      showUpdateBanner();
    }
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        // "installed" + pehle se controller hai = naya version
        // taiyaar hai, purana abhi chal raha hai. Pehli install
        // par controller nahi hota, banner nahi dikhta.
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          updateReady = true;
          showUpdateBanner();
        }
        // Install fail ("redundant") ho to kuch mat karo —
        // purana version bina dikkat chalta rahega.
      });
    });

    // version.json check: abhi, phir har 30 minute, aur app
    // wapas screen par aane par (zyada se zyada 5 minute me ek).
    checkVersionJson();
    setInterval(checkVersionJson, 30 * 60 * 1000);
    let lastCheck = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastCheck < 5 * 60 * 1000) return;
      lastCheck = Date.now();
      registration?.update().catch(() => {});
      checkVersionJson();
    });
  });
}

export function isUpdateReady() { return updateReady; }
