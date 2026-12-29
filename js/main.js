// YARI — app orchestration: auth state, data subscriptions, navigation,
// header/bottom-nav rendering.

import {
  auth, db, onAuthStateChanged, collection, doc, query, where,
  limit, orderBy, onSnapshot, updateDoc, serverTimestamp, enableNetwork,
  getDocs, Timestamp,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, icon, toast, friendlyError, toMillis,
  isModalOpen, clearModalLayer, isOnline, chatPref, openModal, nameHTML,
} from "./core.js";
import {
  initHistory, pushHistory, resetHistory, saveRoute, readSavedRoute,
  clearRoute, setRouteUid, seedHistory, ROUTE_VIEWS,
} from "./history.js";
import { renderAuthScreen, renderProfileSetup, renderAddEmailScreen, renderSetPasswordScreen, userNeedsPassword, needsPasswordReminder, profileHasEmail, handleRedirectResult, buildSearchGrams } from "./auth.js";
// friends.js / profile.js / appearance.js / install.js / snowfall.js
// yahan static import NAHI hain — pehli screen (Home/Chats/login) ke
// liye inki zaroorat nahi, isliye neeche lazy loader se tabhi aate
// hain jab woh view/feature pehli baar khule (v2.5.0 speed).
// Note: friends/appearance/install abhi bhi social/chat/auth ke
// static import se eager graph me hain; main se hatane se unka
// parse yahan dobara nahi hota aur aage woh split hon to ye
// raasta pehle se lazy hai. Asli bachat profile (+uska
// local-data/verification/snowfall) ki hai.
import {
  renderChats, renderGroups, openChatRoom, closeChatRoom, isChatOpen,
  refreshRoomHeader, isBlockedDM, convTitle, convTitleHTML,
} from "./chat.js";
import {
  renderHome, sweepExpiredStories, healOwnStoryAudience,
  openPostFromNotification, postDraftKey,
} from "./social.js";
import {
  renderNotifications, unreadNotifCount, onNotificationsSnapshot,
  updateAppBadge, resetSystemNotifications,
} from "./notifications.js";
// admin.js yahan static import NAHI hai — wo sirf admin login par
// dynamic import/execute hota hai (neeche loadAdminModule). File
// shell cache me atomic rehti hai taaki phone par purana shell +
// naya admin code mix hokar panel na roke; code me admin ki
// pehchan nahi hai aur normal user ke liye execute nahi hota.
import { t, onLanguageChange } from "./i18n.js";
import {
  initSettings, reconcileSettings, getSettings, resetSettingsForLogin,
} from "./settings.js";
import { openJoinGroup } from "./chat.js";
import { logout, clearFirestoreCacheAfterLogout } from "./auth.js";
import {
  ensureDeviceAllowed, renderDeviceLimitScreen, startDeviceHeartbeat,
  stopDeviceHeartbeat, watchOwnDevice,
} from "./devices.js";
import {
  loadAndMigratePrivateState, privateStateRef, savePrivateState,
} from "./private-state.js";
import { markBootOk } from "./safety.js";
import {
  normalizeConversation, normalizePost, normalizeStory, asArray,
} from "./core.js";

// Admin Panel lazy-load: module ek baar load hokar yaad rehta hai.
// Sirf admin ke login par (ya panel khulne par) import hota hai.
let adminModule = null;
function loadAdminModule() {
  if (!adminModule) {
    adminModule = import("./admin.js")
      // Phone par purana HTTP/SW cache kabhi-kabhi aadha-purana
      // module de deta tha aur panel sirf generic error dikhata
      // tha. Ek baar version-wala fresh import khud try karo.
      .catch(() => import("./admin.js?v=3.0.7"))
      .catch((err) => {
        adminModule = null; // offline fail ho to dobara koshish ho sake
        throw err;
      });
  }
  return adminModule;
}
function renderAdminView(el) {
  el.innerHTML = `<div class="empty">${t("Load ho raha hai…")}</div>`;
  // v3.0.7: import fail aur render fail alag stage ke saath
  // dikhao. Pehle dono ek hi generic "Something went wrong"
  // ban jate the — phone par asal wajah kabhi dikhti hi nahi
  // thi. Module aa gaya ho to usi ka fallback panel khulta
  // hai; import hi fail ho to yahin shell + code + retry.
  let stage = "import";
  loadAdminModule()
    .then((m) => {
      if (state.view !== "admin" || !el.isConnected) return;
      stage = "render";
      try { m.renderAdmin(el); }
      catch (err) { m.renderAdminFallback(el, err, stage); }
    })
    .catch((err) => {
      if (state.view !== "admin" || !el.isConnected) return;
      const code = `${stage}: ${err?.code || err?.name || "unknown"}`;
      el.innerHTML = `
        <div class="greeting">${icon("shield")} ${t("Admin Panel")}</div>
        <div class="form-error">${esc(friendlyError(err))}<br><small>${esc(code)}</small></div>
        <button type="button" class="btn btn-primary btn-block" data-admin-retry style="min-height:52px;margin-top:12px">${t("Dobara try karo")}</button>
        <button type="button" class="btn btn-ghost btn-block" data-admin-refresh style="min-height:52px;margin-top:10px">${t("Refresh karo")}</button>`;
      const retry = $("[data-admin-retry]", el);
      if (retry) retry.onclick = () => renderAdminView(el);
      const refresh = $("[data-admin-refresh]", el);
      if (refresh) refresh.onclick = () => location.reload();
    });
}

// ---------- Lazy modules (pehli screen ke baad wale) ----------
// Ek baar load hua module yaad rehta hai; fail ho to pending saaf
// ho jata hai taaki dobara try ho sake (offline pehli baar).
const lazyLoaded = {};
const lazyPending = {};
function loadLazy(key, loader) {
  if (lazyLoaded[key]) return Promise.resolve(lazyLoaded[key]);
  if (!lazyPending[key]) {
    lazyPending[key] = loader()
      .then((m) => { lazyLoaded[key] = m; return m; })
      .catch((err) => { lazyPending[key] = null; throw err; });
  }
  return lazyPending[key];
}
const loadFriends = () => loadLazy("friends", () => import("./friends.js"));
const loadProfile = () => loadLazy("profile", () => import("./profile.js"));
const loadInstall = () => loadLazy("install", () => import("./install.js"));
const loadAppearance = () =>
  loadLazy("appearance", () => import("./appearance.js"));
const loadSnowfall = () => loadLazy("snowfall", () => import("./snowfall.js"));

// Lazy view wrapper:
//  - Module pehle se load hai to SYNC render — renderView ka focus
//    restore, scroll aur upar wale banner ka order purana jaisa
//    rehta hai, snapshot re-render par flicker nahi.
//  - Pehli baar "Load ho raha hai…" dikha kar async render; tab
//    tak user dusre view par chala gaya ho (ya dusre user ki
//    profile khul gayi ho) to purana render NAHI lagta.
//  - Load fail ho to dostana error + "Dobara try karo" button.
//  - Pehle async render ke baad ek sync renderView(true): jo
//    banner (maintenance/frozen/password reminder) renderView ne
//    placeholder par lagaye the, woh asal content ke upar sahi
//    order me wapas aa jayein.
function lazyView(viewId, key, loader, render, capture) {
  const viewFn = (el) => {
    const stillCurrent = capture
      ? capture() : () => state.view === viewId;
    const loaded = lazyLoaded[key];
    if (loaded) { render(loaded, el); return; }
    el.innerHTML = `<div class="empty">${t("Load ho raha hai…")}</div>`;
    loadLazy(key, loader)
      .then((m) => {
        if (!stillCurrent() || !el.isConnected) return;
        render(m, el);
        if (stillCurrent()) renderView(true);
      })
      .catch((err) => {
        if (!stillCurrent() || !el.isConnected) return;
        el.innerHTML = `<div class="empty">
          <div class="form-error">${esc(friendlyError(err))}</div>
          <button type="button" class="btn btn-ghost" data-lazy-retry>${t("Dobara try karo")}</button>
        </div>`;
        const retry = $("[data-lazy-retry]", el);
        if (retry) retry.onclick = () => viewFn(el);
      });
  };
  return viewFn;
}

// Snowfall sirf blue-tick par chalta hai — module tabhi load ho
// jab pehli baar ON chahiye. Band karna ho aur module load hi
// nahi hua, to kuch karna hi nahi. Load hote-hote setting/logout
// badal jaye to aakhri chahi hui haalat (snowfallWanted) lagegi.
let snowfallWanted = false;
function syncSnowfall(enabled) {
  snowfallWanted = !!enabled;
  const loaded = lazyLoaded.snowfall;
  if (loaded) { loaded.syncSnowfall(snowfallWanted); return; }
  if (!snowfallWanted) return;
  loadSnowfall()
    .then((m) => m.syncSnowfall(snowfallWanted))
    .catch(() => { /* barf na gire to app par koi asar nahi */ });
}

// Home par install banner: module load ho to sync (re-render par
// shift/flicker nahi), warna aate hi lagao — tab tak Home se
// hat gaye hon ya banner pehle se ho to kuch mat karo.
function insertInstallBanner(view) {
  const apply = (m) => {
    if (state.view !== "home" || !view.isConnected) return;
    if (view.querySelector("[data-install-wrap]")) return;
    const html = m.installBannerHTML({ dismissible: true });
    if (html) {
      view.insertAdjacentHTML("afterbegin", html);
      m.bindInstall(view);
    }
  };
  if (lazyLoaded.install) apply(lazyLoaded.install);
  else loadInstall().then(apply).catch(() => { /* banner optional hai */ });
}

// App khulne ke baad browser khaali ho tab lazy views pehle se
// taiyaar kar lo — tab tap par intezaar nahi. Pehle load ke
// raaste me nahi aata (idle), data-saver par bilkul nahi.
let lazyPrefetched = false;
function prefetchLazyViews() {
  if (lazyPrefetched) return;
  lazyPrefetched = true;
  if (navigator.connection?.saveData) return;
  const run = () => {
    loadProfile().catch(() => {});
    loadFriends().catch(() => {});
  };
  if ("requestIdleCallback" in window) {
    requestIdleCallback(run, { timeout: 5000 });
  } else {
    setTimeout(run, 2500);
  }
}

const VIEWS = {
  home: renderHome,
  chats: renderChats,
  friends: lazyView("friends", "friends", loadFriends,
    (m, el) => m.renderFriends(el)),
  groups: renderGroups,
  profile: lazyView("profile", "profile", loadProfile,
    (m, el) => m.renderProfile(el)),
  // Dusre user ki profile: card/modal nahi, poori screen ka page.
  // uid capture hota hai — load hote-hote dusri profile khul
  // jaye to purani wali screen par nahi lagegi.
  user: lazyView("user", "friends", loadFriends,
    (m, el) => m.renderUserProfile(el, state.profileUid),
    () => {
      const uid = state.profileUid;
      return () => state.view === "user" && state.profileUid === uid;
    }),
  settings: lazyView("settings", "profile", loadProfile,
    (m, el) => m.renderSettings(el)),
  notifications: renderNotifications,
  admin: renderAdminView,
};

const NAV = [
  { id: "home", label: "Home", icon: "home" },
  { id: "chats", label: "Chats", icon: "chat" },
  { id: "friends", label: "Dost", icon: "users" },
  { id: "groups", label: "Groups", icon: "group" },
  { id: "profile", label: "Profile", icon: "user" },
];

let heartbeat = null;
let presenceHandler = null;
let presenceTick = null; // online->offline flip screen par laane ke liye
let languageListenerOn = false;
let profileSetupPending = false; // auth hai, profile doc abhi nahi
let addEmailPending = false; // profile hai, lekin email nahi (purana user)
let deviceLimitPending = false; // 3 devices pehle se active, entry block
let setPasswordPending = false; // Google user, password abhi banana hai
let deviceLimitDevices = [];
let deviceLimitGate = {};
let profileSetupTimer = null;
let ownPrivate = {};       // mera private state (blocked/starred/prefs/settings)
let ownPrivateLoaded = false; // password reminder flash rokne ke liye
window.addEventListener("yari:password-strong", (e) => {
  if (e.detail?.uid && state.user?.uid
      && e.detail.uid !== state.user.uid) return;
  ownPrivate.passwordPolicyVersion = e.detail?.version || 2;
  ownPrivateLoaded = true;
  document.querySelector(".pw-reminder")?.remove();
});
let prevUid = null;        // logout pehchanne ke liye (route clear)
let routeRestoredFor = null; // kis uid ke liye refresh-restore ho gaya
// Dynamic listeners (friends ke profile chunks, admin ka all-users,
// feed pagination pages) — friend list/page badalne par purane
// band karke naye lagte hain; logout par teardown sab band karta hai.
let friendListenerStoppers = [];
let friendListenerSig = "";
let adminUsersStopper = null;
let feedListenerStoppers = [];

