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
let bootDone = false;
let safetyOn = false;
// Ek hi galti baar-baar toast na bane: (1) wahi error object
// dobara aaye (window error + unhandledrejection dono) to
// identity se pehchano, (2) alag object par wahi message/code
// ho to signature se 60 second tak chup raho, (3) kul milakar
// bhi toast ki raftaar seemit hai (neeche toastThrottled).
const seenErrorObjects = new WeakSet();
const seenSignatures = new Map(); // signature -> aakhri samay
const toastTimes = [];

// App sahi se khul gaya — auto-reload flag saaf kar do taaki
// agli asal dikkat par ek auto-reload phir mil sake.
export function markBootOk() {
  bootDone = true;
  setTimeout(() => {
    try { sessionStorage.removeItem(AUTO_RELOAD_KEY); } catch (_) {}
  }, 5000);
}

// Error ki pehchan: code + naam + message ka pehla hissa.
function errorSignature(err) {
  if (!err) return "empty";
  const code = String(err.code || "");
  const name = String(err.name || "");
  const message = String(err.message || err || "").slice(0, 160);
  return `${code}|${name}|${message}`;
}

// True = ye galti abhi-abhi dikhayi ja chuki hai, dobara mat dikhao.
function alreadyReported(err) {
  if (err && (typeof err === "object" || typeof err === "function")) {
    if (seenErrorObjects.has(err)) return true;
    seenErrorObjects.add(err);
  }
  const sig = errorSignature(err);
  const now = Date.now();
  if (now - (seenSignatures.get(sig) || 0) < 60 * 1000) return true;
  seenSignatures.set(sig, now);
  if (seenSignatures.size > 80) {
    for (const [k, at] of seenSignatures) {
      if (now - at > 5 * 60 * 1000) seenSignatures.delete(k);
    }
  }
  return false;
}

function appLooksBlank() {
  // App shell (header/nav) screen par hai to screen blank nahi
  // hai — theme/language/render ki galti par poori fatal screen
  // ki jagah sirf toast aayega, app chalta rahega.
  const app = document.getElementById("app");
  if (app && !app.classList.contains("hidden")
      && app.innerHTML.trim().length > 0) return false;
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
  if (["unavailable", "deadline-exceeded", "cancelled", "aborted",
    "auth/network-request-failed", "auth/popup-closed-by-user",
    "auth/cancelled-popup-request", "auth/user-cancelled",
    "auth/too-many-requests",
  ].includes(code)) return true;
  if (err.name === "AbortError") return true;
  const message = String(err.message || err || "");
  return /ResizeObserver loop/.test(message)
    || /^Script error\.?$/.test(message.trim())
    || /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i
      .test(message);
}

// Koi hissa khud galti pakde (jaise theme/language/appearance
// lagana) to yahan report kare — wahi dedupe/throttle lagega,
// aur galti chhupi bhi nahi rahegi (console me dikhegi).
export function reportError(err) {
  if (isBenignError(err) || alreadyReported(err)) return;
  console.error("YARI error:", err);
  if (!bootDone || appLooksBlank()) onFatal();
  else toastThrottled();
}

export function initErrorSafety() {
  if (safetyOn) return; // dobara init = dobara listener = dobara toast
  safetyOn = true;
  window.addEventListener("error", (event) => {
    // Resource load errors (img/script) par app nahi rokna.
    if (event.target && event.target !== window) return;
    const err = event.error || event.message;
    if (isBenignError(err) || alreadyReported(err)) return;
    console.error("YARI error:", err);
    if (!bootDone || appLooksBlank()) onFatal();
    else toastThrottled();
  }, true);
  window.addEventListener("unhandledrejection", (event) => {
    if (isBenignError(event.reason)) {
      event.preventDefault(); // console me laal spam bhi nahi
      return;
    }
    if (alreadyReported(event.reason)) {
      event.preventDefault();
      return;
    }
    console.error("YARI unhandled rejection:", event.reason);
    if (!bootDone || appLooksBlank()) onFatal();
    else toastThrottled();
  });
}

function toastThrottled() {
  const now = Date.now();
  // Do toast ke beech kam se kam 30 second, aur 5 minute me
  // zyada se zyada 3 — galtiyon ki baarish ho tab bhi screen
  // popup se nahi bharegi.
  while (toastTimes.length && now - toastTimes[0] > 5 * 60 * 1000) {
    toastTimes.shift();
  }
  if (toastTimes.length >= 3) return;
  if (toastTimes.length && now - toastTimes[toastTimes.length - 1] < 30000) return;
  const root = document.getElementById("toast-root");
  if (!root) return;
  // Koi toast pehle se dikh raha ho (asal kaam wali jagah ne
  // friendly message diya hoga) to upar dusra popup nahi.
  if (root.querySelector(".toast")) return;
  toastTimes.push(now);
  const el = document.createElement("div");
  el.className = "toast error";
  el.textContent = t("Kuch gadbad ho gayi, lekin app chal raha hai. Dikkat rahe to refresh kar lo.");
  root.appendChild(el);
  setTimeout(() => el.classList.add("show"), 10);
  setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 300); }, 4000);
}
