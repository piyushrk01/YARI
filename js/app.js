// YARI — bootstrap.
// Firebase config placeholder hai to setup screen dikhta hai (app toota
// hua nahi lagta). Config bharte hi asal app shuru ho jata hai.

import { isPlaceholderConfig } from "./firebase-config.js";
import { t, applyLanguage, getLanguage, loadLanguage } from "./i18n.js";
import { initErrorSafety, showFatalError } from "./safety.js";

// Error safety net sabse pehle: koi galti ho to blank screen nahi,
// dostana message + Refresh button (data safe rehta hai).
initErrorSafety();
// Smooth update: naya version taiyaar ho to banner, reload sirf
// user ke tap par (chat type karte waqt kabhi auto-reload nahi).
// Update check startup ke raaste me na aaye — browser khaali ho tab,
// aur update.js module bhi tabhi dynamic import ho (pehle load
// ke eager graph se bahar). Lekin page load ho chuka ho to
// turant shuru karo (update.js bhi readyState dekh kar load ka
// intezaar nahi karta — race fix).
function initUpdateFlow() {
  import("./update.js")
    .then((m) => m.initUpdateFlow())
    .catch(() => { /* update check fail ho to app bina ruke chale */ });
}
if (document.readyState === "complete") initUpdateFlow();
else if ("requestIdleCallback" in window) requestIdleCallback(() => initUpdateFlow(), { timeout: 3000 });
else setTimeout(initUpdateFlow, 1200);

// PWA install prompt index.html ke pehle inline script me pakda
// jata hai (window.__yariInstallPrompt) taaki event miss na ho;
// one-click install ka kaam js/install.js karta hai.

// Phone keyboard khulne par chat composer keyboard ke peeche na chhupe:
// visual viewport ki asal height CSS variable me rakho (iOS Safari ke liye
// khaas taur par, jahan fixed elements keyboard ke upar nahi uthte).
let lastVvh = 0;
let vvhQueued = false;
function syncVisualViewport() {
  // Keyboard khulne par resize events ki baarish hoti hai —
  // frame me ek baar, aur sirf jab height asal me badli ho.
  if (vvhQueued) return;
  vvhQueued = true;
  requestAnimationFrame(() => {
    vvhQueued = false;
    const h = Math.round(window.visualViewport
      ? window.visualViewport.height : window.innerHeight);
    if (Math.abs(h - lastVvh) < 2) return;
    lastVvh = h;
    document.documentElement.style.setProperty("--vvh", h + "px");
  });
}
syncVisualViewport();
if (window.visualViewport) window.visualViewport.addEventListener("resize", syncVisualViewport);
window.addEventListener("orientationchange", () => setTimeout(syncVisualViewport, 150));

// Service worker registration js/update.js me hai (smooth update
// flow ke saath: naya version banner se, reload user ke tap par).

function hideSplash() {
  const splash = document.getElementById("splash");
  if (splash) {
    splash.classList.add("gone");
    setTimeout(() => splash.remove(), 450);
  }
}

function showSetupScreen() {
  const el = document.getElementById("setup-screen");
  el.classList.remove("hidden");
  el.innerHTML = `
  <div class="auth-card">
    <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
    <div class="auth-title">YARI</div>
    <p class="auth-sub">${t("Doston ke liye private chat, photo, video, groups aur stories.")}</p>
    <div class="form-ok" style="text-align:center">
      <b>${t("App taiyaar hai — bas ek chhota sa setup baki hai.")}</b>
    </div>
    <p style="line-height:1.65">
      ${t("YARI me har user ka data pehle uske apne device par save hota hai, aur dost tak message pahunchane ke liye Firebase se sync hota hai. Admin ko ek baar Firebase project bana kar uski config is project ki {file} file me dalni hai. Uske baad ye page seedha login screen ban jayegi aur koi bhi dost account bana kar chat kar payega.", { file: '<code class="mono">js/firebase-config.js</code>' })}
    </p>
    <ol class="setup-steps">
      <li>${t("Firebase Console me naya project banao.")}</li>
      <li>${t("Authentication me {x} on karo.", { x: "<b>Email/Password</b>" })}</li>
      <li>${t("Firestore Database banao (Storage nahi chahiye — media Cloudinary par jata hai).")}</li>
      <li>${t("Web app add karke config copy karo aur {file} me paste karo.", { file: "<code>js/firebase-config.js</code>" })}</li>
      <li>${t("{rules} publish karo, aur media ke liye Cloudinary setup karke {file} bharo.", { rules: "<code>firestore.rules</code>", file: "<code>js/media-config.js</code>" })}</li>
    </ol>
    <p class="muted small" style="line-height:1.6">
      ${t("Poori step-by-step guide project ki {file} file me Hinglish me likhi hai. Setup ke baad is page ko refresh karna hi kaafi hai.", { file: '<code class="mono">README.md</code>' })}
    </p>
  </div>`;
  hideSplash();
}

if (isPlaceholderConfig) {
  applyLanguage(getLanguage()); // setup screen bhi save language me
  showSetupScreen();
} else {
  // Dictionary aur main module parallel load — pehla render
  // sahi language me, bina serial intezaar ke.
  Promise.all([import("./main.js"), loadLanguage(getLanguage())])
    .then(([m]) => m.startApp())
    .catch((err) => {
      // Language dictionary fail hona fatal nahi hai (Hinglish
      // fallback hai) — asal fatal sirf main module ka hai.
      console.error(err);
      showFatalError();
    });
}