let swClickListenerOn = false;
function listenNotificationClicks() {
  if (swClickListenerOn || !("serviceWorker" in navigator)) return;
  swClickListenerOn = true;
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.type !== "yari-notification-click") return;
    if ((data.notifType === "message" || data.notifType === "group") && data.refId) {
      state.openChat?.(data.refId);
    } else if (data.notifType === "friend_request" || data.notifType === "friend_accept") {
      navigate("friends");
    } else {
      navigate("notifications");
    }
  });
}

export function startApp() {
  listenNotificationClicks();
  // Device par save language/theme turant lagao (login screen bhi sahi
  // language me dikhegi). Logout par ye saaf nahi hote.
  initSettings();
  if (!languageListenerOn) {
    languageListenerOn = true;
    onLanguageChange(() => {
      if (state.profile) {
        renderShell();
        renderView(); // chat khula ho to ye khud ruk jata hai; room chat.js sambhalta hai
      } else if (deviceLimitPending) {
        renderDeviceLimitScreen(deviceLimitDevices, deviceLimitGate);
      } else if (setPasswordPending && state.user) {
        showSetPassword();
      } else if (addEmailPending && state.user) {
        renderAddEmailScreen(state.user);
      } else if (profileSetupPending && state.user) {
        renderProfileSetup(state.user); // likha hua preserve hota hai (auth.js)
      } else if (!$("#auth-screen").classList.contains("hidden")) {
        renderAuthScreen();
      }
    });
  }
  // Google redirect-login se wapas aaye hon to uska error yahan milega;
  // user entry onAuthStateChanged se hoti hai.
  handleRedirectResult();
  state.navigate = navigate;
  state.openUserProfile = (uid) => navigateUser(uid);
  state.openChat = (convId) => openChatRoom(convId);
  // Android back / swipe-back: modal -> chat room -> pichla tab ->
  // Home. Sirf Home par back dabane se app band hogi.
  initHistory({
    applyView: (view, entry) => applyView(view, entry),
    closeChat: () => { closeChatRoom({ keepHistory: true }); },
    isChatOpen,
    isModalOpen,
    currentView: () => state.view,
    refresh: () => { renderShell(); renderView(true); },
  });
  // Explicit refresh (setting badli, post hua, modal band hua):
  // hamesha turant render — typing guard ke peeche atke nahi.
  state.refresh = () => { renderShell(); renderView(true); };

  onAuthStateChanged(auth, async (user) => {
    teardownSubscriptions();
    closeChatRoom({ keepHistory: true });
    clearModalLayer();
    resetHistory(); // login/logout: back-stack root (Home) se shuru
    state.user = user;
    if (!user) {
      syncSnowfall(false); // logout par barf band
      // Asli logout par Firestore ka device cache saaf karo —
      // shared phone par agla user pehle ki chats offline na
      // padh sake. Ye page reload karke login screen par laata
      // hai (cache saaf karne ke liye Firestore band karna
      // padta hai); pehli baar boot par (prevUid null) nahi.
      if (prevUid) {
        const goneUid = prevUid;
        clearFirestoreCacheAfterLogout(goneUid).catch(() => {});
      }
      // Asli logout (pehle user tha): yaad rakha route saaf karo,
      // login screen par kuch restore nahi hoga. Boot par pehle se
      // logout ho to route chhodo — login ke baad uid milne par
      // readSavedRoute khud faisla karega.
      if (prevUid) { clearRoute(); routeRestoredFor = null; }
      prevUid = null;
      setRouteUid(null);
      state.profile = null;
      // Shared device: pehle user ki privacy/chat settings screen
      // se hatao (language/theme login screen ke liye rehte hain).
      // Uski uid-wali device copy safe hai, wapas login par milegi.
      resetSettingsForLogin();
      showAuth();
      hideSplash();
      return;
    }
    if (prevUid && prevUid !== user.uid) {
      clearRoute(); // dusra account: purana route kabhi nahi
      routeRestoredFor = null;
      resetSettingsForLogin(); // dusre account ki settings screen par na rahein
    }
    prevUid = user.uid;
    setRouteUid(user.uid);
    try {
      await subscribeAll(user.uid);
    } catch (err) {
      toast(`${friendlyError(err)} (listener: ${err?.code || err?.name || "unknown"})`, true);
      showAuth();
    }
    hideSplash();
  });
}

function hideSplash() {
  markBootOk(); // app khul gaya — auto-reload flag saaf ho jayega
  const splash = $("#splash");
  splash.classList.add("gone");
  setTimeout(() => splash.remove(), 450);
}

function showAuth() {
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderAuthScreen();
}

// Email/Google se aaya naya user: auth hai lekin profile doc nahi.
// Username + naam choose karne ki screen dikhao; profile bante hi
// snapshot listener app me le jayega.
function showProfileSetup() {
  profileSetupPending = true;
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderProfileSetup(state.user);
}

// Purana user: profile hai lekin email nahi. Mandatory email screen —
// email save hote hi profile snapshot showApp() le jayega.
function showAddEmail() {
  addEmailPending = true;
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderAddEmailScreen(state.user);
}

// Google user jiske paas password login nahi: mandatory strong
// password screen (v2.1.1). Set hote hi app khulta hai; bina set
// kiye sirf logout ho sakta hai.
function showSetPassword() {
  setPasswordPending = true;
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderSetPasswordScreen(state.user, () => {
    setPasswordPending = false;
    showApp();
  });
}

// Device limit block: 3 devices pehle se active hain (admin exempt).
function showDeviceLimit(devices, gate = {}) {
  deviceLimitPending = true;
  deviceLimitDevices = devices || [];
  deviceLimitGate = gate || {};
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderDeviceLimitScreen(deviceLimitDevices, deviceLimitGate);
}

function showApp() {
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app").classList.remove("hidden");
  restoreRoute(); // refresh ke baad wahi page/chat/profile
  renderShell();
  renderView();
  prefetchLazyViews(); // idle me profile/friends taiyaar (ek baar)
}

// Refresh restore: pehli baar app khulne par yaad rakha route
// lagao — tab, khuli chat aur khuli profile. Back-stack Home ->
// tab seed hota hai, chat/modal apni entry khud push karte hain,
// isliye refresh ke baad bhi back sahi chalta hai. Chat na mile /
// member na ho to chat list par fallback. Login screen, device
// limit aur add-email screen par ye nahi chalta (showApp hi nahi
// bulaya jata wahan).
function restoreRoute() {
  const uid = state.user?.uid;
  if (!uid || routeRestoredFor === uid) return;
  routeRestoredFor = uid;
  const route = readSavedRoute(uid);
  if (!route) { saveRoute({ view: "home", chatId: null, profileUid: null }); return; }
  let view = ROUTE_VIEWS.includes(route.view) ? route.view : "home";
  // Khuli hui dusre ki profile refresh par bhi full-screen page
  // bankar wapas aaye (purana route modal wala tha).
  if (route.profileUid && route.profileUid !== uid) {
    view = "user";
    state.profileUid = route.profileUid;
  } else if (view === "user") {
    view = "friends"; // uid ke bina user page nahi khulta
  }
  const params = new URLSearchParams(location.search);
  const joinCode = params.get("join");
  const sharedPostId = params.get("post");
  const banned = state.profile?.banned && !state.isAdmin;
  const openRest = async () => {
    if (banned) return; // restricted: sirf tab
    // Share/copy link (?post=ID): login ke baad wahi post khule.
    // Friends-only post ka link permission nahi deta — rules
    // jise padhne dein, use hi post dikhegi.
    if (sharedPostId && !joinCode) {
      openPostFromNotification(sharedPostId);
      return;
    }
    if (joinCode) return; // invite link: sirf tab
    if (route.chatId) {
      const ok = await openChatRoom(route.chatId, { restore: true });
      if (!ok) {
        // Chat gayab / member nahi: chat list par raho.
        saveRoute({ view: "chats", chatId: null, profileUid: null });
        if (state.view !== "chats") {
          state.view = "chats";
          seedHistory([{ kind: "view", view: "home" },
            { kind: "view", view: "chats" }]);
        }
        renderShell();
        renderView();
        return;
      }
    }
    if (route.profileUid === uid) saveRoute({ profileUid: null });
    // profileUid wala page view="user" se pehle hi khul chuka hai;
    // users list aate hi snapshot re-render use bhar dega.
  };
  if (view === "admin" && !state.isAdmin) {
    // Admin status snapshot se aata hai, profile se thoda peeche
    // ho sakta hai — thoda ruk kar faisla karo.
    state.view = "home";
    seedHistory([{ kind: "view", view: "home" }]);
    setTimeout(() => {
      if (state.user?.uid !== uid) return;
      if (state.isAdmin) {
        state.view = "admin";
        seedHistory([{ kind: "view", view: "home" },
          { kind: "view", view: "admin" }]);
        saveRoute({ view: "admin" });
        renderShell();
        renderView();
      } else {
        saveRoute({ view: "home", chatId: null, profileUid: null });
      }
      openRest();
    }, 1500);
    return;
  }
  state.view = view;
  seedHistory(view === "home"
    ? [{ kind: "view", view: "home" }]
    : [{ kind: "view", view: "home" },
       { kind: "view", view, profileUid: state.profileUid || null }]);
  saveRoute({ view, profileUid: view === "user" ? state.profileUid : null });
  // Chat/profile data ke saath khulein; tab turant dikh jayega.
  setTimeout(openRest, 60);
}

function teardownSubscriptions() {
  profileSetupPending = false;
  addEmailPending = false;
  deviceLimitPending = false;
  setPasswordPending = false;
  deviceLimitDevices = [];
  stopDeviceHeartbeat();
  if (profileSetupTimer) { clearTimeout(profileSetupTimer); profileSetupTimer = null; }
  state.unsubscribers.forEach((u) => { try { u(); } catch (_) {} });
  state.unsubscribers = [];
  friendListenerStoppers = [];
  friendListenerSig = "";
  adminUsersStopper = null;
  feedListenerStoppers = [];
  state.feedHasMore = false;
  state.loadMoreFeed = null;
  state.ensureUsers = null;
  state.searchUsers = null;
  if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
  if (presenceTick) { clearInterval(presenceTick); presenceTick = null; }
  if (presenceHandler) {
    document.removeEventListener("visibilitychange", presenceHandler);
    window.removeEventListener("online", presenceHandler);
    window.removeEventListener("pagehide", presenceHandler);
    presenceHandler = null;
  }
  state.users = new Map();
  state.friends = new Set();
  state.requestsIn = [];
  state.requestsOut = [];
  state.conversations = [];
  state.announcements = [];
  state.isAdmin = false;
  state.posts = [];
  state.stories = [];
  state.notifications = [];
  resetSystemNotifications();
  state.loaded = { conversations: false, posts: false, notifications: false };
  ownPrivate = {};
  ownPrivateLoaded = false;
}


