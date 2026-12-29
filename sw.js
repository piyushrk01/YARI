// YARI service worker — local-first cache:
//   1) App shell (HTML/CSS/JS/icons) — offline bhi app khule.
//   2) Firebase SDK ki public JS files (gstatic) — offline app boot ho.
//   3) Dekhi hui photos (images) — dobara bina internet ke dikhein.
// Kabhi cache NAHI hota:
//   - Login/auth tokens aur Firebase API responses (private data ki
//     zimmedari Firestore ke device cache ki hai, service worker ki nahi)
//   - Video/audio (range requests hoti hain; cache karne se playback
//     bigad sakta hai) — video hamesha network se chalega.
//   - Chat ki photos (yari/chat folder): view-once photo ka URL
//     aam chat photo jaisa hi hota hai — na query me nishan hai, na
//     path me — isliye SW use alag pehchan hi nahi sakta. View-once
//     photo device cache me bach jaye, isse bachne ka ek hi pakka
//     raasta hai: poora chat folder cache se bahar rakho. Keemat
//     ye hai ki aam chat photo bhi offline cache nahi hogi (post/
//     story/profile photo cache hoti rahegi).

const SHELL_CACHE = "yari-shell-v34";
const SDK_CACHE = "yari-sdk-v1";
// v2: purane v1 cache me view-once/chat photos bach sakti thi —
// activate par v1 delete ho jayega (KEEP_CACHES me nahi hai).
const MEDIA_CACHE = "yari-media-v2";
const KEEP_CACHES = [SHELL_CACHE, SDK_CACHE, MEDIA_CACHE];
const MEDIA_MAX_ENTRIES = 300; // isse zyada photos par sabse purani hat ti hai

const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/app.js",
  "./js/firebase-config.js",
  "./js/firebase-init.js",
  "./js/core.js",
  "./js/auth.js",
  "./js/friends.js",
  "./js/chat.js",
  "./js/social.js",
  "./js/notifications.js",
  "./js/profile.js",
  "./js/local-data.js",
  "./js/main.js",
  "./js/media-config.js",
  "./js/media.js",
  "./js/themes.js",
  // admin.js shell me NAHI hai — sirf admin login par dynamic
  // import se aata hai (runtime cache me pad jata hai). Normal
  // user ke phone par admin code download hi nahi hota.
  "./js/private-state.js",
  "./js/i18n.js",
  "./js/i18n-en.js",
  "./js/i18n-hi.js",
  "./js/i18n-mai.js",
  "./js/i18n-bho.js",
  "./js/i18n-ru.js",
  "./js/settings.js",
  "./js/devices.js",
  "./js/install.js",
  "./js/appearance.js",
  "./js/history.js",
  "./js/version.js",
  "./js/update.js",
  "./js/safety.js",
  "./js/social-links.js",
  "./js/verification.js",
  "./js/snowfall.js",
  "./js/early.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon.svg",
  "./icons/logo-mark.svg",
];

