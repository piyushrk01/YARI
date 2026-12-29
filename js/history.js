// YARI — Android back button / swipe-back handling.
//
// Problem: phone par back dabane ya swipe-back karne se poori app
// band ho jati thi, kyunki app ek hi page hai aur browser history
// me kuch tha hi nahi.
//
// Fix: har "layer" khulne par ek history entry push hoti hai —
//   root (Home) -> tab/view -> chat room -> modal/picker/viewer
// Back dabane par sabse upar wali layer band hoti hai:
//   modal band -> chat room band (chat list) -> pichla tab -> Home.
// Sirf Home (root) par back dabane se app band hogi / browser
// pichle page par jayega. Installed PWA aur Chrome tab dono me
// yahi chalta hai, kyunki dono history API use karte hain.
//
// Programmatic close (button se modal/chat band karna) par entry
// sync-pop hoti hai taaki stack aur asal history hamesha milein.

let stack = [];        // [{ kind, view?, convId?, onPop? }]
let handlers = {};     // main.js se: applyView, closeChat, isChatOpen, currentView
let generation = 0;    // login/logout par badhta hai; purani entries skip
let suppressPops = 0;  // sync-pop ke popstate ko ignore karne ke liye
let pendingPushes = []; // sync-pop chal raha ho to push queue me

// ---------- Refresh restore (route yaad rakho) ----------
// Refresh karne par wahi page khule jahan the — home par na jaye.
// Route { view, chatId, profileUid } localStorage + sessionStorage
// aur URL hash (#/chats, #/chat/<id>, #/user/<uid>) teeno me rehta
// hai. Route ke saath uid bhi save hota hai: dusra user login kare
// to purana route kabhi restore nahi hota. Logout par clearRoute().
const ROUTE_KEY = "yari-route";
export const ROUTE_VIEWS = ["home", "chats", "friends", "groups",
  "profile", "notifications", "admin", "settings", "user"];
let routeUid = null;
let currentRoute = { view: "home", chatId: null, profileUid: null };

export function setRouteUid(uid) { routeUid = uid || null; }
export function getCurrentRoute() { return { ...currentRoute }; }

const safeId = (v) => (typeof v === "string" && /^[\w-]{1,128}$/.test(v) ? v : null);
export function normalizeRoute(route) {
  if (!route || typeof route !== "object") return null;
  return {
    view: ROUTE_VIEWS.includes(route.view) ? route.view : "home",
    chatId: safeId(route.chatId),
    profileUid: safeId(route.profileUid),
  };
}
export function routeToHash(route) {
  const r = normalizeRoute(route) || { view: "home" };
  if (r.profileUid) return `#/user/${r.profileUid}`;
  if (r.chatId) return `#/chat/${r.chatId}`;
  return `#/${r.view}`;
}
export function hashToRoute(hash = location.hash) {
  const m = String(hash || "").match(/^#\/(chat|user)\/([\w-]{1,128})$/);
  if (m) {
    return m[1] === "chat"
      ? { view: "chats", chatId: m[2], profileUid: null }
      : { view: "user", chatId: null, profileUid: m[2] };
  }
  const v = String(hash || "").match(/^#\/(\w+)$/);
  if (v && ROUTE_VIEWS.includes(v[1])) {
    return { view: v[1], chatId: null, profileUid: null };
  }
  return null;
}
function entryHash(entry) {
  if (entry.hash) return entry.hash;
  if (entry.kind === "chat" && entry.convId) return `#/chat/${entry.convId}`;
  if (entry.kind === "view" && entry.view === "user" && entry.profileUid) {
    return `#/user/${entry.profileUid}`;
  }
  if (entry.kind === "view" && entry.view) return `#/${entry.view}`;
  return location.hash || routeToHash(currentRoute); // modal: wahi hash
}

// Route ka hissa badlo (patch merge), teeno jagah save karo.
// Login screen par (routeUid na ho) kuch save nahi hota.
export function saveRoute(patch) {
  currentRoute = normalizeRoute({ ...currentRoute, ...patch }) || currentRoute;
  if (!routeUid) return currentRoute;
  const data = JSON.stringify({ uid: routeUid, ...currentRoute });
  try { localStorage.setItem(ROUTE_KEY, data); } catch (_) { /* ignore */ }
  try { sessionStorage.setItem(ROUTE_KEY, data); } catch (_) { /* ignore */ }
  try {
    history.replaceState(history.state, "",
      location.pathname + location.search + routeToHash(currentRoute));
  } catch (_) { /* ignore */ }
  return currentRoute;
}

// Refresh ke baad restore ke liye route padho. Hash aur stored
// route dono dekho: hash chat/profile batata hai, stored route
// uske neeche wala tab. Dusre uid ka route ho to saaf karke null.
export function readSavedRoute(uid) {
  let stored = null;
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(ROUTE_KEY);
      if (raw) { stored = JSON.parse(raw); break; }
    } catch (_) { /* ignore */ }
  }
  if (stored && stored.uid !== uid) { clearRoute(); return null; }
  const fromHash = hashToRoute();
  if (!stored && !fromHash) return null;
  const base = normalizeRoute(stored);
  // Hash sirf tab ka ho (#/chats) to wahi sach hai. Hash chat/user
  // ka ho to neeche wala tab stored route se aata hai (na ho to
  // chat ke liye Chats, profile ke liye Friends default hai).
  const route = !fromHash ? base
    : (fromHash.chatId || fromHash.profileUid)
      ? { view: base?.view || fromHash.view,
          // Chat ke upar profile khuli ho to hash profile ka hota
          // hai aur chat stored route me — dono wapas lao.
          chatId: fromHash.chatId || base?.chatId || null,
          profileUid: fromHash.profileUid || base?.profileUid || null }
      : fromHash;
  currentRoute = normalizeRoute(route);
  return { ...currentRoute };
}