// Profile ka woh hissa jo screen par dikhta hai (lastSeen chhod kar) —
// heartbeat par faltu re-render rokne ke liye.
function profileSignature(p) {
  if (!p) return "";
  const { lastSeen, online, ...rest } = p;
  return JSON.stringify(rest);
}
// Blink fix: data waisa ka waisa ho to re-render hi mat karo.
// Har snapshot par poori screen dobara banne se animations phir
// chalti thi aur screen blink jaisi lagti thi.
const lastDataSig = new Map();
// Halki fingerprint: poori list ka JSON har snapshot par banana
// (200 chats / posts) phone par mehenga tha. Sirf pehchan wale
// hisse lo — id, samay, unread, likes/comments ki ginti, text
// ki lambai. Inme se kuch badle tabhi screen dobara bane.
function dataFingerprint(data) {
  if (!Array.isArray(data)) return String(data);
  return data.map((d) => {
    if (!d || typeof d !== "object") return String(d);
    const when = toMillis(d.updatedAt) || toMillis(d.createdAt)
      || toMillis(d.lastMessageAt);
    const unread = d.unread && typeof d.unread === "object"
      ? Object.values(d.unread).join("/") : "";
    return [d.id || d.uid || "", when, unread,
      (d.likes || []).length, d.commentCount || 0,
      (d.text || d.lastMessage || "").length,
      d.read ? 1 : 0, d.status || "", d.banned ? 1 : 0,
      d.frozen ? 1 : 0, d.verified ? 1 : 0,
      (d.members || []).length].join(":");
  }).join("|");
}
function dataChanged(key, data) {
  const sig = dataFingerprint(data);
  if (lastDataSig.get(key) === sig) return false;
  lastDataSig.set(key, sig);
  return true;
}
// v3.0.5: like/comment-count badle to sirf wahi button/count
// patch karo — poora feed dobara banne se post blink karti thi
// (photo dobara load) aur khule comments band ho jate the.
function paintPostCounts(posts) {
  for (const post of posts || []) {
    const liked = (post.likes || []).includes(state.user?.uid);
    document.querySelectorAll(
      `[data-post-like="${CSS.escape(post.id)}"]`).forEach((b) => {
      b.classList.toggle("liked", liked);
      b.setAttribute("aria-pressed", String(liked));
      const c = b.querySelector("[data-like-count]");
      if (c) c.textContent = (post.likes || []).length
        ? String(post.likes.length) : "";
    });
    document.querySelectorAll(
      `[data-post-comments="${CSS.escape(post.id)}"] [data-comment-count]`)
      .forEach((c) => {
        c.textContent = post.commentCount ? String(post.commentCount) : "";
      });
  }
}
// Presence sirf dot/chip par lagao — poori screen dobara nahi.
function paintPresence() {
  document.querySelectorAll("[data-presence-uid]").forEach((el) => {
    const p = state.users.get(el.dataset.presenceUid);
    const dot = el.querySelector(".online-dot");
    if (dot) dot.hidden = !(p && isOnline(p));
  });
  document.querySelectorAll("[data-presence-chip]").forEach((el) => {
    const p = state.users.get(el.dataset.presenceChip);
    el.hidden = !(p && isOnline(p));
  });
}