// Install: naya shell download karo lekin khud activate MAT ho.
// Purana version bina dikkat chalta rahe; user banner par
// "Refresh karo" dabaye tab SKIP_WAITING message se activate ho.
// cache.addAll atomic hai — ek file fail ho to poora install
// fail, aur purana version hi chalta rehta hai (aadha update
// kabhi live nahi hota).
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL))
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      // Purane shell versions hatao, lekin photo/SDK cache rehne do.
      .then((keys) => Promise.all(keys
        .filter((k) => k.startsWith("yari-") && !KEEP_CACHES.includes(k))
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Media cache ko limit me rakho — sabse purani entries pehle hatao.
async function trimMediaCache(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MEDIA_MAX_ENTRIES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Video/audio aur range requests: bilkul mat chhedo, seedha network.
  if (request.headers.has("range") ||
      request.destination === "video" ||
      request.destination === "audio") {
    return;
  }

  // Dekhi hui photos (Cloudinary se aayi images): device par cache
  // karo taaki offline bhi dikhein. Cache ki chaabi me query string
  // NAHI rakha jata — sirf file ka path rakha hai.
  // View-once / chat photo pehchan: URL me view-once ka koi
  // nishan nahi hota (chat.js sab chat media yari/chat folder me
  // bhejta hai, preview sirf transformation badalta hai). Isliye
  // yari/chat folder ki har image cache-skip hai. Aage kabhi URL
  // me viewOnce query/path nishan aaye to wo bhi skip hoga.
  const isViewOnceOrChatImage =
    /(^|\/)yari\/chat(\/|$)/.test(url.pathname) ||
    /(^|\/)view[-_]?once(\/|$)/i.test(url.pathname) ||
    url.searchParams.has("viewOnce") ||
    url.searchParams.has("view-once");
  if (request.destination === "image" && isViewOnceOrChatImage &&
      (url.hostname === "res.cloudinary.com" ||
       url.hostname === "firebasestorage.googleapis.com" ||
       url.hostname === "storage.googleapis.com")) {
    // SW cache to band hai hi; browser ke HTTP cache me bhi photo
    // na bache, isliye no-store fetch — har baar seedha network.
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }
  const isStorageImage =
    request.destination === "image" &&
    !isViewOnceOrChatImage &&
    (url.hostname === "res.cloudinary.com" ||
     url.hostname === "firebasestorage.googleapis.com" ||
     url.hostname === "storage.googleapis.com");
  if (isStorageImage) {
    const cacheKey = new Request(url.origin + url.pathname);
    event.respondWith((async () => {
      const cache = await caches.open(MEDIA_CACHE);
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const res = await fetch(request);
      // opaque (status 0) response bhi cache hota hai — cross-origin
      // <img> aise hi aata hai. Error responses cache mat karo.
      if (res.ok || res.type === "opaque") {
        await cache.put(cacheKey, res.clone());
        trimMediaCache(cache);
      }
      return res;
    })());
    return;
  }

  // Firebase SDK ki public JS files: cache-first (URL me version hota
  // hai, isliye purani file galti se nahi chalegi). Isse bina internet
  // ke bhi app khul kar device cache wali chat dikha sakta hai.
  if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
    event.respondWith((async () => {
      const cache = await caches.open(SDK_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const res = await fetch(request);
      if (res.ok) await cache.put(request, res.clone());
      return res;
    })());
    return;
  }

  // Baaki saari Firebase/Google/Cloudinary API calls (auth, Firestore, upload
  // upload/download API): cache bilkul nahi, seedha network.
  if (
    url.hostname.endsWith("googleapis.com") ||
    url.hostname.endsWith("firebaseio.com") ||
    url.hostname.endsWith("gstatic.com") ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // version.json kabhi cache mat karo — update check hamesha
  // taaza file se ho.
  if (url.pathname.endsWith("/version.json")) return;

  // FAST STARTUP (v1.8.0): cache-first + background revalidate.
  // Pehle navigation aur har static file network-first thi —
  // app khulte waqt har JS/CSS file server ka intezaar karti thi,
  // isliye khulne me secondon lagte the. Ab shell cache se turant
  // khulta hai; naya version update flow (version.json check +
  // banner + naya SW cache) se aata hai, aadha update kabhi nahi.
  // Background fetch cache ko taaza rakhta hai taaki agli baar
  // aur bhi pakka mile. version.json upar hi cache se bahar hai.
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const key = request.mode === "navigate" ? "./index.html" : request;
    const cached = await cache.match(key, { ignoreSearch: true });
    const network = fetch(request)
      .then((res) => {
        if (res.ok) cache.put(key, res.clone()).catch(() => {});
        return res;
      })
      .catch(() => null);
    if (cached) {
      event.waitUntil(network); // peeche se taaza karo
      return cached;
    }
    const res = await network;
    return res || cache.match("./index.html");
  })());
});


// System notification par tap: app kholo/focus karo aur page ko
// batao kaunsi notification thi, taaki sahi chat/page khule.
// Ye asal background push NAHI hai — notification tabhi banta hai
// jab app khula/background tab me chal raha ho (notifications.js).
// App band ho tab push ke liye FCM + server chahiye (README dekho).
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({
      type: "window", includeUncontrolled: true,
    });
    const client = clients[0];
    if (client) {
      await client.focus();
      client.postMessage({
        type: "yari-notification-click",
        notifType: data.notifType || "",
        refId: data.refId || "",
      });
    } else {
      // App band tha: sahi page ke hash ke saath kholo, taaki
      // chat seedha wahi khule (route restore hash padhta hai).
      const target = (data.notifType === "message" || data.notifType === "group")
        && data.refId ? `./#/chat/${data.refId}`
        : (data.notifType === "friend_request" || data.notifType === "friend_accept")
          ? "./#/friends" : "./#/notifications";
      await self.clients.openWindow(target);
    }
  })());
});
