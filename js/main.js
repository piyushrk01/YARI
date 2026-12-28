// YARI — app orchestration: auth state, data subscriptions, navigation,
// header/bottom-nav rendering.

import {
  auth, db, onAuthStateChanged, collection, doc, query, where,
  limit, onSnapshot, updateDoc, serverTimestamp,
} from "./firebase-init.js";
import { state, $, esc, avatarHTML, icon, toast, friendlyError, toMillis } from "./core.js";
import { renderAuthScreen } from "./auth.js";
import { renderFriends } from "./friends.js";
import {
  renderChats, renderGroups, openChatRoom, closeChatRoom, isChatOpen,
  refreshRoomHeader,
} from "./chat.js";
import { renderHome } from "./social.js";
import { renderNotifications, unreadNotifCount } from "./notifications.js";
import { renderProfile, currentTheme, setTheme } from "./profile.js";

const VIEWS = {
  home: renderHome,
  chats: renderChats,
  friends: renderFriends,
  groups: renderGroups,
  profile: renderProfile,
  notifications: renderNotifications,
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

export function startApp() {
  state.navigate = navigate;
  state.openChat = (convId) => openChatRoom(convId);
  state.refresh = () => { renderShell(); renderView(); };

  onAuthStateChanged(auth, async (user) => {
    teardownSubscriptions();
    closeChatRoom();
    state.user = user;
    if (!user) {
      state.profile = null;
      showAuth();
      hideSplash();
      return;
    }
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

function showApp() {
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app").classList.remove("hidden");
  renderShell();
  renderView();
}

function teardownSubscriptions() {
  state.unsubscribers.forEach((u) => { try { u(); } catch (_) {} });
  state.unsubscribers = [];
  if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
  if (presenceHandler) {
    document.removeEventListener("visibilitychange", presenceHandler);
    presenceHandler = null;
  }
  state.users = new Map();
  state.friends = new Set();
  state.requestsIn = [];
  state.requestsOut = [];
  state.conversations = [];
  state.posts = [];
  state.stories = [];
  state.notifications = [];
}


// Profile ka woh hissa jo screen par dikhta hai (lastSeen chhod kar) —
// heartbeat par faltu re-render rokne ke liye.
function profileSignature(p) {
  if (!p) return "";
  const { lastSeen, ...rest } = p;
  return JSON.stringify(rest);
}

function subscribeAll(uid) {
  return new Promise((resolve, reject) => {
    let profileLoaded = false;
    const onError = (err) => {
      console.error(err);
      if (!profileLoaded) reject(err);
      else toast(friendlyError(err), true);
    };
    const sub = (q, handler) => state.unsubscribers.push(onSnapshot(q, handler, onError));
    const rerender = () => { if (state.profile) { renderShell(); renderView(); } };

    // Meri profile — pehli baar aate hi app dikhao.
    sub(doc(db, "users", uid), (snap) => {
      if (!snap.exists()) {
        if (!profileLoaded) reject(new Error("Profile nahi mili. Dobara login karke dekho, ya admin se kaho."));
        return;
      }
      const prev = state.profile;
      state.profile = { id: snap.id, ...snap.data() };
      state.users.set(uid, state.profile);
      if (!profileLoaded) {
        profileLoaded = true;
        showApp();
        resolve();
      } else if (profileSignature(prev) !== profileSignature(state.profile)) {
        // Sirf lastSeen badla ho (heartbeat) to poora view dobara mat banao.
        rerender();
      }
    });

    // Saare users (search / naam / photo ke liye). Free plan ke liye
    // limit rakhi hai — dost-circle ke liye 500 kaafi hai.
    sub(query(collection(db, "users"), limit(500)), (snap) => {
      let changed = false;
      snap.docs.forEach((d) => {
        const next = { id: d.id, ...d.data() };
        if (profileSignature(state.users.get(d.id)) !== profileSignature(next)) changed = true;
        state.users.set(d.id, next);
      });
      // Kisi ka sirf lastSeen badla ho to re-render ki zaroorat nahi —
      // online dot agle kisi render par taaza ho jayega.
      if (changed) rerender();
    });

    // Dosti
    sub(query(collection(db, "friendships"), where("users", "array-contains", uid), limit(500)), (snap) => {
      state.friends = new Set(
        snap.docs.flatMap((d) => d.data().users).filter((u) => u !== uid));
      rerender();
    });

    // Friend requests (aayi hui + bheji hui)
    sub(query(collection(db, "friendRequests"), where("to", "==", uid), limit(100)), (snap) => {
      state.requestsIn = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      rerender();
    });
    sub(query(collection(db, "friendRequests"), where("from", "==", uid), limit(100)), (snap) => {
      state.requestsOut = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === "pending");
      rerender();
    });

    // Chats + groups
    sub(query(collection(db, "conversations"), where("members", "array-contains", uid), limit(200)), (snap) => {
      state.conversations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      rerender();
      if (isChatOpen()) refreshRoomHeader();
    });

    // Feed / stories / notifications: orderBy query me nahi lagaya taaki
    // Firestore composite index banane ki zaroorat na pade — sorting
    // yahin client par ho jati hai.
    const byNewest = (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt);
    sub(query(collection(db, "posts"), where("audience", "array-contains", uid),
      limit(100)), (snap) => {
      state.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest).slice(0, 60);
      rerender();
    });
    sub(query(collection(db, "stories"), where("audience", "array-contains", uid),
      limit(100)), (snap) => {
      state.stories = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest);
      rerender();
    });
    sub(query(collection(db, "notifications"), where("to", "==", uid),
      limit(100)), (snap) => {
      state.notifications = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest).slice(0, 80);
      rerender();
    });

    // Presence heartbeat (online / last seen). Free plan par har write
    // ginna padta hai, isliye 5 minute me ek baar, aur sirf jab app
    // screen par dikh raha ho. "Online" ki seema core.js me 6 minute hai.
    let lastPing = 0;
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastPing < 60 * 1000) return;
      lastPing = Date.now();
      updateDoc(doc(db, "users", uid),
        { lastSeen: serverTimestamp() }).catch(() => {});
    };
    ping();
    heartbeat = setInterval(ping, 5 * 60 * 1000);
    presenceHandler = ping;
    document.addEventListener("visibilitychange", presenceHandler);
  });
}