export function clearRoute() {
  currentRoute = { view: "home", chatId: null, profileUid: null };
  try { localStorage.removeItem(ROUTE_KEY); } catch (_) { /* ignore */ }
  try { sessionStorage.removeItem(ROUTE_KEY); } catch (_) { /* ignore */ }
  try {
    history.replaceState(history.state, "",
      location.pathname + location.search);
  } catch (_) { /* ignore */ }
}

// Restore ke time back-stack sahi banao: Home (root) -> tab, phir
// chat/modal apni entry khud push karega. Refresh ke baad back
// dabane par chat -> list -> Home, app band nahi hogi.
export function seedHistory(entries) {
  generation += 1;
  suppressPops = 0;
  pendingPushes = [];
  stack = [];
  entries.forEach((entry, i) => {
    stack.push(entry);
    const stateObj = { yari: true, gen: generation, depth: i,
      kind: entry.kind, view: entry.view || null,
      profileUid: entry.profileUid || null,
      convId: entry.convId || null };
    try {
      const url = location.pathname + location.search + entryHash(entry);
      if (i === 0) history.replaceState(stateObj, "", url);
      else history.pushState(stateObj, "", url);
    } catch (_) { /* ignore */ }
  });
}

let historyOn = false;
export function initHistory(h) {
  handlers = h || {};
  if (!historyOn) {
    historyOn = true;
    window.addEventListener("popstate", onPopState);
  }
  resetHistory();
}

// Login/logout par: stack saaf, current entry root (Home) ban jati
// hai. Neeche padi purani entries generation mismatch se skip hongi.
export function resetHistory() {
  generation += 1;
  stack = [{ kind: "view", view: "home" }];
  suppressPops = 0;
  pendingPushes = [];
  try {
    // Hash rehne do — refresh restore usi se route padhta hai.
    // Logout par clearRoute() hash hata deta hai.
    history.replaceState(
      { yari: true, gen: generation, depth: 0, kind: "view", view: "home" },
      "", location.pathname + location.search + location.hash);
  } catch (_) { /* history API na mile to app bina back-stack chalega */ }
}

function doPush(entry) {
  stack.push(entry);
  try {
    history.pushState(
      { yari: true, gen: generation, depth: stack.length - 1,
        kind: entry.kind, view: entry.view || null,
        profileUid: entry.profileUid || null,
        convId: entry.convId || null },
      "", location.pathname + location.search + entryHash(entry));
  } catch (_) { /* ignore */ }
}