function subscribeAll(uid) {
  return new Promise((resolve, reject) => {
    let profileLoaded = false;
    // Listener error ka toast ek session me ek code par ek hi
    // baar. Pehle har retry par wahi popup aata tha ("Refresh
    // the page and try again" baar-baar) — user ke liye wo
    // khabar ek baar hi kaafi hai, baaki console me.
    const listenerErrorToasted = new Set();
    const onError = (err) => {
      console.error(err);
      if (!profileLoaded) { reject(err); return; }
      const code = err?.code || "unknown";
      if (listenerErrorToasted.has(code)) return;
      listenerErrorToasted.add(code);
      // v3.0.7: listener fail ka code bhi dikhao — sirf generic
      // message se phone wali dikkat kabhi pakdi nahi gayi.
      toast(`${friendlyError(err)} (listener: ${code})`, true);
    };
    // Listener error par Firestore us listener ko hamesha ke liye band
    // kar deta hai — phir friend request/message bina refresh ke
    // kabhi nahi dikhta tha. Isliye error par thodi der baad wahi
    // listener dobara lagao (auth token refresh / rules propagate /
    // network wapas aane par khud theek ho jayega).
    const sub = (q, handler, opts = {}) => {
      let stopped = false;
      let unsub = null;
      let retryTimer = null;
      let retries = 0;
      let onFallback = false;
      const start = () => {
        if (stopped) return;
        unsub = onSnapshot(q, (snap) => { retries = 0; handler(snap); }, (err) => {
          if (stopped) return;
          // Index na bana ho (failed-precondition) aur fallback
          // query di gayi ho to usi par chale jao — ordered query
          // ko baar-baar retry karke reads/error spam nahi.
          if (err?.code === "failed-precondition" && opts.fallbackQuery
              && !onFallback) {
            console.warn("Composite index nahi hai, fallback query chalegi:", err);
            onFallback = true;
            q = opts.fallbackQuery;
            retries = 0;
            retryTimer = setTimeout(start, 300);
            return;
          }
          // Fallback bhi fail (jaise stories ki byCreated fallback
          // ko bhi composite index chahiye): toast BILKUL nahi —
          // yahi baar-baar wale popup ki jad thi. Sirf
          // console.warn aur 5 minute baad dheere retry, taaki
          // index ban jaye to bina refresh ke khud chal pade.
          // Tab tak wo hissa (stories) khaali/purana dikhega,
          // lekin app popup se nahi atkega.
          if (onFallback) {
            console.warn("Fallback listener bhi fail, 5 min baad retry:", err);
            retryTimer = setTimeout(start, 5 * 60 * 1000);
            return;
          }
          // silent listener (public posts/stories): nayi rules
          // publish hone se pehle permission-denied aayega —
          // toast spam nahi, bas retry.
          if (!opts.silent) onError(err); else console.warn(err);
          retries += 1;
          // failed-precondition bina fallback ke bhi index wali
          // baat hai — jaldi retry se theek nahi hoga, 5 min.
          const delay = err?.code === "failed-precondition"
              || (opts.silent && err?.code === "permission-denied")
            ? 5 * 60 * 1000
            : Math.min(30000, 2000 * retries);
          retryTimer = setTimeout(start, delay);
        });
      };
      start();
      const stop = () => {
        stopped = true;
        if (retryTimer) clearTimeout(retryTimer);
        if (unsub) { try { unsub(); } catch (_) {} }
      };
      state.unsubscribers.push(stop);
      return stop;
    };
    let rerenderQueued = false;
    const rerender = () => {
      if (!state.profile || rerenderQueued) return;
      rerenderQueued = true;
      requestAnimationFrame(() => {
        rerenderQueued = false;
        if (state.profile) { renderShell(); renderView(); }
      });
    };

    // ---- Users loading (v2.3.0 #21) ----
    // Pehle SAARRE users (limit 500) ka live listener tha: har
    // user ka 10-second heartbeat har phone par read banta tha,
    // chahe dost ho ya ajnabi. Ab:
    //  - Live listener sirf DOSTON ka (30-30 ke chunks) — online/
    //    naam/photo taaza, heartbeat reads sirf doston tak.
    //  - Baaki zaroori profiles (chat members, post/story/comment
    //    authors, request bhejne wale, notification actors) ek
    //    baar on-demand fetch hokar cache me rehte hain.
    //  - Naye log sirf SEARCH query se aate hain (neeche
    //    searchUsersRemote; header search + state.searchUsers se
    //    Friends page bhi use kar sakta hai).
    //  - Admin ko panel ke liye saare users chahiye — all-users
    //    listener sirf admin login par lagta hai.
    const userFetchAttempted = new Map(); // uid -> samay (delete hue user baar-baar nahi)
    const userFetchInFlight = new Set();
    const upsertUser = (profile) => {
      if (!profile?.uid && !profile?.id) return false;
      const id = profile.uid || profile.id;
      const next = { ...profile, id, uid: id };
      const changed = profileSignature(state.users.get(id))
        !== profileSignature(next);
      // Map order taaza rakho (prune purane pehle hatayega).
      state.users.delete(id);
      state.users.set(id, next);
      return changed;
    };
    const pruneUsers = () => {
      if (state.users.size <= 600) return;
      for (const knownUid of [...state.users.keys()]) {
        if (state.users.size <= 600) break;
        if (knownUid !== uid && !state.friends.has(knownUid)) {
          state.users.delete(knownUid);
        }
      }
    };
    // Diye gaye uids ki profile cache me lao (jo pehle se hain
    // unke liye koi read nahi). opts.rerender=false par screen
    // dobara nahi banti (comments/story sheet khud repaint karein).
    const ensureUsers = async (uids, opts = {}) => {
      const now = Date.now();
      const missing = [...new Set(uids || [])].filter((id) => id
        && id !== uid && !state.users.has(id)
        && !userFetchInFlight.has(id)
        && now - (userFetchAttempted.get(id) || 0) > 5 * 60 * 1000);
      if (!missing.length) return;
      missing.forEach((id) => {
        userFetchInFlight.add(id);
        userFetchAttempted.set(id, now);
      });
      let changed = false;
      try {
        for (let i = 0; i < missing.length; i += 30) {
          const chunk = missing.slice(i, i + 30);
          const snap = await getDocs(query(collection(db, "users"),
            where("uid", "in", chunk), limit(30)));
          snap.docs.forEach((d) => {
            if (upsertUser({ id: d.id, ...d.data() })) changed = true;
          });
        }
      } catch (_) { /* naam baad me aa jayega, app nahi rukega */ }
      missing.forEach((id) => userFetchInFlight.delete(id));
      pruneUsers();
      if (changed && opts.rerender !== false
          && state.user?.uid === uid) rerender();
    };
    state.ensureUsers = ensureUsers;
    // Search par query: searchGrams (beech ka substring bhi) +
    // usernameLower prefix + naam prefix. Grams naam+username ke
    // bigram/trigram hain (auth.js buildSearchGrams, likhne ki
    // har jagah wahi helper). Query ke pehle shabd ka token:
    // 2 akshar ho to bigram, 3+ ho to pehla trigram — candidate
    // 50 tak, asal match client par name/username includes se.
    // Prefix queries bhi rakhi hain: purane account jinke grams
    // abhi heal nahi hue, wo prefix se mil jayein. Naam ka
    // lowercase field nahi hai, isliye Capitalized prefix try
    // hota hai. "Search me dikho" OFF wala sirf exact username
    // par milega (Friends page wala hi niyam).
    const searchUsersRemote = async (rawQuery) => {
      const q = String(rawQuery || "").trim().toLowerCase();
      if (q.length < 2) return [];
      const cap = q.charAt(0).toUpperCase() + q.slice(1);
      const firstWord = q.split(/\s+/)[0];
      const gramToken = firstWord.length === 2
        ? firstWord : firstWord.slice(0, 3);
      const queries = [
        query(collection(db, "users"),
          where("usernameLower", ">=", q),
          where("usernameLower", "<", `${q}\uf8ff`), limit(20)),
        query(collection(db, "users"),
          where("name", ">=", cap),
          where("name", "<", `${cap}\uf8ff`), limit(20)),
      ];
      if (gramToken.length >= 2) {
        queries.push(query(collection(db, "users"),
          where("searchGrams", "array-contains", gramToken), limit(50)));
      }
      const byId = new Map();
      const snaps = await Promise.allSettled(queries.map((qq) => getDocs(qq)));
      snaps.forEach((r) => {
        if (r.status !== "fulfilled") return;
        r.value.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
      });
      // Cache me pehle se hain (dost/members) unme substring bhi.
      for (const p of state.users.values()) {
        if ((p.name || "").toLowerCase().includes(q)
            || (p.usernameLower || (p.username || "").toLowerCase()).includes(q)) {
          byId.set(p.uid, p);
        }
      }
      // Grams candidate chauda hota hai (token naam/username me
      // kahin bhi ho sakta hai) — asal niyam client par: poori
      // query naam ya username me includes ho, aur discoverable
      // wala niyam (OFF = sirf exact username).
      const uname = (p) =>
        p.usernameLower || (p.username || "").toLowerCase();
      const results = [...byId.values()].filter((p) => p.uid !== uid
        && ((p.name || "").toLowerCase().includes(q)
          || uname(p).includes(q))
        && (p.privacy?.discoverable !== false || uname(p) === q));
      results.forEach((p) => upsertUser(p));
      pruneUsers();
      // Exact username / prefix match pehle — grams candidate
      // bheed me asal banda 20 ki seema se bahar na ho jaye.
      const rank = (p) => uname(p) === q ? 0
        : uname(p).startsWith(q) ? 1
        : (p.name || "").toLowerCase().startsWith(q) ? 2 : 3;
      return results.sort((a, b) => rank(a) - rank(b)
        || (a.name || "").localeCompare(b.name || "")).slice(0, 20);
    };
    state.searchUsers = searchUsersRemote;
    // Suggestions (Friends page): naye users pehle, 50-50 ke
    // cursor page. Cursor pichle page ke aakhri user ka
    // createdAt hai (where createdAt < cursor + orderBy desc) —
    // firebase-init startAfter export nahi karta, isliye value
    // cursor hai; ek hi createdAt wale do user hon to page ke
    // kinare par ek chhoot sakta hai (search/cache se milega).
    // Aaye users upsertUser se cache me — Friends list wahi se
    // banati hai. createdAt na ho (bahut purana doc) to orderBy
    // use suggestions me layega hi nahi.
    const loadSuggestions = async (cursor = null) => {
      const constraints = [orderBy("createdAt", "desc")];
      if (cursor) constraints.push(where("createdAt", "<", cursor));
      constraints.push(limit(50));
      const snap = await getDocs(
        query(collection(db, "users"), ...constraints));
      const users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      users.forEach((profile) => upsertUser(profile));
      pruneUsers();
      const last = snap.docs[snap.docs.length - 1];
      return {
        users,
        cursor: last?.data()?.createdAt || cursor || null,
        hasMore: snap.docs.length === 50,
      };
    };
    state.loadSuggestions = loadSuggestions;
    // Khud ke searchGrams self-heal: purana account (grams hain
    // hi nahi) ya naam/username badla ho to profile load par ek
    // baar theek kar do — warna dusro ki search me khud beech ke
    // substring se nahi miloge. Helper auth.js wala hi hai
    // (buildSearchGrams) taaki gram banane ka tareeka har jagah
    // ek rahe. Signature yaad rakho: har heartbeat snapshot par
    // write nahi, naam badle to dobara heal. Fail (purani rules)
    // ho to chup — agle login par phir koshish.
    let gramsHealedSig = "";
    let gramsHealAttemptAt = 0;
    const healOwnSearchGrams = (profile) => {
      if (!profile?.usernameLower) return;
      const want = buildSearchGrams(profile.name, profile.usernameLower);
      const sig = `${uid}|${want.join(",")}`;
      if (gramsHealedSig === sig) return;
      const have = Array.isArray(profile.searchGrams)
        ? profile.searchGrams : [];
      gramsHealedSig = sig;
      if (have.length === want.length
          && want.every((g) => have.includes(g))) return;
      // Fail ho to har heartbeat snapshot par write ki koshish
      // nahi — 5 minute baad hi dobara.
      if (Date.now() - gramsHealAttemptAt < 5 * 60 * 1000) {
        gramsHealedSig = "";
        return;
      }
      gramsHealAttemptAt = Date.now();
      updateDoc(doc(db, "users", uid), { searchGrams: want })
        .catch(() => { gramsHealedSig = ""; });
    };
    // Users snapshot (dost chunks / admin all) screen par lagao:
    // sirf lastSeen badla ho to poora re-render nahi, sirf dot.
    const applyUsersSnapshot = (snap, authoritativeUids = null) => {
      let changed = false;
      const seen = new Set();
      snap.docs.forEach((d) => {
        seen.add(d.id);
        if (upsertUser({ id: d.id, ...d.data() })) changed = true;
      });
      // Snapshot se gayab = delete ho chuka. Sirf un uids ko
      // hatao jinke liye ye snapshot zimmedaar hai (chunk ke
      // dost / admin ke saare) — cache wale baaki bache rahein.
      const scope = authoritativeUids || [...state.users.keys()];
      for (const knownUid of scope) {
        if (!seen.has(knownUid) && knownUid !== uid
            && state.users.has(knownUid)) {
          state.users.delete(knownUid);
          changed = true;
        }
      }
      if (changed) rerender();
      else paintPresence();
      if (isChatOpen()) refreshRoomHeader();
    };
    // Doston ke live profile listeners (friend list badle tabhi
    // dobara bante hain — signature guard).
    const syncFriendListeners = () => {
      const friends = [...state.friends].sort();
      const sig = friends.join(",");
      if (sig === friendListenerSig) return;
      friendListenerSig = sig;
      friendListenerStoppers.forEach((stop) => stop());
      friendListenerStoppers = [];
      for (let i = 0; i < friends.length; i += 30) {
        const chunk = friends.slice(i, i + 30);
        friendListenerStoppers.push(sub(
          query(collection(db, "users"), where("uid", "in", chunk), limit(30)),
          (snap) => applyUsersSnapshot(snap, chunk)));
      }
      if (friends.length) ensureUsers(friends);
    };
    // Admin panel ko saare users chahiye — ye listener sirf
    // admin ke apne login par lagta hai, normal user par kabhi nahi.
    const syncAdminUsersListener = () => {
      if (state.isAdmin && !adminUsersStopper) {
        adminUsersStopper = sub(
          query(collection(db, "users"), limit(500)),
          (snap) => applyUsersSnapshot(snap));
      } else if (!state.isAdmin && adminUsersStopper) {
        adminUsersStopper();
        adminUsersStopper = null;
      }
    };

    // Meri profile — pehli baar aate hi app dikhao.
    sub(doc(db, "users", uid), async (snap) => {
      if (!snap.exists()) {
        if (profileLoaded) return; // app chal raha hai, purani profile rakho
        // Username-signup me auth bante hi profile transaction chal raha
        // hota hai — thoda ruko. Phir bhi profile na mile to ye email/
        // Google ka naya user hai: profile-setup screen dikhao.
        if (!profileSetupTimer) {
          // Grace sirf username-signup ke liye (synthetic @yari.local
          // email); email/Google user ka profile khud nahi banta,
          // use setup screen turant dikhao.
          const grace = state.user?.email?.endsWith("@yari.local") ? 2500 : 0;
          profileSetupTimer = setTimeout(() => {
            profileSetupTimer = null;
            if (!profileLoaded && state.user?.uid === uid) {
              showProfileSetup();
              resolve(); // splash hatao, setup screen dikhne do
            }
          }, grace);
        }
        return;
      }
      if (profileSetupTimer) { clearTimeout(profileSetupTimer); profileSetupTimer = null; }
      profileSetupPending = false;
      const prev = state.profile;
      // Private fields (blocked/starred/chatPrefs/settings) profile
      // doc me nahi hote — apne liye memory me mirror rakho taaki
      // baaki UI waisa hi chale. Dusre users ke profile me ye kabhi
      // nahi aate.
      state.profile = {
        id: snap.id, ...snap.data(),
        blocked: ownPrivate.blocked || snap.data().blocked || [],
        starredMessages: ownPrivate.starredMessages
          || snap.data().starredMessages || [],
        chatPrefs: ownPrivate.chatPrefs || snap.data().chatPrefs || {},
        // Email private state me hai; sirf apni memory me mirror
        // (Settings/gate ke liye) — public doc me wapas nahi jata.
        email: ownPrivate.email || snap.data().email || "",
        emailLower: ownPrivate.emailLower || snap.data().emailLower || "",
      };
      state.users.set(uid, state.profile);
      healOwnSearchGrams(snap.data());
      if (!profileLoaded) {
        profileLoaded = true;
        // FAST STARTUP (v1.8.0): pehle app profile snapshot aate hi
        // 3 network kaam (private state, settings reconcile, device
        // gate) ek ke baad ek await hote the, tab jaakar pehli
        // screen dikhti thi — yahi khulne ki deri thi. Ab pehli
        // screen TURANT dikhti hai (profile Firestore ke device
        // cache se aati hai), aur wo teenon kaam background me
        // parallel chalte hain. Device limit/email gate background
        // me pakde jayein to screen tab badal jati hai.
        const emailKnown = profileHasEmail(state.profile);
        let appShown = false;
        const showOnce = () => {
          if (appShown || state.user?.uid !== uid) return;
          appShown = true;
          showApp();
          resolve();
          const joinCode = new URLSearchParams(location.search).get("join");
          if (joinCode) {
            history.replaceState(history.state, "", location.pathname);
            setTimeout(() => openJoinGroup(joinCode), 400);
          }
        };
        if (emailKnown && !userNeedsPassword(state.user)) showOnce();
        (async () => {
          try {
            const priv = await loadAndMigratePrivateState(uid, snap.data());
            ownPrivate = { ...ownPrivate, ...priv.data };
            ownPrivateLoaded = true;
            if (state.profile) {
              state.profile.blocked = ownPrivate.blocked || [];
              state.profile.starredMessages = ownPrivate.starredMessages || [];
        state.profile.savedPosts = ownPrivate.savedPosts || [];
              state.profile.chatPrefs = ownPrivate.chatPrefs || {};
              if (ownPrivate.email) {
                state.profile.email = ownPrivate.email;
                state.profile.emailLower = ownPrivate.emailLower || "";
              }
            }
          } catch (_) { /* legacy fields se chalega */ }
          // Settings reconcile + device gate parallel (serial nahi).
          const [, gate] = await Promise.all([
            reconcileSettings(uid, state.profile, ownPrivate.settings)
              .catch(() => {}),
            ensureDeviceAllowed(uid).catch((err) => {
              // Offline/network galti par cache wali app khulegi
              // (device limit ka maksad online session ginna hai);
              // permission-denied devices.js ke andar hi band
              // (fail-closed) ho jata hai, yahan nahi aata.
              console.warn("Device check network se nahi ho paya:", err);
              return { allowed: true, offline: true };
            }),
          ]);
          if (state.user?.uid !== uid) return;
          loadAppearance()
            .then((m) => m.loadLocalProfileImages(uid))
            .then(() => rerender()).catch(() => {});
          if (!gate.allowed) {
            showDeviceLimit(gate.devices, gate);
            resolve();
            return;
          }
          startDeviceHeartbeat(uid);
          state.unsubscribers.push(watchOwnDevice(uid));
          if (!profileHasEmail(state.profile)) {
            showAddEmail();
            resolve();
            return;
          }
          addEmailPending = false;
          if (userNeedsPassword(state.user)) {
            showSetPassword();
            resolve();
            return;
          }
          showOnce();
          rerender(); // private state/settings lagne ke baad taaza screen
        })();
      } else {
        // Dusre device se settings badli hon to yahan bhi lagao
        // (account wali updatedAt nayi ho tabhi — loop nahi banega,
        // kyunki is haalat me reconcile account me kuch nahi likhta).
        if (addEmailPending && profileHasEmail(state.profile)) {
          addEmailPending = false;
          if (userNeedsPassword(state.user)) showSetPassword();
          else showApp();
          return;
        }
        if (setPasswordPending) return; // password gate par hi raho
        if (!addEmailPending && !profileHasEmail(state.profile)) {
          showAddEmail();
          return;
        }
        const remoteAt = ownPrivate.settings?.updatedAt
          || state.profile.settings?.updatedAt || 0;
        if (remoteAt > (getSettings().updatedAt || 0)) {
          reconcileSettings(uid, state.profile, ownPrivate.settings)
            .catch(() => {});
        }
        if (profileSignature(prev) !== profileSignature(state.profile)) {
          // Sirf lastSeen badla ho (heartbeat) to poora view dobara mat banao.
          rerender();
        }
      }
    });

    // Saare users ka listener NAHI hai (#21) — dost live
    // (syncFriendListeners), baaki on-demand/search se.

    // Dosti badle to story ke dost-author listener taaza chunk
    // ke saath dobara lagen (neeche stories section set karta hai).
    let restartStoryListeners = null;
    sub(query(collection(db, "friendships"), where("users", "array-contains", uid), limit(500)), (snap) => {
      const prevFriends = [...state.friends].sort().join(",");
      state.friends = new Set(
        snap.docs.flatMap((d) => asArray(d.data().users)).filter((u) => u !== uid));
      syncFriendListeners();
      if (restartStoryListeners
          && prevFriends !== [...state.friends].sort().join(",")) {
        restartStoryListeners();
      }
      if (dataChanged("friends", [...state.friends].sort())) rerender();
    });

    // Friend requests (aayi hui + bheji hui)
    sub(query(collection(db, "friendRequests"), where("to", "==", uid), limit(100)), (snap) => {
      state.requestsIn = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      ensureUsers(state.requestsIn.map((r) => r.from));
      if (dataChanged("reqIn", state.requestsIn)) rerender();
    });
    sub(query(collection(db, "friendRequests"), where("from", "==", uid), limit(100)), (snap) => {
      state.requestsOut = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      ensureUsers(state.requestsOut.map((r) => r.to));
      if (dataChanged("reqOut", state.requestsOut)) rerender();
    });

    // Chats + groups
    sub(query(collection(db, "conversations"), where("members", "array-contains", uid), limit(200)), (snap) => {
      state.conversations = snap.docs.map((d) => normalizeConversation({ id: d.id, ...d.data() }));
      state.loaded.conversations = true;
      // Group ke non-friend members ke naam/photo ke liye.
      ensureUsers(state.conversations.flatMap((c) => c.members));
      if (dataChanged("convs", state.conversations)) rerender();
      if (isChatOpen()) refreshRoomHeader();
    });

    // Feed / stories / notifications (v2.3.0 #20): orderBy
    // createdAt desc + limit server par — pehle bina order ke
    // limit lagta tha, isliye 100 se zyada docs hon to taaza
    // post/story/notification aana hi band ho sakta tha (Firestore
    // koi si bhi docs deta tha, client sort baad me hota tha).
    // Iske liye composite indexes chahiye (report me list hai):
    // posts(audience,createdAt), posts(visibility,createdAt),
    // stories(audience,createdAt), stories(visibility,createdAt),
    // notifications(to,createdAt). Index banne tak fallback query
    // (bina orderBy, client sort) chalti hai — app rukta nahi.
    const byNewest = (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt);
    // Feed = doston ki posts (audience query) + sabki PUBLIC posts
    // (visibility query). Do alag rules-compatible queries, phir
    // merge + dedupe + sort. Private posts of non-friends kabhi
    // aati hi nahi (rules bhi yahi enforce karte hain).
    // Pagination (#25): ek page 20 posts; "Aur posts dikhao" par
    // limit badha kar listeners dobara lagte hain (max 200).
    const FEED_PAGE = 20;
    let feedLimit = FEED_PAGE;
    let audiencePosts = [];
    let publicPosts = [];
    const mergePosts = () => {
      const prevPosts = state.posts;
      const prevHasMore = state.feedHasMore;
      const byId = new Map();
      for (const post of [...audiencePosts, ...publicPosts]) byId.set(post.id, post);
      const merged = [...byId.values()].sort(byNewest);
      state.posts = merged.slice(0, feedLimit);
      state.feedHasMore = feedLimit < 200
        && (merged.length > feedLimit
          || audiencePosts.length >= feedLimit
          || publicPosts.length >= feedLimit);
      ensureUsers(state.posts.map((p) => p.authorId));
      // Sirf likes/commentCount badle hon (wahi posts, wahi kram)
      // to rerender NAHI — sirf count patch, warna like par post
      // blink karti thi.
      const shape = (list) => (list || []).map((p) => [
        p.id, toMillis(p.createdAt), p.authorId, p.visibility || "",
        (p.text || "").length, (p.mediaUrl || "").length,
        (p.photos || []).length, p.hideCounts ? 1 : 0,
        p.adminPinned ? 1 : 0, p.featuredUntil ? 1 : 0,
      ].join(":")).join("|");
      const onlyCounts = prevPosts.length > 0
        && prevHasMore === state.feedHasMore
        && shape(prevPosts) === shape(state.posts);
      const changed = dataChanged("posts", state.posts)
        || dataChanged("feedHasMore", state.feedHasMore);
      if (!changed) return;
      if (onlyCounts) paintPostCounts(state.posts);
      else rerender();
    };
    const startFeedListeners = () => {
      feedListenerStoppers.forEach((stop) => stop());
      feedListenerStoppers = [
        sub(query(collection(db, "posts"),
            where("audience", "array-contains", uid),
            orderBy("createdAt", "desc"), limit(feedLimit)), (snap) => {
          audiencePosts = snap.docs.map((d) => normalizePost({ id: d.id, ...d.data() }));
          state.loaded.posts = true;
          mergePosts();
        }, { fallbackQuery: query(collection(db, "posts"),
            where("audience", "array-contains", uid), limit(100)) }),
        sub(query(collection(db, "posts"),
            where("visibility", "==", "public"),
            orderBy("createdAt", "desc"), limit(feedLimit)), (snap) => {
          publicPosts = snap.docs.map((d) => normalizePost({ id: d.id, ...d.data() }));
          mergePosts();
        }, { silent: true,
             fallbackQuery: query(collection(db, "posts"),
               where("visibility", "==", "public"), limit(100)) }),
      ];
    };
    state.loadMoreFeed = () => {
      if (feedLimit >= 200 || state.user?.uid !== uid) return;
      feedLimit = Math.min(200, feedLimit + FEED_PAGE);
      startFeedListeners();
    };
    startFeedListeners();
    // Stories = audience wali (dost + meri private) + PUBLIC
    // stories (koi bhi dekh sakta hai). v2.3.0 rules expired
    // story dusro ko padhne nahi dete aur rules filter nahi
    // hote — query me ek expired doc aaya to poori query
    // permission-denied. Isliye har query samay ki seema ke saath:
    //  - expiresAt > now (nayi stories; blue-tick ki 48h wali bhi)
    //  - createdAt > now-24h (PURANI stories jinke paas expiresAt
    //    field hi nahi hai — wo createdAt+24h par expire hoti
    //    hain, isliye is seema ke andar wali expired nahi hain)
    // Chaar queries, merge + dedupe. Composite index chahiye:
    // stories(audience,expiresAt), stories(visibility,expiresAt)
    // (createdAt wale pehle se hain). Index na bana ho to fallback
    // dusri seema wali query hai. Bina-composite wali asal
    // fallback (sirf audience array-contains + limit, client par
    // expiry filter) SURAKSHIT nahi hai: query me kisi dusre ki
    // ek bhi expired story aayi to rules poori query ko
    // permission-denied de dete hain (rules filter nahi hote) —
    // isliye wo rakhi hi nahi. Dono seema-query fail hon to
    // listener chup-chaap 5 min retry par rehta hai (sub() ka
    // fallback niyam), stories khaali dikhegi lekin baar-baar
    // popup nahi aayega. Chaaro listener silent bhi hain.
    // Aate hi expired stories ka sweep: docs delete, list se bahar.
    let audienceStories = [];
    let publicStories = [];
    let audienceLegacyStories = [];
    let publicLegacyStories = [];
    let friendStoryChunks = [];
    const mergeStories = () => {
      const byId = new Map();
      for (const st of [...audienceStories, ...publicStories,
        ...audienceLegacyStories, ...publicLegacyStories,
        ...friendStoryChunks.flat()]) {
        byId.set(st.id, st);
      }
      state.stories = sweepExpiredStories([...byId.values()].sort(byNewest));
      healOwnStoryAudience(state.stories);
      ensureUsers(state.stories.map((s) => s.authorId));
      if (dataChanged("stories", state.stories)) rerender();
    };
    const startStoryListeners = () => {
      const now = Timestamp.now();
      const legacySince = Timestamp.fromMillis(
        Date.now() - 24 * 3600 * 1000);
      const byExpiry = (field, value) => query(collection(db, "stories"),
        where(field, field === "audience" ? "array-contains" : "==", value),
        where("expiresAt", ">", now),
        orderBy("expiresAt", "desc"), limit(100));
      const byCreated = (field, value) => query(collection(db, "stories"),
        where(field, field === "audience" ? "array-contains" : "==", value),
        where("createdAt", ">", legacySince),
        orderBy("createdAt", "desc"), limit(100));
      const fill = (setter) => (snap) => {
        setter(snap.docs.map((d) =>
          normalizeStory({ id: d.id, ...d.data() })));
        mergeStories();
      };
      // v3.0.6: doston ki friends-story seedha author se bhi
      // lao — story lagte samay audience me dost chhoot gaya ho
      // to bhi use dikhegi (rules areFriends se ijazat dete
      // hain). Private story is query me aati hi nahi
      // (visibility == friends bandha hai), isliye query-poison
      // nahi. Expiry client par filter/sweep hota hai.
      const friendIds = [...state.friends].slice(0, 90);
      const chunks = [];
      for (let i = 0; i < friendIds.length; i += 30) {
        chunks.push(friendIds.slice(i, i + 30));
      }
      friendStoryChunks = chunks.map((_, i) => friendStoryChunks[i] || []);
      const friendSubs = chunks.map((chunk, i) => sub(
        query(collection(db, "stories"),
          where("visibility", "==", "friends"),
          where("authorId", "in", chunk), limit(100)),
        fill((v) => { friendStoryChunks[i] = v; }),
        { silent: true }));
      return [
        ...friendSubs,
        sub(byExpiry("audience", uid),
          fill((v) => { audienceStories = v; }),
          { silent: true, fallbackQuery: byCreated("audience", uid) }),
        sub(byExpiry("visibility", "public"),
          fill((v) => { publicStories = v; }),
          { silent: true, fallbackQuery: byCreated("visibility", "public") }),
        sub(byCreated("audience", uid),
          fill((v) => { audienceLegacyStories = v; }),
          { silent: true, fallbackQuery: byExpiry("audience", uid) }),
        sub(byCreated("visibility", "public"),
          fill((v) => { publicLegacyStories = v; }),
          { silent: true, fallbackQuery: byExpiry("visibility", "public") }),
      ];
    };
    let storyStoppers = startStoryListeners();
    let storyRestartTimer = null;
    restartStoryListeners = () => {
      if (state.user?.uid !== uid) return;
      clearTimeout(storyRestartTimer);
      storyRestartTimer = setTimeout(() => {
        if (state.user?.uid !== uid) return;
        storyStoppers.forEach((stop) => stop());
        storyStoppers = startStoryListeners();
      }, 500);
    };
    // Seema query banne ke samay ki hai; app ghanton khula rahe to
    // expire hui story query me reh kar agle snapshot ko rok sakti
    // hai. Har ghante taaza seema ke saath listener dobara lagao.
    const storyRestart = setInterval(() => {
      if (state.user?.uid !== uid) { clearInterval(storyRestart); return; }
      storyStoppers.forEach((stop) => stop());
      storyStoppers = startStoryListeners();
    }, 60 * 60 * 1000);
    state.unsubscribers.push(() => {
      clearInterval(storyRestart);
      storyStoppers.forEach((stop) => stop());
    });
    sub(query(collection(db, "notifications"), where("to", "==", uid),
        orderBy("createdAt", "desc"), limit(80)), (snap) => {
      state.notifications = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort(byNewest).slice(0, 80);
      state.loaded.notifications = true;
      ensureUsers(state.notifications.map((n) => n.actorId));
      // System notification (app background tab me ho to) + app
      // icon badge. Pehla snapshot sirf seed hota hai — purani
      // unread par notification nahi bajti.
      onNotificationsSnapshot();
      if (dataChanged("notifs", state.notifications)) rerender();
    }, { fallbackQuery: query(collection(db, "notifications"),
        where("to", "==", uid), limit(100)) });

    // Mera private state live: dusre device se blocked/starred/
    // settings badle to yahan bhi aa jaye. Rules publish pending
    // hon to permission-denied aayega — silent retry, toast nahi.
    sub(privateStateRef(uid), (snap) => {
      if (!snap.exists()) return;
      ownPrivate = { ...ownPrivate, ...snap.data() };
      ownPrivateLoaded = true;
      if (state.profile) {
        state.profile.blocked = ownPrivate.blocked || [];
        state.profile.starredMessages = ownPrivate.starredMessages || [];
        state.profile.savedPosts = ownPrivate.savedPosts || [];
        state.profile.chatPrefs = ownPrivate.chatPrefs || {};
        if (ownPrivate.email) {
          state.profile.email = ownPrivate.email;
          state.profile.emailLower = ownPrivate.emailLower || "";
        }
        // Add-email screen par the aur email private me save ho gaya
        // (public profile me ab email aata hi nahi) — app kholo.
        if (addEmailPending && profileHasEmail(state.profile)) {
          addEmailPending = false;
          if (userNeedsPassword(state.user)) showSetPassword();
          else showApp();
          return;
        }
      }
      const remoteAt = ownPrivate.settings?.updatedAt || 0;
      if (remoteAt > (getSettings().updatedAt || 0) && state.profile) {
        reconcileSettings(uid, state.profile, ownPrivate.settings)
          .catch(() => {});
      }
      ensureUsers(ownPrivate.blocked || []);
      // Dusre device se block/unblock hua ho aur DM khuli ho to
      // blocked banner + composer turant taaza karo.
      if (isChatOpen()) refreshRoomHeader();
      // Har private snapshot par poori screen dobara nahi —
      // sirf jab dikhne wala hissa (blocked/starred/email/
      // settings samay) asal me badla ho.
      const privSig = [
        (ownPrivate.blocked || []).join(","),
        (ownPrivate.starredMessages || []).length,
        ownPrivate.emailLower || "",
        ownPrivate.settings?.updatedAt || 0,
        Object.keys(ownPrivate.chatPrefs || {}).length,
      ].join("|");
      if (dataChanged("ownPrivate", [privSig])) rerender();
    }, { silent: true });

    // Main admin hoon ya nahi (admins/{uid} doc hai to haan).
    // Ye doc sirf khud/admin padh sakta hai — dusre user ko kabhi
    // pata nahi chalta admin kaun hai.
    sub(doc(db, "admins", uid), (snap) => {
      const was = state.isAdmin;
      state.isAdmin = snap.exists();
      syncAdminUsersListener();
      if (state.isAdmin && !was) {
        // Sirf admin ke phone par admin code load karo; saath me
        // purane announcements se createdBy scrub (pehchan leak).
        loadAdminModule()
          .then((m) => m.scrubAnnouncementAuthors())
          .catch(() => {});
      }
      if (was !== state.isAdmin && state.profile) rerender();
    });

    // Admin ke announcements (sabko banner me dikhte hain).
    sub(doc(db, "appConfig", "main"), (snap) => {
      const next = snap.exists() && snap.data().maintenance === true;
      if (next !== state.maintenance) { state.maintenance = next; rerender(); }
    });
    sub(query(collection(db, "announcements"),
        orderBy("createdAt", "desc"), limit(20)), (snap) => {
      state.announcements = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort(byNewest);
      if (dataChanged("announce", state.announcements)) rerender();
    }, { silent: true,
         fallbackQuery: query(collection(db, "announcements"), limit(20)) });

    // Presence heartbeat (online / last seen), free-plan dost:
    //  - App screen par ho to har 45 second me ek write
    //    (online: true + lastSeen). Pehle 10 second tha — ek
    //    user ke din bhar khule app se hi ~8,600 writes, free
    //    limit (20,000/day) ka bada hissa. 45s par ~1,900.
    //    Background me koi write nahi.
    //  - App band/background (visibilitychange hidden / pagehide)
    //    par turant online: false — dost ko usi pal offline
    //    dikhta hai.
    //  - Crash/kill par offline write na ja paye to taazgi ki
    //    seema core.js isOnline me hai — wo 45s heartbeat se
    //    badi honi chahiye (PRESENCE_FRESH_MS >= 120s), warna
    //    dot beech me bujh jayega.
    //  - "Last seen dikhao" OFF wale ke liye bilkul koi
    //    presence write nahi.
    let lastPing = 0;
    let lastSweep = 0;
    let markedOffline = false;
    const showPresence = () =>
      getSettings().privacy?.showLastSeen !== false;
    const ping = (force = false) => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      // App khula rehte hue bhi 24 ghante purani story hat jaye
      // (ye check minute me ek baar kaafi hai, write nahi hai).
      if (now - lastSweep >= 60 * 1000) {
        lastSweep = now;
        const beforeStories = state.stories.length;
        state.stories = sweepExpiredStories(state.stories);
        if (state.stories.length !== beforeStories) rerender();
      }
      if (!showPresence()) return; // OFF = koi presence write nahi
      if (!force && now - lastPing < 40000) return;
      lastPing = now;
      markedOffline = false;
      updateDoc(doc(db, "users", uid),
        { online: true, lastSeen: serverTimestamp() }).catch(() => {});
    };
    // App band/background: turant offline mark karo. Ye write
    // best-effort hai — page band hote waqt browser kabhi-kabhi
    // rok deta hai; tab 18s wali seema peeche se sambhal leti hai.
    const markOffline = () => {
      if (markedOffline || !showPresence()) return;
      markedOffline = true;
      lastPing = 0;
      updateDoc(doc(db, "users", uid),
        { online: false, lastSeen: serverTimestamp() }).catch(() => {});
    };
    ping(true);
    heartbeat = setInterval(() => ping(), 45 * 1000);
    // Dusre user ka heartbeat ruk jaye (crash/kill/network) to koi
    // naya snapshot nahi aayega — har 5 second me khud check karo
    // ki online walo ki list badli ya nahi, badli ho tabhi screen
    // taaza karo (faltu re-render nahi).
    let onlineKey = "";
    const presenceCheck = () => {
      if (!state.profile) return;
      const key = [...state.users.values()]
        .filter((p) => p.uid !== uid && isOnline(p))
        .map((p) => p.uid).sort().join(",");
      if (key === onlineKey) return;
      onlineKey = key;
      paintPresence(); // poori screen nahi, sirf dot/chip
      if (isChatOpen()) refreshRoomHeader();
    };
    presenceCheck();
    presenceTick = setInterval(presenceCheck, 10 * 1000);
    // Phone par app background se wapas aaye ya internet wapas aaye to
    // Firestore ko turant jagao, taaki request/message bina refresh ke
    // usi pal dikh jaye (PWA background me listeners so jate hain).
    presenceHandler = (event) => {
      if (event?.type === "pagehide"
          || document.visibilityState !== "visible") {
        markOffline();
        return;
      }
      enableNetwork(db).catch(() => {});
      ping(true); // wapas aate hi turant online
    };
    document.addEventListener("visibilitychange", presenceHandler);
    window.addEventListener("online", presenceHandler);
    window.addEventListener("pagehide", presenceHandler);
  });
}