function navigate(view) {
  state.view = view;
  closeChatRoom();
  renderShell();
  renderView();
  $("#view").scrollTop = 0;
  window.scrollTo(0, 0);
}

function unreadChatCount() {
  if (!state.user) return 0;
  return state.conversations.reduce((sum, c) => sum + (c.unread?.[state.user.uid] || 0), 0);
}

function renderShell() {
  if (!state.profile) return;
  const dark = currentTheme() === "dark";
  const notifCount = unreadNotifCount();
  $("#app-header").innerHTML = `
    <div class="brand"><img src="icons/icon-192.png" alt="" /><span>YARI</span></div>
    <div class="header-spacer"></div>
    <button class="icon-btn" data-header-search aria-label="Dost search karo">${icon("search")}</button>
    <button class="icon-btn" data-header-theme aria-label="Theme badlo">${icon(dark ? "sun" : "moon")}</button>
    <button class="icon-btn" data-header-notifs aria-label="Notifications">
      ${icon("bell")}${notifCount ? `<span class="badge">${notifCount > 99 ? "99+" : notifCount}</span>` : ""}
    </button>
    <button data-header-profile aria-label="Meri profile">${avatarHTML(state.profile, "sm")}</button>`;
  $("[data-header-search]").onclick = () => navigate("friends");
  $("[data-header-theme]").onclick = () => {
    setTheme(dark ? "light" : "dark");
    renderShell();
    renderView();
  };
  $("[data-header-notifs]").onclick = () => navigate("notifications");
  $("[data-header-profile]").onclick = () => navigate("profile");

  const chatCount = unreadChatCount();
  const requestCount = state.requestsIn.length;
  $("#bottom-nav").innerHTML = NAV.map((item) => {
    const badge = item.id === "chats" || item.id === "groups"
      ? (item.id === "chats" ? chatCount : 0)
      : item.id === "friends" ? requestCount : 0;
    return `
    <button class="nav-item ${state.view === item.id ? "active" : ""}" data-nav="${item.id}">
      ${icon(item.icon)}
      <span>${item.label}</span>
      ${badge ? `<span class="nav-badge">${badge > 99 ? "99+" : badge}</span>` : ""}
    </button>`;
  }).join("");
  document.querySelectorAll("[data-nav]").forEach((b) => {
    b.onclick = () => navigate(b.dataset.nav);
  });
}

let renderQueued = false;
function renderView() {
  if (!state.profile || renderQueued) return;
  // Chat khula ho to peeche ka view dobara mat banao (typing disturb hoga).
  if (isChatOpen()) return;
  // User kuch type kar raha ho ya post ke liye photo choose ki ho to
  // re-render rok do (composer/comment/search disturb na ho).
  const active = document.activeElement;
  const typingInView = active && ["TEXTAREA", "INPUT"].includes(active.tagName)
    && $("#view").contains(active);
  const mediaChosen = !!document.querySelector("[data-post-preview] .media-preview");
  if (typingInView || mediaChosen) {
    renderQueued = true;
    setTimeout(() => { renderQueued = false; renderView(); }, 4000);
    return;
  }
  const view = $("#view");
  const scrollY = window.scrollY;
  (VIEWS[state.view] || renderHome)(view);
  window.scrollTo(0, scrollY);
}
