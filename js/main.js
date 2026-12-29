// YARI — app orchestration: auth state, data subscriptions, navigation,
// header/bottom-nav rendering.

import {
  auth, db, onAuthStateChanged, collection, doc, query, where,
  limit, onSnapshot, updateDoc, serverTimestamp, enableNetwork,
} from "./firebase-init.js";
import {
  state, $, esc, avatarHTML, icon, toast, friendlyError, toMillis,
  isModalOpen, clearModalLayer, isOnline, chatPref,
} from "./core.js";
import {
  initHistory, pushHistory, resetHistory, saveRoute, readSavedRoute,
  clearRoute, setRouteUid, seedHistory, ROUTE_VIEWS,
} from "./history.js";
import { renderAuthScreen, renderProfileSetup, renderAddEmailScreen, renderSetPasswordScreen, userNeedsPassword, profileHasEmail, handleRedirectResult } from "./auth.js";
import { renderFriends, renderUserProfile } from "./friends.js";
import {
  renderChats, renderGroups, openChatRoom, closeChatRoom, isChatOpen,
  refreshRoomHeader, isBlockedDM,
} from "./chat.js";
import { renderHome, sweepExpiredStories } from "./social.js";
import {
  renderNotifications, unreadNotifCount, onNotificationsSnapshot,
  updateAppBadge, resetSystemNotifications,
} from "./notifications.js";
import { renderProfile, renderSettings } from "./profile.js";
// admin.js yahan static import NAHI hai — wo sirf admin login par
// dynamic import hota hai (neeche loadAdminModule), taaki normal
// user ke phone par admin panel ka code download hi na ho.
import { t, onLanguageChange } from "./i18n.js";
import {
  initSettings, reconcileSettings, getSettings, resetSettingsForLogin,
} from "./settings.js";
import { openJoinGroup } from "./chat.js";
import { logout } from "./auth.js";
import {
  ensureDeviceAllowed, renderDeviceLimitScreen, startDeviceHeartbeat,
  stopDeviceHeartbeat, watchOwnDevice,
} from "./devices.js";
import { installBannerHTML, bindInstall } from "./install.js";
import { loadLocalProfileImages } from "./appearance.js";
import { syncSnowfall } from "./snowfall.js";
import {
  loadAndMigratePrivateState, privateStateRef,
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
    adminModule = import("./admin.js").catch((err) => {
      adminModule = null; // offline fail ho to dobara koshish ho sake
      throw err;
    });
  }
  return adminModule;
}
function renderAdminView(el) {
  el.innerHTML = `<div class="empty">${t("Load ho raha hai…")}</div>`;
  loadAdminModule()
    .then((m) => { if (state.view === "admin") m.renderAdmin(el); })
    .catch((err) => {
      el.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
    });
}