// View lagao bina history chhede (back handler yahi bulata hai).
function applyView(view, entry = null) {
  if (view === "user") {
    if (entry?.profileUid) state.profileUid = entry.profileUid;
    if (!state.profileUid) view = "friends";
  }
  // Tab shift animation ki direction: nav order me aage = right se,
  // peeche = left se. Class CONTENT render hone ke BAAD lagti hai:
  // pehle lagane par naya content aate-aate animation ka bada hissa
  // nikal jata tha aur shift dikhta hi nahi tha.
  const order = NAV.map((n) => n.id);
  const from = order.indexOf(state.view);
  const to = order.indexOf(view);
  const dirClass = (from !== -1 && to !== -1 && from !== to)
    ? (to > from ? "view-enter-right" : "view-enter-left") : null;
  const viewChanged = state.view !== view;
  state.view = view;
  closeChatRoom({ keepHistory: true });
  // Refresh restore: ab is page par hain. User profile page par
  // profileUid route me rehta hai, baaki page par saaf ho jata hai.
  saveRoute({ view, chatId: null,
    profileUid: view === "user" ? state.profileUid : null });
  renderShell();
  // Tab asal me badla hai to turant render — typing guard ki wajah
  // se purana tab 4 second atka nahi rahega (draft renderView
  // pehle save kar deta hai). Wahi tab dobara tap ho to guard lagega.
  renderView(viewChanged);
  $("#view").scrollTop = 0;
  window.scrollTo(0, 0);
  if (dirClass) {
    const viewEl = $("#view");
    viewEl.classList.remove("view-enter-right", "view-enter-left");
    void viewEl.offsetWidth; // reflow: wahi direction dobara bhi chale
    viewEl.classList.add(dirClass);
    viewEl.addEventListener("animationend",
      () => viewEl.classList.remove(dirClass), { once: true });
  }
}

