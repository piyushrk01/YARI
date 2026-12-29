// YARI service worker — local-first cache:
//   1) App shell (HTML/CSS/JS/icons) — offline bhi app khule.
//      Refresh par cached shell turant milta hai (cache-first,
//      network ka intezaar nahi); naya version sirf update
//      banner ke Refresh se aata hai (neeche atomic update note).
//   2) Firebase SDK ki public JS files (gstatic) — offline app boot ho.
//   3) Dekhi hui photos (images) — dobara bina internet ke dikhein.
//   4) Chuni hui non-English dictionary (runtime cache) —
//      pehli baar network, uske baad offline/fast.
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

const SHELL_CACHE = "yari-shell-v57";
const SDK_CACHE = "yari-sdk-v1";
// v2: purane v1 cache me view-once/chat photos bach sakti thi —
// activate par v1 delete ho jayega (KEEP_CACHES me nahi hai).
const MEDIA_CACHE = "yari-media-v2";
// Non-English dictionaries (hi/mai/bho/ru, kul ~643KB) shell
// precache me NAHI hain (v2.5.0 speed): zyada-tar user English
// (default) ya Hinglish (dictionary hi nahi) par hain, unke
// phone par ye download hi kyun hon. Jo language chuni jaye,
// uski dictionary pehli baar network se aakar is versioned
// runtime cache me pad jati hai; dusri baar cache-first
// (offline/fast) milti hai aur peeche-peeche taaza copy se
// badal bhi jati hai, taaki naye anuvaad atke na rahein.
// Dictionary purani/nayi shell se mix ho jaye to bhi surakshit
// hai: na mile key par Hinglish text khud dikhta hai (i18n.js).
// Format kabhi badle to is cache ka version badhao.
const DICT_CACHE = "yari-i18n-v1";
// Lazy module (profile/snowfall/verification/local-data) shell
// precache me nahi hain (v2.6.0 halka precache) — pehli baar
// network se aakar is cache me padte hain, phir cache-first.
// Cache ka naam shell version ke saath bandha hai, isliye naye
// shell ke saath purana lazy code mix nahi hoga (activate par
// purana cache delete ho jata hai).
const LAZY_CACHE = SHELL_CACHE.replace("yari-shell-", "yari-lazy-");
const KEEP_CACHES = [SHELL_CACHE, SDK_CACHE, MEDIA_CACHE, DICT_CACHE, LAZY_CACHE];
const LAZY_MODULES = [
  "./js/profile.js", "./js/snowfall.js",
  "./js/verification.js", "./js/local-data.js",
];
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
  "./js/main.js",
  "./js/media-config.js",
  "./js/media.js",
  "./js/themes.js",
  // admin.js shell ke saath atomic cache hota hai: phone par
  // purana shell + naya admin code mix hone se panel generic
  // error par ruk jata tha. File sirf admin login par execute
  // hoti hai; isme admin ki pehchan/secret nahi hai.
  "./js/admin.js",
  "./js/email.js",
  "./js/email-config.js",
  "./js/private-state.js",
  "./js/i18n.js",
  // Sirf English dictionary shell me hai (default language —
  // pehla load bina intezaar sahi language me). hi/mai/bho/ru
  // upar wale DICT_CACHE runtime cache se aati hain.
  "./js/i18n-en.js",
  "./js/settings.js",
  "./js/devices.js",
  "./js/install.js",
  "./js/appearance.js",
  "./js/history.js",
  "./js/version.js",
  "./js/update.js",
  "./js/safety.js",
  "./js/social-links.js",
  "./js/mentions.js",
  "./js/early.js",
  // Sirf chhota icon precache me; 512/maskable/apple icon
  // install ke samay browser khud laata hai (~190KB bachat).
  "./icons/icon-192.png",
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
  // v3.0.2: naya shell install hote hi activate ho — purana
  // cached client naye rules se takra kar chat nahi rokega.
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE)
      // cache:"reload": shell files HTTP cache se kabhi na aayein,
      // warna naye cache me purani JS pad jati aur version atka
      // rehta (reinstall ke baad bhi purana version dikha tha).
      .then((cache) => cache.addAll(
        SHELL.map((u) => new Request(u, { cache: "reload" }))))
      .catch(async (err) => {
        // Aadha download bacha ho to use saaf karo — purana
        // version (dusra cache) bina chhue chalta rahega, aur
        // agla update try saaf slate se hoga.
        await caches.delete(SHELL_CACHE);
        throw err;
      })
  );
});

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  // #46 Logout par dekhi hui photos ka media cache saaf karo —
  // shared device par agla user pehle ki photos offline na dekh
  // sake. Page logout se pehle ye message bheje:
  //   navigator.serviceWorker.controller?.postMessage(
  //     { type: "CLEAR_MEDIA_CACHE" })
  // Jawab MessageChannel port par milta hai (ho to), taaki page
  // saaf hone ka intezaar karke hi signOut kare.
  if (type === "CLEAR_MEDIA_CACHE" || type === "yari-clear-media-cache") {
    const done = caches.delete(MEDIA_CACHE)
      .then(() => true).catch(() => false);
    event.waitUntil(done.then((ok) => {
      const reply = { type: "MEDIA_CACHE_CLEARED", ok };
      if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
      else if (event.source) event.source.postMessage(reply);
    }));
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

  // admin.js shell cache se hi aayega (neeche isShellFile) —
  // purana shell + naya admin code mix nahi hoga.
  // Non-English dictionary: runtime cache-first. Cache me ho to
  // turant wahi do (offline bhi chalegi) aur peeche network se
  // taaza copy laakar cache badal do (agli baar nayi milegi).
  // Cache me na ho to network se laakar cache me daal do.
  // Dono fail (pehli baar + offline) to fetch error jayega —
  // i18n.js use pakad kar Hinglish fallback dikhata hai, app
  // rukti nahi.
  if (/\/js\/i18n-(hi|mai|bho|ru)\.js$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(DICT_CACHE);
      const cached = await cache.match(request, { ignoreSearch: true });
      const refresh = fetch(request, { cache: "no-cache" })
        .then(async (res) => {
          if (res.ok) await cache.put(request, res.clone());
          return res;
        });
      if (cached) {
        // Taaza copy ka intezaar page ko nahi karana; lekin SW
        // ko zinda rakho taaki cache sach me badal jaye.
        event.waitUntil(refresh.catch(() => {}));
        return cached;
      }
      return refresh;
    })());
    return;
  }

  // Lazy module: cache-first (is shell version ke cache se),
  // pehli baar network se laakar cache me daal do. Background
  // revalidate NAHI — warna naya code purane shell se mix ho
  // jata. Naya version = naya LAZY_CACHE, saaf slate.
  const scopeForLazy = new URL(self.registration.scope).pathname;
  const relForLazy = url.pathname.startsWith(scopeForLazy)
    ? "./" + url.pathname.slice(scopeForLazy.length) : "";
  if (LAZY_MODULES.includes(relForLazy)) {
    event.respondWith((async () => {
      const cache = await caches.open(LAZY_CACHE);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      const res = await fetch(request);
      if (res.ok) await cache.put(request, res.clone());
      return res;
    })());
    return;
  }

  // #45 Atomic update: shell SIRF is version ke cache se chalta
  // hai. Pehle background revalidate har file ko alag-alag network
  // se taaza karke usi cache me daal deta tha — naya version deploy
  // hote hi purana HTML + nayi JS (ya ulta) mix ho sakta tha, aur
  // waiting SW ke hote hue bhi aadha update live ho jata tha.
  // Ab cache me fetch ke time kuch likha hi nahi jata: naya
  // version sirf naye SW ke install (addAll, poora ya kuch nahi)
  // + user ke Refresh (SKIP_WAITING) se aata hai.
  // Shell se bahar ki same-origin file seedha network se —
  // cache me padkar mix nahi hogi.
  const scopePath = new URL(self.registration.scope).pathname;
  const relPath = url.pathname.startsWith(scopePath)
    ? "./" + url.pathname.slice(scopePath.length) : "";
  const isShellFile = SHELL.includes(relPath)
    || (relPath === "./" && request.mode === "navigate");
  if (!isShellFile && request.mode !== "navigate") return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const key = request.mode === "navigate" ? "./index.html" : request;
    const cached = await cache.match(key, { ignoreSearch: true });
    if (cached) return cached;
    // Cache miss sirf pehli baar (install abhi pura nahi) hota
    // hai — network se do, lekin cache me mat likho.
    try {
      return await fetch(request);
    } catch (_) {
      return cache.match("./index.html");
    }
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
