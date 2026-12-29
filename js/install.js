// YARI — one-click "Install app / Add to Home Screen".
//
// beforeinstallprompt index.html ke sabse pehle inline script me
// pakda jata hai (window.__yariInstallPrompt), taaki module JS load
// hone se pehle event aaye to bhi miss na ho. Yahan usi deferred
// prompt ko ek click me chalaya jata hai:
//   Install button -> prompt() -> phone ka native install dialog.
// Prompt na mile (iPhone Safari, browser ne abhi criteria poora
// nahi mana, ya pehle mana kar diya tha) to button kuch-na-karne ke
// bajaye step-by-step instructions wala modal kholta hai.
// App pehle se installed ho (standalone mode) to button/banner
// kahin nahi dikhta.

import { $, $$, icon, openModal, toast } from "./core.js";
import { t } from "./i18n.js";

const DISMISS_KEY = "yari-install-dismissed-at";
const INSTALLED_KEY = "yari-app-installed";
const DISMISS_DAYS = 14; // band kiya to 2 hafte chup (pehle 3 din tha)

export function isAppInstalled() {
  try {
    if (window.matchMedia("(display-mode: standalone)").matches) return true;
    if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
    if (window.navigator.standalone === true) return true; // iOS Safari
    if (localStorage.getItem(INSTALLED_KEY) === "1") return true;
  } catch (_) { /* private mode — standalone check hi kaafi hai */ }
  return false;
}

export const canOneClickInstall = () => !!window.__yariInstallPrompt;

function bannerDismissedRecently() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch (_) { return false; }
}

// Install ho jane par saare banner/button turant hata do, aur
// prompt baad me aaye to button ka label one-click wala kar do.
let listenersOn = false;
function ensureInstallListeners() {
  if (listenersOn) return;
  listenersOn = true;
  window.addEventListener("appinstalled", () => {
    window.__yariInstallPrompt = null;
    try { localStorage.setItem(INSTALLED_KEY, "1"); } catch (_) {}
    $$("[data-install-wrap]").forEach((el) => el.remove());
    toast(t("YARI install ho gaya! Home screen par dekho."));
  });
  window.addEventListener("yari-install-available", () => {
    $$("[data-install-label]").forEach((el) => {
      el.textContent = t("Abhi install karo");
    });
  });
}
ensureInstallListeners();

// Ek click: native install dialog. Prompt na ho to instructions.
// Return: "accepted" | "dismissed" | "instructions"
export async function promptInstallOrHelp() {
  const prompt = window.__yariInstallPrompt;
  if (!prompt) {
    openInstallHelp();
    return "instructions";
  }
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    // Deferred prompt sirf ek baar chalta hai — use ke baad saaf karo.
    if (window.__yariInstallPrompt === prompt) window.__yariInstallPrompt = null;
    if (choice?.outcome === "accepted") {
      try { localStorage.setItem(INSTALLED_KEY, "1"); } catch (_) {}
      $$("[data-install-wrap]").forEach((el) => el.remove());
      toast(t("YARI install ho gaya! Home screen par dekho."));
      return "accepted";
    }
    // User ne native dialog band kar diya — kuch din banner mat
    // dikhao, lekin Settings/Login wala button hamesha rahega.
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (_) {}
    return "dismissed";
  } catch (_) {
    window.__yariInstallPrompt = null;
    openInstallHelp();
    return "instructions";
  }
}

// Prominent install banner/button. dismissible=true par × aata hai
// aur band karne par is device par kuch din nahi dikhta (banner
// ke liye). Login/Settings wala button dismissible nahi hota.
export function installBannerHTML({ dismissible = false } = {}) {
  if (isAppInstalled()) return "";
  if (dismissible && bannerDismissedRecently()) return "";
  return `
  <div class="install-banner" data-install-wrap>
    <img class="install-banner-icon" src="icons/icon-192.png" alt="" />
    <span class="grow">
      <b>${t("YARI app install karo")}</b><br>
      <span class="install-banner-sub">${t("Ek tap me phone par app lag jayega — home screen se seedha khulega.")}</span>
    </span>
    <button type="button" class="btn btn-primary btn-sm install-banner-btn" data-install-app>
      ${icon("download")}<span data-install-label>${canOneClickInstall() ? t("Abhi install karo") : t("Install karo")}</span>
    </button>
    ${dismissible ? `<button type="button" class="icon-btn install-banner-close" data-install-dismiss aria-label="${t("Band karo")}">×</button>` : ""}
  </div>`;
}

// Kisi bhi render ke baad banner/button ko bind karo.
export function bindInstall(root = document) {
  ensureInstallListeners();
  $$("[data-install-app]", root).forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try { await promptInstallOrHelp(); }
      finally { if (btn.isConnected) btn.disabled = false; }
    };
  });
  $$("[data-install-dismiss]", root).forEach((btn) => {
    btn.onclick = () => {
      try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (_) {}
      btn.closest("[data-install-wrap]")?.remove();
    };
  });
}

// Prompt na mile tab ke instructions: Android Chrome + iPhone Safari,
// selected language me. Prompt mil raha ho to yahan bhi one-click
// button sabse upar rehta hai.
export function openInstallHelp() {
  const canInstall = canOneClickInstall();
  const { root, close } = openModal(`
    <div class="modal-title">${icon("phone")} ${t("YARI app install karo")}</div>
    <p style="line-height:1.65;margin-bottom:12px">
      ${t("YARI ko phone par asli app ki tarah lagaya ja sakta hai — home screen par icon aa jayega, tap karte hi khul jayega, browser ki patti bhi nahi dikhegi.")}
    </p>
    ${canInstall ? `<button class="btn btn-primary btn-block" data-do-install>${icon("download")} ${t("Abhi install karo")}</button>
      <p class="muted small" style="margin:12px 0">${t("Ya khud bhi kar sakte ho:")}</p>` : ""}
    <div class="section-title" style="margin-top:6px">${t("Android (Chrome)")}</div>
    <ol class="setup-steps">
      <li>${t("Chrome me YARI ka link kholo.")}</li>
      <li>${t("Upar right corner me ⋮ (teen dot) menu dabao.")}</li>
      <li>${t("\"Add to Home screen\" ya \"Install app\" choose karo.")}</li>
      <li>${t("Naam YARI rehne do, Add / Install dabao.")}</li>
      <li>${t("Home screen par YARI ka icon aa jayega. Bas!")}</li>
    </ol>
    <div class="section-title" style="margin-top:6px">${t("iPhone (Safari)")}</div>
    <ol class="setup-steps">
      <li>${t("Safari me YARI ka link kholo.")}</li>
      <li>${t("Neeche Share button dabao.")}</li>
      <li>${t("\"Add to Home Screen\" choose karo.")}</li>
      <li>${t("Naam YARI rehne do, Add / Install dabao.")}</li>
      <li>${t("Home screen par YARI ka icon aa jayega. Bas!")}</li>
    </ol>
    <p class="muted small" style="line-height:1.55">
      ${t("Shortcut banne ke baad bhi login wahi rahega, dobara password nahi maangega (jab tak logout na karo).")}
    </p>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Samajh gaya")}</button>`);
  const btn = $("[data-do-install]", root);
  if (btn) btn.onclick = async () => {
    btn.disabled = true;
    const result = await promptInstallOrHelp();
    if (result === "accepted") close();
    else if (btn.isConnected) btn.disabled = false;
  };
}