// Upar logo par tap = fast refresh: poora page reload NAHI, sirf
// data dobara sync (Firestore jagao) + current view re-render +
// upar scroll. Spam guard: 1.2s me dobara nahi.
let lastLogoRefresh = 0;
function logoRefresh(btn) {
  const now = Date.now();
  if (now - lastLogoRefresh < 1200) return;
  lastLogoRefresh = now;
  enableNetwork(db).catch(() => {});
  window.scrollTo({ top: 0, behavior: "smooth" });
  renderShell(); // header DOM wahi rehta hai — spin usi logo par lagega
  renderView();
  const logo = $("[data-header-logo]") || btn;
  logo.classList.remove("brand-spin");
  void logo.offsetWidth;
  logo.classList.add("brand-spin");
}

// User ke tap se navigation: nayi history entry push hoti hai taaki
// phone back dabane par pichle tab par wapas aaya ja sake. Wahi tab
// dobara tap ho to entry nahi banti.
function navigate(view) {
  if (view === "user") return; // user page navigateUser se khulta hai
  const changed = view !== state.view;
  const chatWasOpen = isChatOpen();
  if (chatWasOpen) closeChatRoom(); // chat entry sync-pop
  applyView(view);
  if (changed) pushHistory({ kind: "view", view });
}

// Dusre user ki profile full-screen page ke roop me kholo.
// Back dabane par pichle page (Friends/feed jahan se aaye) par
// wapas — history entry view wali hai, modal wali nahi.
function navigateUser(uid) {
  if (!uid) return;
  if (uid === state.user?.uid) { navigate("profile"); return; }
  const changed = state.view !== "user" || state.profileUid !== uid;
  if (isChatOpen()) closeChatRoom(); // chat entry sync-pop
  state.profileUid = uid;
  applyView("user", { profileUid: uid });
  if (changed) pushHistory({ kind: "view", view: "user", profileUid: uid });
}

// DM unread -> Chats badge, group unread -> Groups badge.
// Archive/delete ki hui chat badge me nahi; "mark unread" wali
// chat kam se kam 1 gin ti hai. Block kiye user ki DM bhi badge
// me nahi gin ti (chat list me wo dikhti hi nahi).
function unreadCounts() {
  const counts = { chats: 0, groups: 0 };
  if (!state.user) return counts;
  for (const c of state.conversations) {
    if (isBlockedDM(c)) continue;
    const pref = chatPref(c.id);
    if (pref.archived || pref.deletedAt) continue;
    const n = Math.max(c.unread?.[state.user.uid] || 0, pref.markedUnread ? 1 : 0);
    counts[c.type === "group" ? "groups" : "chats"] += n;
  }
  return counts;
}

// Header + bottom-nav ka DOM sirf EK baar banta hai (blink fix).
// Pehle har signature change (badge count, tab, photo...) par poora
// innerHTML dobara banta tha, isliye .nav-item.active svg ka
// navBounce aur badge ka badgePop har baar replay hota tha aur
// poora page blink karta tha. Ab sirf targeted update hota hai:
// active class, badge text/visibility, avatar, language labels.
// Bounce sirf tab badalne par ek baar (class + animationend par
// hatao), badge pop sirf count BADHNE par. Layout shift nahi:
// badge span hamesha DOM me hai, sirf hidden toggle hota hai.
let shellBuilt = false;
let shellAvatarSig = "";
let prevNavView = null;      // bounce sirf asal tab-change par
let shellUid = null;         // user badle to pop/bounce pehli-baar jaisa
const prevBadgeCounts = {};  // pop sirf count badhne par

