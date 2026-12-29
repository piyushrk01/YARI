// YARI — error safety net.
//
// Maksad: koi bhi JS galti ho, app blank safed screen par na
// atke. User ko dostana message + Refresh button dikhe, aur
// data (settings/drafts/offline chat) bilkul safe rahe.
//
//  - Boot ke waqt fatal error: ek baar khud auto-reload
//    (session flag se loop protection — dusri baar error aaye
//    to auto-reload nahi, sirf message + button).
//  - App chal raha ho aur beech me error aaye: screen waisi hi
//    rehti hai, sirf chhota toast. Blank tabhi mana jata hai
//    jab view/auth dono khaali hon.
//  - Firestore/rules mismatch wale errors yahan nahi aate —
//    wo main.js ke silent-retry pattern se sambhalte hain.

import { t } from "./i18n.js";

const AUTO_RELOAD_KEY = "yari-auto-reload-at";
let overlayShown = false;
let lastToastAt = 0;
let bootDone = false;

// App sahi se khul gaya — auto-reload flag saaf kar do taaki
// agli asal dikkat par ek auto-reload phir mil sake.
export function markBootOk() {
  bootDone = true;
  setTimeout(() => {
    try { sessionStorage.removeItem(AUTO_RELOAD_KEY); } catch (_) {}
  }, 5000);
}

function appLooksBlank() {
  const view = document.getElementById("view");
  const auth = document.getElementById("auth-screen");
  const setup = document.getElementById("setup-screen");
  const visible = (el) => el && !el.classList.contains("hidden")
    && el.innerHTML.trim().length > 0;
  return !visible(view) && !visible(auth) && !visible(setup);
}

export function showFatalError() {
  if (overlayShown) return;
  overlayShown = true;
  const splash = document.getElementById("splash");
  if (splash) splash.remove();
  const el = document.createElement("div");
  el.className = "fatal-error";
  el.innerHTML = `
    <div class="fatal-error-card">
      <img src="icons/logo-mark.svg" alt="" class="fatal-error-logo" />
      <h2>${t("Kuch gadbad ho gayi")}</h2>
      <p>${t("Fikr mat karo — aapka data, chats aur settings bilkul safe hain. Refresh karne se app dobara khul jayega.")}</p>
      <button type="button" class="btn btn-primary" data-fatal-reload>${t("Refresh karo")}</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelector("[data-fatal-reload]").onclick = () => location.reload();
}

function maybeAutoReloadOnce() {
  try {
    const last = Number(sessionStorage.getItem(AUTO_RELOAD_KEY) || 0);
    // Ek session me ek hi auto-reload; 1 minute ke andar dobara nahi.
    if (last && Date.now() - last < 60 * 1000) return false;
    if (last) return false;
    sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now()));
  } catch (_) { return false; }
  location.reload();
  return true;
}

function onFatal() {
  if (!bootDone && maybeAutoReloadOnce()) return;
  showFatalError();
}

// Ye galtiyan asal toot-phoot nahi hain: offline/server ka
// jhatka, user ka khud band kiya popup, browser ki jaani-pehchani
// ResizeObserver chetaavni. In par na console.error, na popup,
// na fatal screen — app cache se chalta rehta hai aur asal
// kaam wali jagah apna friendly message khud dikhati hai.
function isBenignError(err) {
  if (!err) return true;
  const code = String(err.code || "");
  if (["unavailable", "deadline-exceeded", "cancelled",
    "auth/network-request-failed", "auth/popup-closed-by-user",
    "auth/cancelled-popup-request", "auth/user-cancelled",
  ].includes(code)) return true;
  if (err.name === "AbortError") return true;
  const message = String(err.message || err || "");
  return /ResizeObserver loop/.test(message);
}

export function initErrorSafety() {
  window.addEventListener("error", (event) => {
    // Resource load errors (img/script) par app nahi rokna.
    if (event.target && event.target !== window) return;
    if (isBenignError(event.error || event.message)) return;
    console.error("YARI error:", event.error || event.message);
    if (!bootDone || appLooksBlank()) onFatal();
    else toastThrottled();
  }, true);
  window.addEventListener("unhandledrejection", (event) => {
    if (isBenignError(event.reason)) return;
    console.error("YARI unhandled rejection:", event.reason);
    if (!bootDone || appLooksBlank()) onFatal();
    else toastThrottled();
  });
}

function toastThrottled() {
  if (Date.now() - lastToastAt < 15000) return;
  const root = document.getElementById("toast-root");
  if (!root) return;
  // Koi toast pehle se dikh raha ho (asal kaam wali jagah ne
  // friendly message diya hoga) to upar dusra popup nahi.
  if (root.querySelector(".toast")) return;
  lastToastAt = Date.now();
  const el = document.createElement("div");
  el.className = "toast error";
  el.textContent = t("Kuch gadbad ho gayi, lekin app chal raha hai. Dikkat rahe to refresh kar lo.");
  root.appendChild(el);
  setTimeout(() => el.classList.add("show"), 10);
  setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 300); }, 4000);
}