const VIEWS = {
  home: renderHome,
  chats: renderChats,
  friends: renderFriends,
  groups: renderGroups,
  profile: renderProfile,
  // Dusre user ki profile: card/modal nahi, poori screen ka page.
  user: (el) => renderUserProfile(el, state.profileUid),
  settings: renderSettings,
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
let profileSetupTimer = null;
let ownPrivate = {};       // mera private state (blocked/starred/prefs/settings)
let prevUid = null;        // logout pehchanne ke liye (route clear)
let routeRestoredFor = null; // kis uid ke liye refresh-restore ho gaya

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
        renderDeviceLimitScreen(deviceLimitDevices);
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
      toast(friendlyError(err), true);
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
function showDeviceLimit(devices) {
  deviceLimitPending = true;
  deviceLimitDevices = devices || [];
  $("#app").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  const authScreen = $("#auth-screen");
  authScreen.classList.remove("hidden");
  renderDeviceLimitScreen(deviceLimitDevices);
}

function showApp() {
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app").classList.remove("hidden");
  restoreRoute(); // refresh ke baad wahi page/chat/profile
  renderShell();
  renderView();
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
  const joinCode = new URLSearchParams(location.search).get("join");
  const banned = state.profile?.banned && !state.isAdmin;
  const openRest = async () => {
    if (joinCode || banned) return; // invite link / restricted: sirf tab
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
function dataChanged(key, data) {
  let sig;
  try { sig = JSON.stringify(data, (k, v) =>
    (v && typeof v.toMillis === "function") ? v.toMillis() : v); }
  catch (_) { return true; }
  if (lastDataSig.get(key) === sig) return false;
  lastDataSig.set(key, sig);
  return true;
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
    const onError = (err) => {
      console.error(err);
      if (!profileLoaded) reject(err);
      else toast(friendlyError(err), true);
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
      const start = () => {
        if (stopped) return;
        unsub = onSnapshot(q, (snap) => { retries = 0; handler(snap); }, (err) => {
          // silent listener (public posts): nayi rules publish hone se
          // pehle permission-denied aayega — toast spam nahi, bas retry.
          if (!opts.silent) onError(err); else console.warn(err);
          if (stopped) return;
          retries += 1;
          const delay = Math.min(30000, 2000 * retries);
          retryTimer = setTimeout(start, delay);
        });
      };
      start();
      state.unsubscribers.push(() => {
        stopped = true;
        if (retryTimer) clearTimeout(retryTimer);
        if (unsub) { try { unsub(); } catch (_) {} }
      });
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
              console.warn("Device check nahi ho paya, entry de rahe hain:", err);
              return { allowed: true };
            }),
          ]);
          if (state.user?.uid !== uid) return;
          loadLocalProfileImages(uid).then(() => rerender()).catch(() => {});
          if (!gate.allowed) {
            showDeviceLimit(gate.devices);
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

    // Saare users (search / naam / photo ke liye). Free plan ke liye
    // limit rakhi hai — dost-circle ke liye 500 kaafi hai.
    sub(query(collection(db, "users"), limit(500)), (snap) => {
      let changed = false;
      const seen = new Set();
      snap.docs.forEach((d) => {
        seen.add(d.id);
        const next = { id: d.id, ...d.data() };
        if (profileSignature(state.users.get(d.id)) !== profileSignature(next)) changed = true;
        state.users.set(d.id, next);
      });
      // Snapshot se gayab user = delete ho chuka user. Map se bhi
      // hatao, warna wo search/list me zinda dikhta rehta tha.
      // Apna uid chhodo — apni profile alag listener se aati hai.
      for (const knownUid of [...state.users.keys()]) {
        if (!seen.has(knownUid) && knownUid !== uid) {
          state.users.delete(knownUid);
          changed = true;
        }
      }
      // Sirf lastSeen/online badla ho to poori screen dobara mat
      // banao — sirf online dot/chip taaza karo (blink fix).
      if (changed) rerender();
      else paintPresence();
      if (isChatOpen()) refreshRoomHeader();
    });

    // Dosti
    sub(query(collection(db, "friendships"), where("users", "array-contains", uid), limit(500)), (snap) => {
      state.friends = new Set(
        snap.docs.flatMap((d) => asArray(d.data().users)).filter((u) => u !== uid));
      if (dataChanged("friends", [...state.friends].sort())) rerender();
    });

    // Friend requests (aayi hui + bheji hui)
    sub(query(collection(db, "friendRequests"), where("to", "==", uid), limit(100)), (snap) => {
      state.requestsIn = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      if (dataChanged("reqIn", state.requestsIn)) rerender();
    });
    sub(query(collection(db, "friendRequests"), where("from", "==", uid), limit(100)), (snap) => {
      state.requestsOut = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      if (dataChanged("reqOut", state.requestsOut)) rerender();
    });

    // Chats + groups
    sub(query(collection(db, "conversations"), where("members", "array-contains", uid), limit(200)), (snap) => {
      state.conversations = snap.docs.map((d) => normalizeConversation({ id: d.id, ...d.data() }));
      state.loaded.conversations = true;
      if (dataChanged("convs", state.conversations)) rerender();
      if (isChatOpen()) refreshRoomHeader();
    });

    // Feed / stories / notifications: orderBy query me nahi lagaya taaki
    // Firestore composite index banane ki zaroorat na pade — sorting
    // yahin client par ho jati hai.
    const byNewest = (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt);
    // Feed = doston ki posts (audience query) + sabki PUBLIC posts
    // (visibility query). Do alag rules-compatible queries, phir
    // merge + dedupe + sort. Private posts of non-friends kabhi
    // aati hi nahi (rules bhi yahi enforce karte hain).
    let audiencePosts = [];
    let publicPosts = [];
    const mergePosts = () => {
      const byId = new Map();
      for (const post of [...audiencePosts, ...publicPosts]) byId.set(post.id, post);
      state.posts = [...byId.values()].sort(byNewest).slice(0, 60);
      if (dataChanged("posts", state.posts)) rerender();
    };
    sub(query(collection(db, "posts"), where("audience", "array-contains", uid),
      limit(100)), (snap) => {
      audiencePosts = snap.docs.map((d) => normalizePost({ id: d.id, ...d.data() }));
      state.loaded.posts = true;
      mergePosts();
    });
    sub(query(collection(db, "posts"), where("visibility", "==", "public"),
      limit(100)), (snap) => {
      publicPosts = snap.docs.map((d) => normalizePost({ id: d.id, ...d.data() }));
      mergePosts();
    }, { silent: true });
    // Stories = audience wali (dost + meri private) + PUBLIC
    // stories (koi bhi dekh sakta hai). Do rules-compatible
    // queries, merge + dedupe. Aate hi 24 ghante purani stories
    // ka sweep: expired docs Firestore se delete, list se bahar.
    let audienceStories = [];
    let publicStories = [];
    const mergeStories = () => {
      const byId = new Map();
      for (const st of [...audienceStories, ...publicStories]) byId.set(st.id, st);
      state.stories = sweepExpiredStories([...byId.values()].sort(byNewest));
      if (dataChanged("stories", state.stories)) rerender();
    };
    sub(query(collection(db, "stories"), where("audience", "array-contains", uid),
      limit(100)), (snap) => {
      audienceStories = snap.docs.map((d) => normalizeStory({ id: d.id, ...d.data() }));
      mergeStories();
    });
    sub(query(collection(db, "stories"), where("visibility", "==", "public"),
      limit(100)), (snap) => {
      publicStories = snap.docs.map((d) => normalizeStory({ id: d.id, ...d.data() }));
      mergeStories();
    }, { silent: true });
    sub(query(collection(db, "notifications"), where("to", "==", uid),
      limit(100)), (snap) => {
      state.notifications = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest).slice(0, 80);
      state.loaded.notifications = true;
      // System notification (app background tab me ho to) + app
      // icon badge. Pehla snapshot sirf seed hota hai — purani
      // unread par notification nahi bajti.
      onNotificationsSnapshot();
      if (dataChanged("notifs", state.notifications)) rerender();
    });

    // Mera private state live: dusre device se blocked/starred/
    // settings badle to yahan bhi aa jaye. Rules publish pending
    // hon to permission-denied aayega — silent retry, toast nahi.
    sub(privateStateRef(uid), (snap) => {
      if (!snap.exists()) return;
      ownPrivate = { ...ownPrivate, ...snap.data() };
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
      // Dusre device se block/unblock hua ho aur DM khuli ho to
      // blocked banner + composer turant taaza karo.
      if (isChatOpen()) refreshRoomHeader();
      rerender();
    }, { silent: true });

    // Main admin hoon ya nahi (admins/{uid} doc hai to haan).
    // Ye doc sirf khud/admin padh sakta hai — dusre user ko kabhi
    // pata nahi chalta admin kaun hai.
    sub(doc(db, "admins", uid), (snap) => {
      const was = state.isAdmin;
      state.isAdmin = snap.exists();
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
    sub(query(collection(db, "announcements"), limit(20)), (snap) => {
      state.announcements = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort(byNewest);
      if (dataChanged("announce", state.announcements)) rerender();
    });

    // Presence heartbeat (online / last seen). Owner ki shikayat
    // thi: app band karne par bhi dusre ko online dikhta rehta tha
    // (purana heartbeat 5 minute ka tha, seema 6 minute). Ab:
    //  - App screen par ho to har 10 second me ek write
    //    (online: true + lastSeen). Yahi ek write hai; background
    //    me koi write nahi.
    //  - App band/background (visibilitychange hidden / pagehide)
    //    par turant online: false — dost ko usi pal offline
    //    dikhta hai, 5 second ke andar.
    //  - App crash/kill ho jaye aur offline write na ja paye to
    //    18 second purana heartbeat offline maan liya jata hai
    //    (core.js isOnline + neeche wala 5s tick screen taaza
    //    karta hai).
    // Free plan ka sach: 10s heartbeat = 360 writes/ghana/user
    // jab app khula ho. Isse halka koi bharosemand tarika
    // Firestore me nahi hai (onDisconnect jaisi cheez yahan
    // nahi hoti); isliye write sirf tab, jab app sach me screen
    // par hai, aur "Last seen dikhao" OFF wale ke liye bilkul
    // koi presence write nahi (usey koi dekh hi nahi sakta).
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
      if (!force && now - lastPing < 9000) return;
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
    heartbeat = setInterval(() => ping(), 10 * 1000);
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
    presenceTick = setInterval(presenceCheck, 5 * 1000);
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

function buildShell() {
  shellBuilt = true;
  $("#app-header").innerHTML = `
    <button type="button" class="brand brand-btn" data-header-logo aria-label="YARI"><span class="brand-word">YARI</span></button>
    <div class="header-spacer"></div>
    <button class="icon-btn" data-header-search>${icon("search")}</button>
    <button class="icon-btn hidden" data-header-admin>${icon("shield")}</button>
    <button class="icon-btn" data-header-settings>${icon("settings")}</button>
    <button class="icon-btn" data-header-notifs>
      ${icon("bell")}<span class="badge" data-notif-badge hidden></span>
    </button>
    <button class="icon-btn" data-header-profile></button>`;
  $("[data-header-logo]").onclick = (e) => logoRefresh(e.currentTarget);
  $("[data-header-search]").onclick = () => navigate("friends");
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
  setLabel("[data-header-search]", t("Dost search karo"));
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
  // Font hamesha wahi stylish Pacifico rehta hai; lamba naam ho
  // to sirf size thoda chhota hota hai taaki poora naam dikhe aur
  // pehla akshar (Y) aadha na kate (v2.1.0 fix).
  const brandWord = document.querySelector("[data-header-logo] .brand-word");
  if (brandWord) {
    const headerName = state.profile.verified === true && state.profile.headerName
      ? String(state.profile.headerName).slice(0, 24) : "YARI";
    if (brandWord.textContent !== headerName) brandWord.textContent = headerName;
    const len = headerName.length;
    brandWord.style.fontSize = len <= 6 ? ""
      : `calc(${len <= 10 ? 22 : len <= 14 ? 19 : 16}px * var(--font-scale, 1))`;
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
      try { localStorage.setItem("yari-post-draft", postText.value); }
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
  if (state.view === "home") {
    const installBanner = installBannerHTML({ dismissible: true });
    if (installBanner) {
      view.insertAdjacentHTML("afterbegin", installBanner);
      bindInstall(view);
    }
  }
  if (state.maintenance && !state.isAdmin) {
    view.insertAdjacentHTML("afterbegin",
      `<div class="announce-banner">${icon("settings")}<span class="grow"><b>${t("Maintenance chal raha hai")}</b> — ${t("App par kuch kaam ho raha hai, kuch cheezein thodi der ke liye slow ho sakti hain.")}</span></div>`);
  }
  if (state.profile.frozen && !state.isAdmin) {
    view.insertAdjacentHTML("afterbegin",
      `<div class="announce-banner">${icon("lock")}<span class="grow"><b>${t("Account freeze hai")}</b> — ${t("Aap dekh sakte ho lekin message/post nahi bhej sakte.")}</span></div>`);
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