// Header search = asal global search (v2.3.0 #29). Pehle ye
// button sirf Friends tab kholta tha. Ab ek hi jagah:
//  - Log: server query (username/naam prefix) — saare users
//    load nahi hote, search par hi query jaati hai (#21).
//  - Chats: meri conversations me naam/last-message (local,
//    turant).
//  - Posts: loaded feed + server se taaza 50 audience/public
//    posts (modal khulne par ek baar, phir cache) me text/author.
// Tap: user -> profile page, chat -> chat room, post -> feed me
// wahi post (purani ho to laakar dikhayi jati hai).
function openGlobalSearch() {
  const { root, close } = openModal(`
    <div class="modal-title">${icon("search")} ${t("Search karo")}</div>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-global-search type="search" inputmode="search"
        aria-label="${esc(t("Search karo"))}"
        placeholder="${esc(t("Naam, username, chat ya post search karo…"))}"
        autocapitalize="none" autocomplete="off" />
    </div>
    <div data-global-results>
      <div class="empty">${t("Naam, username, chat ya post search karo…")}</div>
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  const input = $("[data-global-search]", root);
  const resultsEl = $("[data-global-results]", root);
  setTimeout(() => input.focus(), 60);

  // Posts ka server hissa: modal session me ek hi baar fetch.
  let serverPostsPromise = null;
  const loadServerPosts = () => {
    if (!serverPostsPromise) {
      const uid = state.user.uid;
      const fetchSide = async (ordered, fallback) => {
        try { return (await getDocs(ordered)).docs; }
        catch (err) {
          if (err?.code !== "failed-precondition") return [];
          try { return (await getDocs(fallback)).docs; }
          catch (_) { return []; }
        }
      };
      serverPostsPromise = Promise.all([
        fetchSide(
          query(collection(db, "posts"),
            where("audience", "array-contains", uid),
            orderBy("createdAt", "desc"), limit(50)),
          query(collection(db, "posts"),
            where("audience", "array-contains", uid), limit(50))),
        fetchSide(
          query(collection(db, "posts"),
            where("visibility", "==", "public"),
            orderBy("createdAt", "desc"), limit(50)),
          query(collection(db, "posts"),
            where("visibility", "==", "public"), limit(50))),
      ]).then(([a, b]) => {
        const byId = new Map();
        [...a, ...b].forEach((d) =>
          byId.set(d.id, normalizePost({ id: d.id, ...d.data() })));
        return [...byId.values()];
      }).catch(() => []);
    }
    return serverPostsPromise;
  };

  let searchSeq = 0;
  let debounce = null;
  const runSearch = async () => {
    const q = input.value.trim().toLowerCase();
    const seq = ++searchSeq;
    if (q.length < 2) {
      resultsEl.innerHTML =
        `<div class="empty">${t("Naam, username, chat ya post search karo…")}</div>`;
      return;
    }
    resultsEl.innerHTML = `<div class="empty">${t("Load ho raha hai…")}</div>`;
    const [users, serverPosts] = await Promise.all([
      state.searchUsers ? state.searchUsers(q).catch(() => []) : [],
      loadServerPosts(),
    ]);
    if (seq !== searchSeq || !resultsEl.isConnected) return;
    const chats = state.conversations
      .filter((c) => !isBlockedDM(c)
        && (convTitle(c).toLowerCase().includes(q)
          || (c.lastMessage || "").toLowerCase().includes(q)))
      .slice(0, 10);
    const postById = new Map();
    [...state.posts, ...serverPosts].forEach((p) => postById.set(p.id, p));
    const posts = [...postById.values()]
      .filter((p) => (p.text || "").toLowerCase().includes(q)
        || (state.users.get(p.authorId)?.name || "").toLowerCase().includes(q)
        || (state.users.get(p.authorId)?.username || "").toLowerCase().includes(q))
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
      .slice(0, 10);
    state.ensureUsers?.(posts.map((p) => p.authorId), { rerender: false });
    const section = (title, rows) => rows.length
      ? `<div class="section-title">${title}</div><div class="list">${rows.join("")}</div>`
      : "";
    const html = section(t("Users"), users.map((p) => `
        <button class="list-row" data-search-user="${esc(p.uid)}">
          ${avatarHTML(p, "sm")}
          <span class="grow"><b>${nameHTML(p)}</b><br>
          <span class="muted small">@${esc(p.username || "")}</span></span>
        </button>`))
      + section(t("Chats"), chats.map((c) => `
        <button class="list-row" data-search-chat="${esc(c.id)}">
          ${c.type === "group"
            ? (c.photoURL ? `<img class="avatar sm" src="${esc(c.photoURL)}" alt="" />`
              : `<div class="avatar sm">${esc((c.name || "G")[0].toUpperCase())}</div>`)
            : avatarHTML(state.users.get(c.members.find((m) => m !== state.user.uid)), "sm")}
          <span class="grow"><b class="ellipsis" style="display:block">${convTitleHTML(c)}</b>
          <span class="muted small ellipsis" style="display:block">${esc(c.lastMessage || "")}</span></span>
        </button>`))
      + section(t("Posts"), posts.map((p) => `
        <button class="list-row" data-search-post="${esc(p.id)}">
          ${avatarHTML(state.users.get(p.authorId), "sm")}
          <span class="grow"><b>${nameHTML(state.users.get(p.authorId))}</b><br>
          <span class="muted small ellipsis" style="display:block">${esc(p.text || t("Post"))}</span></span>
        </button>`));
    resultsEl.innerHTML = html
      || `<div class="empty">${t("Kuch nahi mila. Naam ya username check karke dobara try karo.")}</div>`;
    $$("[data-search-user]", resultsEl).forEach((b) => b.onclick = () => {
      close();
      navigateUser(b.dataset.searchUser);
    });
    $$("[data-search-chat]", resultsEl).forEach((b) => b.onclick = () => {
      close();
      openChatRoom(b.dataset.searchChat);
    });
    $$("[data-search-post]", resultsEl).forEach((b) => b.onclick = () => {
      close();
      openPostFromNotification(b.dataset.searchPost);
    });
  };
  input.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(runSearch, 300);
  });
}

let contextGuardOn = false;
function guardBrowserContextMenu() {
  if (contextGuardOn) return;
  contextGuardOn = true;
  const editable = (e) => e.target.closest?.(
    "input, textarea, [contenteditable='true'], [data-allow-select]");
  // Long-press par Chrome ka Copy/Search menu app ke upar na
  // aaye. Likhnay wale box me selection/copy hamesha allowed hai.
  document.addEventListener("contextmenu", (e) => {
    if (!editable(e)) e.preventDefault();
  }, true);
  document.addEventListener("selectstart", (e) => {
    if (!editable(e)) e.preventDefault();
  }, true);
}

// Header naam auto-fit (v2.9.0): naam bada/bold rakho, lekin
// lamba naam (blue-tick headerName, 24 akshar tak) icons se
// takra kar kate nahi — jagah naap kar font utna hi chhota karo
// jitna zaroori hai. Pacifico ke ghumavdar akshar (pehla/aakhri
// swash, neeche wala hissa) CSS padding me saans lete hain, isliye
// background-clip:text unhe kaat-ta nahi.
let brandFitSig = "";
let brandFitBound = false;
function fitBrandWord(force = false) {
  const header = $("#app-header");
  const word = document.querySelector("[data-header-logo] .brand-word");
  if (!header || !word || header.clientWidth < 200) return;
  const name = word.textContent || "YARI";
  const icons = [...header.querySelectorAll(".icon-btn")]
    .filter((b) => !b.classList.contains("hidden"));
  const fontScale = getComputedStyle(document.documentElement)
    .getPropertyValue("--font-scale").trim() || "1";
  const sig = `${name}|${window.innerWidth}|${fontScale}|${icons.length}`;
  if (!force && sig === brandFitSig) return;
  brandFitSig = sig;
  const len = name.length;
  let size = len <= 6 ? 34 : len <= 10 ? 29 : len <= 14 ? 25
    : len <= 18 ? 21 : 18;
  if (window.innerWidth <= 400) size -= 2;
  const setSize = (px) => {
    word.style.fontSize = `calc(${px}px * var(--font-scale, 1))`;
  };
  setSize(size);
  // Naam ke liye asal jagah: header chaudi - dono kinare ki
  // padding - dikh rahe icon buttons - beech ka kam-se-kam gap.
  const iconsW = icons.reduce((sum, b) => sum + b.offsetWidth + 2, 0);
  const available = header.clientWidth - 18 - iconsW - 16;
  // word.scrollWidth me uski apni padding hai; negative margin
  // layout me utna hi ghata deta hai (~.24em), button padding ~4px.
  while (size > 14
      && word.scrollWidth - size * 0.24 + 4 > available) {
    size -= 1;
    setSize(size);
  }
}

function buildShell() {
  guardBrowserContextMenu();
  if (!brandFitBound) {
    brandFitBound = true;
    // Screen ghumne/resize par aur Pacifico font aane ke baad
    // (fallback font ki chaudi alag hoti hai) naam dobara fit karo.
    window.addEventListener("resize", () => fitBrandWord(true),
      { passive: true });
    document.fonts?.ready.then(() => fitBrandWord(true)).catch(() => {});
  }
  shellBuilt = true;
  $("#app-header").innerHTML = `
    <button type="button" class="brand brand-btn" data-header-logo aria-label="YARI"><span class="brand-word">YARI</span></button>
    <span class="header-spacer" aria-hidden="true"></span>
    <button type="button" class="icon-btn" data-header-search>${icon("search")}</button>
    <button class="icon-btn hidden" data-header-admin>${icon("shield")}</button>
    <button class="icon-btn" data-header-settings>${icon("settings")}</button>
    <button class="icon-btn" data-header-notifs>
      ${icon("bell")}<span class="badge" data-notif-badge hidden></span>
    </button>
    <button class="icon-btn" data-header-profile></button>`;
  const brandBtn = $("[data-header-logo]");
  let brandTimer = null;
  let brandLongPressedAt = 0;
  const cancelBrandLongPress = () => {
    if (brandTimer) clearTimeout(brandTimer);
    brandTimer = null;
  };
  brandBtn.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    cancelBrandLongPress();
    brandTimer = setTimeout(() => {
      brandLongPressedAt = Date.now();
      navigator.vibrate?.(12);
      import("./verification.js")
        .then((m) => m.openHeaderNameModal())
        .catch((err) => toast(friendlyError(err), true));
    }, 550);
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
    brandBtn.addEventListener(ev, cancelBrandLongPress));
  brandBtn.addEventListener("contextmenu", (e) => e.preventDefault());
  brandBtn.onclick = (e) => {
    if (Date.now() - brandLongPressedAt < 900) {
      e.preventDefault();
      return;
    }
    logoRefresh(e.currentTarget);
  };
  $("[data-header-search]").onclick = () => openGlobalSearch();
  // Gear = Settings page (saari settings wahan). Shield = Admin
  // Panel, sirf admin ke apne screen par dikhta hai — dusre user
  // ke header me ye button hidden rehta hai (owner ki marzi se).
  $("[data-header-settings]").onclick = () => navigate("settings");
  $("[data-header-admin]").onclick = () => navigate("admin");
  $("[data-header-notifs]").onclick = () => navigate("notifications");
  $("[data-header-profile]").onclick = () => navigate("profile");

  $("#bottom-nav").innerHTML = NAV.map((item) => `
    <button class="nav-item" data-nav="${item.id}">
      ${icon(item.icon)}
      <span data-nav-label></span>
      <span class="nav-badge" data-nav-badge hidden></span>
    </button>`).join("");
  document.querySelectorAll("[data-nav]").forEach((b) => {
    b.onclick = () => navigate(b.dataset.nav);
  });
}

// Badge ka text/visibility badlo; pop animation sirf tab jab count
// pehle se badha ho (pehli baar nahi — page khulte hi pop = blink).
function updateBadge(el, key, count, firstBuild) {
  const prev = prevBadgeCounts[key] || 0;
  prevBadgeCounts[key] = count;
  el.hidden = !count;
  el.textContent = count > 99 ? "99+" : String(count || "");
  if (!firstBuild && count > prev) {
    el.classList.remove("badge-pop");
    void el.offsetWidth; // reflow: lagatar badhne par bhi pop chale
    el.classList.add("badge-pop");
    el.addEventListener("animationend",
      () => el.classList.remove("badge-pop"), { once: true });
  }
}

function renderShell() {
  if (!state.profile) return;
  const firstBuild = !shellBuilt || !$("#bottom-nav").innerHTML
    || shellUid !== (state.user?.uid || null);
  shellUid = state.user?.uid || null;
  if (!shellBuilt || !$("#bottom-nav").innerHTML) buildShell();

  // Language labels/aria: sirf tab likho jab text asal me badla ho
  // (dictionary lazy-load hone par bhi sahi ho jata hai, aur bina
  // badlaav ke DOM chhuta hi nahi — repaint/blink nahi).
  const setLabel = (sel, text) => {
    const el = $(sel);
    if (el && el.getAttribute("aria-label") !== text) {
      el.setAttribute("aria-label", text);
    }
  };
  setLabel("[data-header-logo]", t("Refresh karo"));
  setLabel("[data-header-search]", t("Search karo"));
  setLabel("[data-header-admin]", t("Admin Panel"));
  setLabel("[data-header-settings]", t("Settings"));
  setLabel("[data-header-notifs]", t("Notifications"));
  setLabel("[data-header-profile]", t("Meri profile"));
  NAV.forEach((item) => {
    const label = document.querySelector(`[data-nav="${item.id}"] [data-nav-label]`);
    const text = t(item.label);
    if (label && label.textContent !== text) label.textContent = text;
  });

  // Blue tick feature: header me YARI ki jagah apna naam (v2.0.0).
  // Font hamesha wahi stylish Pacifico, bada/bold; lamba naam ho
  // to fitBrandWord jagah naap kar size ghata deta hai taaki koi
  // akshar kate nahi aur icons se takraye bhi nahi (v2.9.0).
  const brandWord = document.querySelector("[data-header-logo] .brand-word");
  if (brandWord) {
    const headerName = state.profile.verified === true && state.profile.headerName
      ? String(state.profile.headerName).slice(0, 24) : "YARI";
    if (brandWord.textContent !== headerName) brandWord.textContent = headerName;
  }
  // Blue tick snowfall: sirf verified + setting ON ho tabhi.
  syncSnowfall(state.profile.verified === true
    && getSettings().appearance?.snowfall !== false);
  // Gallery wallpaper + brightness bhi sirf blue tick ke liye:
  // tick hat jaye to purani custom photo screen par nahi rahegi
  // (setting yaad rehti hai, tick wapas aane par phir lagegi).
  if (state.profile.verified !== true) {
    const rootEl = document.documentElement;
    if (rootEl.dataset.wallpaper === "custom") {
      rootEl.dataset.wallpaper = "none";
      rootEl.style.removeProperty("--chat-wallpaper-image");
    }
    rootEl.style.setProperty("--wallpaper-brightness", "1");
  }
  // Header: admin button, active highlight, notif badge, avatar.
  $("[data-header-admin]").classList.toggle("hidden", !state.isAdmin);
  fitBrandWord();
  $("[data-header-admin]").classList.toggle("active", state.view === "admin");
  $("[data-header-settings]").classList.toggle("active", state.view === "settings");
  const notifUnread = unreadNotifCount();
  updateBadge($("[data-notif-badge]"), "notifs", notifUnread, firstBuild);
  updateAppBadge(notifUnread + unreadCounts().chats + unreadCounts().groups);
  const avatarSig = `${state.profile.photoURL || ""}|${state.profile.name || ""}`;
  if (avatarSig !== shellAvatarSig) {
    shellAvatarSig = avatarSig;
    $("[data-header-profile]").innerHTML = avatarHTML(state.profile, "sm");
  }

  // Bottom nav: active class + badges, DOM dobara nahi banta.
  const unread = unreadCounts();
  const badgeFor = {
    chats: unread.chats, groups: unread.groups,
    friends: state.requestsIn.filter(
      (r) => !(state.profile?.blocked || []).includes(r.from)).length,
  };
  NAV.forEach((item) => {
    const btn = document.querySelector(`[data-nav="${item.id}"]`);
    if (!btn) return;
    const active = state.view === item.id;
    btn.classList.toggle("active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
    updateBadge(btn.querySelector("[data-nav-badge]"), item.id,
      badgeFor[item.id] || 0, firstBuild);
    // Bounce sirf jab tab asal me badla ho aur ye wahi naya tab ho.
    if (active && !firstBuild && prevNavView !== null
        && prevNavView !== state.view) {
      btn.classList.remove("nav-bounce");
      void btn.offsetWidth;
      btn.classList.add("nav-bounce");
      btn.addEventListener("animationend",
        () => btn.classList.remove("nav-bounce"), { once: true });
    }
  });
  prevNavView = state.view;
}
let renderQueued = false;
let renderQueueTimer = null;
// Aakhri keystroke ka samay: snapshot re-render sirf tab ruke jab
// user SACH me abhi type kar raha ho (neeche renderView dekho).
let lastInputAt = 0;
document.addEventListener("input", () => { lastInputAt = Date.now(); }, true);
function announcementBannerHTML() {
  const dismissed = (() => {
    try { return JSON.parse(localStorage.getItem("yari-ann-dismissed") || "[]"); }
    catch (_) { return []; }
  })();
  const latest = state.announcements.find((a) => !dismissed.includes(a.id));
  if (!latest) return "";
  return `<div class="announce-banner" data-announce="${esc(latest.id)}">
    ${icon("megaphone")}
    <span class="grow"><b>${t("Admin ka sandesh:")}</b> ${esc(latest.text)}</span>
    <button class="icon-btn" data-announce-close aria-label="${t("Band karo")}">×</button>
  </div>`;
}

function renderBannedScreen(view) {
  view.innerHTML = `
    <div class="banned-screen">
      <div class="banned-icon">${icon("block")}</div>
      <div class="greeting">${t("Account restricted hai")}</div>
      <p class="muted" style="line-height:1.65">
        ${t("Admin ne aapke account par rok laga di hai. Ab aap message, post ya story nahi bhej sakte. Agar lagta hai ye galti se hua hai, to app admin se baat karo.")}
      </p>
      <button class="btn btn-ghost btn-block" data-banned-logout style="margin-top:18px">
        ${icon("logout")} ${t("Logout karo")}</button>
    </div>`;
  $("[data-banned-logout]", view).onclick = async () => {
    try { await logout(); } catch (_) { /* ignore */ }
  };
}

function renderView(force = false) {
  if (!state.profile) return;
  if (renderQueued && !force) return;
  if (force && renderQueueTimer) {
    // Tab switch: queue wala 4s intezaar radd, turant render.
    clearTimeout(renderQueueTimer);
    renderQueueTimer = null;
    renderQueued = false;
  }
  // Chat khula ho to peeche ka view dobara mat banao (typing disturb hoga).
  if (isChatOpen()) return;
  if (force) {
    // Draft safe: post composer ka likha hua pehle save karo
    // (input par save hota hi hai, ye aakhri pal ki suraksha hai —
    // autofill/paste me input event chhoot sakta hai). Chat draft
    // chat.js khud har keystroke par save karta hai.
    const postText = $("[data-post-text]", $("#view"));
    if (postText) {
      // UID-wali key (#18) — shared device par dusre account ko
      // ye draft nahi dikhega.
      try { localStorage.setItem(postDraftKey(), postText.value); }
      catch (_) { /* ignore */ }
    }
  }
  // ATKA SCREEN BUG (v1.8.0 fix): pehle ye guard focus wale
  // input ya post-media preview dekh kar re-render ko 4 second
  // rok deta tha, aur rukne par wahi haalat phir milti thi —
  // isliye post/setting ke baad screen wahi atki rehti thi aur
  // refresh karna padta tha. Ab:
  //  - Explicit refresh (force) kabhi nahi rukta.
  //  - Snapshot re-render sirf tab thoda rukta hai jab user
  //    sach me abhi type kar raha ho (aakhri keystroke <900ms).
  //  - Media preview render rokta hi nahi — composer file
  //    module me rehti hai aur preview dobara ban jata hai.
  //  - Focus/value/cursor har input ke liye wapas rakha jata hai.
  const active = document.activeElement;
  const inView = active && ["TEXTAREA", "INPUT", "SELECT"].includes(active.tagName)
    && $("#view").contains(active);
  const isSearchBox = inView && (active.type === "search"
    || [...active.attributes].some((a) => a.name.startsWith("data-") && a.name.includes("search")));
  const activelyTyping = inView && !isSearchBox
    && Date.now() - lastInputAt < 900;
  if (!force && activelyTyping) {
    renderQueued = true;
    renderQueueTimer = setTimeout(() => {
      renderQueued = false;
      renderQueueTimer = null;
      renderView();
    }, 1000);
    return;
  }
  const focusRestore = inView ? {
    attrs: [...active.attributes]
      .filter((a) => a.name.startsWith("data-"))
      .map((a) => a.value ? `[${a.name}="${CSS.escape(a.value)}"]` : `[${a.name}]`)
      .join(""),
    value: active.value,
    start: active.selectionStart,
    end: active.selectionEnd,
  } : null;
  const view = $("#view");
  const scrollY = window.scrollY;
  if (state.profile.banned && !state.isAdmin) {
    renderBannedScreen(view);
    return;
  }
  (VIEWS[state.view] || renderHome)(view);
  // One-click install banner sirf Home par (band karne par is device
  // par kuch din nahi dikhta; installed ho to kabhi nahi dikhta).
  if (state.view === "home") insertInstallBanner(view);
  if (state.maintenance && !state.isAdmin) {
    view.insertAdjacentHTML("afterbegin",
      `<div class="announce-banner">${icon("settings")}<span class="grow"><b>${t("Maintenance chal raha hai")}</b> — ${t("App par kuch kaam ho raha hai, kuch cheezein thodi der ke liye slow ho sakti hain.")}</span></div>`);
  }
  if (state.profile.frozen && !state.isAdmin) {
    view.insertAdjacentHTML("afterbegin",
      `<div class="announce-banner">${icon("lock")}<span class="grow"><b>${t("Account freeze hai")}</b> — ${t("Aap dekh sakte ho lekin message/post nahi bhej sakte.")}</span></div>`);
  }
  // Purana (strong rule se pehle bana) password: reminder banner.
  // Hash se strength pata nahi chalti, isliye private flag +
  // account ki umar se faisla hota hai (auth.js). Password
  // badalte hi flag likh jata hai aur banner band ho jata hai.
  if (ownPrivateLoaded && needsPasswordReminder(state.user, ownPrivate)) {
    view.insertAdjacentHTML("afterbegin",
      `<div class="announce-banner pw-reminder">${icon("lock")}<span class="grow"><b>${t("Apna password strong karo")}</b> — ${t("Tumhara password purane niyam se bana tha. Suraksha ke liye mazboot naya password rakho.")}</span><span class="pw-reminder-actions"><button class="btn btn-sm" data-pw-reminder>${t("Abhi change karo")}</button><button class="btn btn-sm btn-ghost" data-pw-later>${t("Do it later")}</button></span></div>`);
    const pwBtn = $("[data-pw-reminder]", view);
    if (pwBtn) pwBtn.onclick = () => loadProfile()
      .then((m) => m.openChangePassword())
      .catch((err) => toast(friendlyError(err), true));
    const laterBtn = $("[data-pw-later]", view);
    if (laterBtn) laterBtn.onclick = async () => {
      // 7 din chup, phir halka reminder phir aayega.
      const until = Date.now() + 7 * 24 * 60 * 60 * 1000;
      ownPrivate.passwordReminderSnoozeUntil = until;
      laterBtn.closest(".pw-reminder")?.remove();
      try { await savePrivateState(state.user.uid, { passwordReminderSnoozeUntil: until }); }
      catch (_) { /* is session me to chup rahega hi */ }
    };
  }
  const banner = announcementBannerHTML();
  if (banner) {
    view.insertAdjacentHTML("afterbegin", banner);
    const closeBtn = $("[data-announce-close]", view);
    if (closeBtn) closeBtn.onclick = () => {
      const id = closeBtn.closest("[data-announce]")?.dataset.announce;
      try {
        const dismissed = JSON.parse(localStorage.getItem("yari-ann-dismissed") || "[]");
        dismissed.push(id);
        localStorage.setItem("yari-ann-dismissed", JSON.stringify(dismissed.slice(-50)));
      } catch (_) { /* ignore */ }
      closeBtn.closest("[data-announce]")?.remove();
    };
  }
  if (focusRestore?.attrs) {
    const again = view.querySelector(focusRestore.attrs);
    if (again) {
      // Post ho chuka ho to composer khaali hi rahega — purana
      // text focus-restore se wapas nahi aana chahiye. Isliye
      // value sirf search/comment jaise box me wapas rakho jahan
      // render ne use khaali kar diya ho lekin draft bacha ho.
      if (again.value !== focusRestore.value
          && !again.hasAttribute("data-post-text")) {
        again.value = focusRestore.value;
      }
      again.focus({ preventScroll: true });
      try { again.setSelectionRange(focusRestore.start, focusRestore.end); } catch (_) {}
    }
  }
  window.scrollTo(0, scrollY);
}