// Nayi layer khuli: history entry push karo. Modal ke upar modal
// (content replace hota hai) ya chat ke upar dusri chat ho to
// entry replace hoti hai, nayi nahi banti — back ek hi baar me
// sahi jagah le jayega.
export function pushHistory(entry) {
  const top = stack[stack.length - 1];
  if (top && entry.kind !== "view" && top.kind === entry.kind) {
    stack[stack.length - 1] = entry;
    return;
  }
  if (suppressPops > 0) { pendingPushes.push(entry); return; }
  doPush(entry);
}

// Layer button se band hui (back se nahi): uski history entry bhi
// hatao, bina onPop chalaye (band to ho hi chuki hai).
export function syncPopHistory(kind) {
  const top = stack[stack.length - 1];
  if (!top || top.kind !== kind || stack.length <= 1) return;
  stack.pop();
  suppressPops += 1;
  try { history.back(); } catch (_) { suppressPops -= 1; }
}

export function historyTopKind() {
  return stack[stack.length - 1]?.kind || null;
}
export function historyTop() {
  const top = stack[stack.length - 1];
  return top ? { kind: top.kind, view: top.view || null,
    convId: top.convId || null, profileUid: top.profileUid || null } : null;
}
export function historyDepth() { return stack.length; }

// UI back button: asal history back hi chalao, taaki sab ek raaste se ho.
export function goBack() {
  if (stack.length > 1) { try { history.back(); return; } catch (_) {} }
  // Stack khaali ho (purana state) to app band karne ki jagah chat
  // band karke chat list par le jao (v2.1.0 back bug fix).
  if (handlers.isChatOpen?.()) {
    handlers.closeChat?.();
    handlers.applyView?.("chats");
    return;
  }
  handlers.closeChat?.();
}

function onPopState(event) {
  if (suppressPops > 0) {
    suppressPops -= 1;
    if (suppressPops === 0 && pendingPushes.length) {
      const queued = pendingPushes;
      pendingPushes = [];
      queued.forEach((e) => pushHistory(e));
    }
    return;
  }
  const st = event.state;
  if (!st?.yari || st.gen !== generation) {
    // Purani/bahar ki entry mili. Pehle yahan aur history.back()
    // chal jata tha, jisse chat se back dabane par app hi band ho
    // jati thi (owner ka bug, v2.1.0). Ab: chat khuli ho to use
    // band karke chat list dikhao aur stack wahi se dobara banao;
    // app kabhi is raaste se band nahi hogi.
    if (handlers.isChatOpen?.()) {
      handlers.closeChat?.();
      stack = [{ kind: "view", view: "home" },
               { kind: "view", view: "chats" }];
      suppressPops = 0;
      pendingPushes = [];
      try {
        history.pushState(
          { yari: true, gen: generation, depth: 1, kind: "view",
            view: "chats", profileUid: null, convId: null },
          "", location.pathname + location.search + "#/chats");
      } catch (_) { /* ignore */ }
      handlers.applyView?.("chats");
      return;
    }
    if (stack.length <= 1 && !st?.yari) return;
    try { history.back(); } catch (_) {}
    return;
  }
  const targetDepth = Math.min(st.depth ?? 0, stack.length - 1);
  // Target se upar ki saari layers band karo (modal -> chat -> ...).
  while (stack.length - 1 > targetDepth) {
    const entry = stack.pop();
    try { entry.onPop?.(); } catch (_) { /* band karna best-effort */ }
  }
  const target = stack[stack.length - 1];
  if (!target) return;
  if (target.kind === "view") {
    if (handlers.isChatOpen?.()) handlers.closeChat?.();
    if (handlers.currentView?.() !== target.view || target.view === "user") {
      handlers.applyView?.(target.view, target);
    } else {
      handlers.refresh?.();
    }
  } else if (target.kind === "chat") {
    // Chat entry par wapas aaye lekin chat band hai (stale entry):
    // ek aur back karke sahi jagah pahuncho.
    if (!handlers.isChatOpen?.()) {
      if (stack.length > 1) { try { history.back(); } catch (_) {} }
    }
  } else if (target.kind === "modal") {
    // Modal entry stale hai (modal pehle hi band ho chuka): skip.
    if (!handlers.isModalOpen?.() && stack.length > 1) {
      try { history.back(); } catch (_) {}
    }
  }
}
