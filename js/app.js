// YARI — bootstrap.
// Firebase config placeholder hai to setup screen dikhta hai (app toota
// hua nahi lagta). Config bharte hi asal app shuru ho jata hai.

import { isPlaceholderConfig } from "./firebase-config.js";

// PWA install prompt pakdo (Profile > shortcut me kaam aayega).
window.__yariInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  window.__yariInstallPrompt = e;
});

// Phone keyboard khulne par chat composer keyboard ke peeche na chhupe:
// visual viewport ki asal height CSS variable me rakho (iOS Safari ke liye
// khaas taur par, jahan fixed elements keyboard ke upar nahi uthte).
function syncVisualViewport() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty("--vvh", h + "px");
}
syncVisualViewport();
if (window.visualViewport) window.visualViewport.addEventListener("resize", syncVisualViewport);
window.addEventListener("orientationchange", () => setTimeout(syncVisualViewport, 150));

// Service worker (offline app shell + installable).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) =>
      console.warn("Service worker register nahi hua:", err));
  });
}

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
    <img class="auth-logo" src="icons/icon-192.png" alt="YARI" />
    <div class="auth-title">YARI</div>
    <p class="auth-sub">Doston ke liye private chat, photo, video, groups aur stories.</p>
    <div class="form-ok" style="text-align:center">
      <b>App taiyaar hai — bas ek chhota sa setup baki hai.</b>
    </div>
    <p style="line-height:1.65">
      YARI me har user ka data pehle uske apne device par save hota hai, aur
      dost tak message pahunchane ke liye Firebase se sync hota hai. Admin ko
      ek baar Firebase project bana kar uski config is project ki
      <code class="mono">js/firebase-config.js</code> file me dalni hai.
      Uske baad ye page seedha login screen ban jayegi aur koi bhi dost
      account bana kar chat kar payega.
    </p>
    <ol class="setup-steps">
      <li>Firebase Console me naya project banao (free).</li>
      <li>Authentication me <b>Email/Password</b> on karo.</li>
      <li>Firestore Database aur Storage banao.</li>
      <li>Web app add karke config copy karo aur
          <code>js/firebase-config.js</code> me paste karo.</li>
      <li><code>firestore.rules</code> aur <code>storage.rules</code> publish karo.</li>
    </ol>
    <p class="muted small" style="line-height:1.6">
      Poori step-by-step guide project ki <code class="mono">README.md</code> file me
      Hinglish me likhi hai. Setup ke baad is page ko refresh karna hi kaafi hai.
    </p>
  </div>`;
  hideSplash();
}

if (isPlaceholderConfig) {
  showSetupScreen();
} else {
  import("./main.js")
    .then((m) => m.startApp())
    .catch((err) => {
      console.error(err);
      showSetupScreen();
    });
}
