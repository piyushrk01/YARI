// YARI — sabse pehle chalne wala chhota script (v2.1.0).
// Pehle ye teen inline script index.html me the; CSP ko sakht
// karne ke liye (script-src me 'unsafe-inline' hatana) inhe is
// alag file me le aaye. Kaam wahi hai:
//   1) beforeinstallprompt pakdo (one-click install ke liye)
//   2) saved theme/language/wallpaper/font pehle paint se pehle
//      lagao (flash na aaye)
//   3) splash tagline saved language me

// One-click install: beforeinstallprompt sabse pehle yahin pakdo,
    // taaki module JS load hone se pehle event aaye to miss na ho.
    // Install button (js/install.js) isi deferred prompt ko chalata hai.
    window.__yariInstallPrompt = null;
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      window.__yariInstallPrompt = e;
      window.dispatchEvent(new Event("yari-install-available"));
    });

// Theme/language flash rokne ke liye: saved pasand pehle hi laga do.
    // Default language English hai; saved choice logout ke baad bhi rehti hai.
    (function () {
      var THEMES = ["midnight", "amoled", "ocean", "sunset", "forest", "pearl", "rose", "glass", "flow", "royal"];
      try {
        var t = localStorage.getItem("yari-theme");
        if (t === "dark") t = "midnight";
        if (t === "light") t = "pearl";
        // Default theme AMOLED Black hai (saved pasand na ho to).
        if (THEMES.indexOf(t) < 0) t = "amoled";
        document.documentElement.dataset.theme = t;
        var lang = localStorage.getItem("yari-language");
        if (["en", "hi", "hinglish", "mai", "bho", "ru"].indexOf(lang) < 0) {
          try { lang = (JSON.parse(localStorage.getItem("yari-settings") || "{}") || {}).language; } catch (e2) {}
        }
        if (["en", "hi", "hinglish", "mai", "bho", "ru"].indexOf(lang) < 0) lang = "en";
        document.documentElement.lang = lang === "hinglish" ? "hi-Latn" : lang;
        document.documentElement.dataset.lang = lang;
        // Saved wallpaper + font bhi pehle hi lagao (flash na aaye).
        var appearance = {};
        try { appearance = (JSON.parse(localStorage.getItem("yari-settings") || "{}") || {}).appearance || {}; } catch (e3) {}
        // Glass pardarshita bhi pehle hi (20-90%, default 55):
        // --glass-alpha opacity factor hai, styles.css Glass rules
        // isi se guna karte hain. Galat value par default.
        var glassAlpha = Math.round(Number(appearance.glassAlpha));
        if (!(glassAlpha >= 20 && glassAlpha <= 90)) glassAlpha = 55;
        document.documentElement.style.setProperty(
          "--glass-alpha", String((100 - glassAlpha) / 100));
        var WALLPAPERS = ["none","midnight","ocean","sunset","forest","galaxy","geometric","dots","paper","neon","floral","custom"];
        document.documentElement.dataset.wallpaper =
          WALLPAPERS.indexOf(appearance.wallpaper) >= 0 ? appearance.wallpaper : "none";
        if (appearance.wallpaper === "custom" && appearance.wallpaperUrl) {
          document.documentElement.style.setProperty(
            "--chat-wallpaper-image", 'url("' + appearance.wallpaperUrl.replace(/"/g, "%22") + '")');
        }
        var FONTS = {
          rounded: ["Nunito:wght@400;700;800", '"Nunito", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          serif: ["Playfair+Display:wght@500;700;800", '"Playfair Display", Georgia, "Noto Sans Devanagari", serif'],
          handwritten: ["Caveat:wght@500;700", '"Caveat", cursive, "Noto Sans Devanagari", sans-serif'],
          typewriter: ["Space+Mono:wght@400;700", '"Space Mono", ui-monospace, monospace, "Noto Sans Devanagari", sans-serif'],
          display: ["Baloo+2:wght@500;700;800", '"Baloo 2", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          poppins: ["Poppins:wght@400;600;700", '"Poppins", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          inter: ["Inter:wght@400;600;700", '"Inter", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          lora: ["Lora:wght@400;600;700", '"Lora", Georgia, "Noto Sans Devanagari", serif'],
          "dancing-script": ["Dancing+Script:wght@500;700", '"Dancing Script", cursive, "Noto Sans Devanagari", sans-serif'],
          oswald: ["Oswald:wght@400;500;700", '"Oswald", "Arial Narrow", system-ui, "Noto Sans Devanagari", sans-serif'],
          rubik: ["Rubik:wght@400;500;700", '"Rubik", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          merriweather: ["Merriweather:wght@400;700;900", '"Merriweather", Georgia, "Noto Sans Devanagari", serif'],
          pacifico: ["Pacifico", '"Pacifico", cursive, "Noto Sans Devanagari", sans-serif'],
          quicksand: ["Quicksand:wght@400;500;700", '"Quicksand", "Segoe UI", system-ui, "Noto Sans Devanagari", sans-serif'],
          "jetbrains-mono": ["JetBrains+Mono:wght@400;700", '"JetBrains Mono", ui-monospace, monospace, "Noto Sans Devanagari", sans-serif']
        };
        var fontSize = Number(appearance.fontSize || localStorage.getItem("yari-font-size"));
        if ([0.9, 1, 1.15, 1.3].indexOf(fontSize) < 0) fontSize = 1;
        document.documentElement.style.setProperty("--font-scale", String(fontSize));
        document.documentElement.dataset.fontSize = String(fontSize);
        var fontId = appearance.font || localStorage.getItem("yari-font") || "simple";
        document.documentElement.dataset.font = FONTS[fontId] ? fontId : "simple";
        if (FONTS[fontId]) {
          document.documentElement.style.setProperty("--font", FONTS[fontId][1]);
          var link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = "https://fonts.googleapis.com/css2?family=" + FONTS[fontId][0] + "&display=swap";
          document.head.appendChild(link);
        }
      } catch (e) { document.documentElement.dataset.theme = "amoled"; }
    })();

document.addEventListener("DOMContentLoaded", function () {
  // Splash tagline saved language me (default English).
      (function () {
        var tags = { en: "For friends, with friends", hi: "दोस्तों के लिए, दोस्तों के साथ", hinglish: "Doston ke liye, doston ke saath", mai: "दोस्तक लेल, दोस्तक संग", bho: "दोस्त खातिर, दोस्त के साथे", ru: "Для друзей, вместе с друзьями" };
        var el = document.getElementById("splash-tag");
        if (el) el.textContent = tags[document.documentElement.dataset.lang] || tags.en;
      })();
});

// v3.0.8 atka-cache kill switch (app module se pehle): live
// version chal rahe version se naya ho AUR use lagane ki
// koshish pehle ho chuki ho (applied mark) phir bhi purana
// chal raha ho, to SW unregister + yari caches saaf + reload.
// Pehli baar mismatch par update.js ka normal flow chalega.
// Guard: ek version par 5 minute me ek hi kill (loop nahi).
(function () {
  try {
    if (!("serviceWorker" in navigator) || !("caches" in window)) return;
    var running = localStorage.getItem("yari-running-version") || "";
    if (!running) return;
    var newer = function (a, b) {
      var pa = String(a).split("."), pb = String(b).split(".");
      for (var i = 0; i < 3; i++) {
        var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
        if (x !== y) return x > y;
      }
      return false;
    };
    var mark = function (k) {
      try {
        var raw = localStorage.getItem(k) || "";
        if (raw.charAt(0) === "{") { var d = JSON.parse(raw); return { v: d.version || "", at: Number(d.at) || 0 }; }
        return { v: raw, at: 0 };
      } catch (e) { return { v: "", at: 0 }; }
    };
    fetch("version.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        var live = data && data.version;
        if (!live || !newer(live, running)) return;
        var applied = mark("yari-update-applied");
        if (!applied.v || newer(live, applied.v)) return; // pehli koshish update.js karega
        var kill = mark("yari-update-kill");
        if (kill.v === live && Date.now() - kill.at < 5 * 60 * 1000) return;
        localStorage.setItem("yari-update-kill",
          JSON.stringify({ version: live, at: Date.now() }));
        return navigator.serviceWorker.getRegistrations()
          .then(function (regs) {
            return Promise.all(regs.map(function (r) { return r.unregister().catch(function () {}); }));
          })
          .then(function () { return caches.keys(); })
          .then(function (keys) {
            return Promise.all(keys.filter(function (k) { return k.indexOf("yari-") === 0; })
              .map(function (k) { return caches.delete(k).catch(function () {}); }));
          })
          .then(function () {
            var url = new URL(location.href);
            url.searchParams.set("v", live);
            location.replace(url.toString());
          });
      })
      .catch(function () { /* offline — chup raho */ });
  } catch (e) { /* kill switch app ko kabhi na roke */ }
})();
