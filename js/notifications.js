// YARI — notification center + system notifications.
// Sachai (v1.9.0): app khula ho (chahe background tab me) to naya
// message/request system notification ban kar phone par dikhta hai
// (Notification API + service worker showNotification), aur app
// icon par unread badge bhi lagta hai (Badging API, jahan support
// ho). App poori band ho tab wala asal background push isse NAHI
// hota — uske liye Firebase Cloud Messaging (FCM) + server se
// bhejna padta hai, jo current static setup me nahi hai. FCM jodne
// ke exact steps README/SECURITY me likhe hain. Fake push nahi hai.

import {
  db, doc, writeBatch,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, fmtAgo, toast, friendlyError, icon,
} from "./core.js";
import { t } from "./i18n.js";
import { getSettings } from "./settings.js";
import { avatarUrl } from "./media.js";

// Notification ka title/body type + actor ke naam se current language me
// banao. Stored title/body purane (Hinglish) hain — unknown type ya actor
// na mile to wahi dikhao. Message/comment ka preview (user ka likha)
// stored body se hi aata hai.
// Group ka naam: pehle apni conversations se (taaza naam), na
// mile (group chhod diya / purani notification) to stored body
// ke quotes se — chat.js body me "\"GroupNaam\" group" likhta hai.
function groupNameOf(n) {
  const conv = state.conversations.find((c) => c.id === n.refId);
  if (conv?.type === "group" && conv.name) return conv.name;
  // Body ke quotes sirf group-add notification me group naam
  // hain; message preview ke quotes ko naam mat samjho.
  if (n.type !== "group") return "";
  const m = String(n.body || "").match(/"([^"]{1,80})"/);
  return m ? m[1] : "";
}

function localizedNotif(n) {
  // Admin notification (v2.3.0 #51): title hamesha paane wale ki
  // language me, admin ka naam/photo kabhi nahi (pehchan chhupi
  // rahe). Body admin ka likha hua hai — jaisa likha waisa.
  if (n.type === "admin") {
    return { title: t("Admin ka sandesh:"), body: n.body || "" };
  }
  const actor = state.users.get(n.actorId);
  const name = actor?.name || actor?.username;
  const group = groupNameOf(n);
  if (!name) {
    // Actor ki profile abhi load nahi (saare users load nahi
    // hote) — group naam phir bhi title me rakho, baaki stored.
    if (n.type === "group" && group) {
      return { title: t("Aapko \"{group}\" group me add kiya gaya", { group }),
               body: n.body || "" };
    }
    return { title: n.title, body: n.body };
  }
  switch (n.type) {
    case "friend_request":
      return { title: t("{name} ne friend request bheji", { name }),
               body: t("Dost wale page se accept ya reject karo.") };
    case "friend_accept":
      return { title: t("{name} ne request accept kar li", { name }),
               body: t("Ab aap dono dost ho — chat shuru karo!") };
    case "message":
      // Group message: title me group ka naam + bhejne wala,
      // sirf "X ka message" se pata nahi chalta tha kahan ka hai.
      return { title: group
                 ? t("\"{group}\" me {name} ka message", { group, name })
                 : t("{name} ka message", { name }),
               body: n.body || t("Naya message aaya hai.") };
    case "group":
      return { title: group
                 ? t("{name} ne aapko \"{group}\" group me add kiya", { name, group })
                 : t("{name} ne aapko group me add kiya", { name }),
               body: n.body || "" };
    case "like":
      return { title: t("{name} ko aapki post pasand aayi", { name }), body: "" };
    case "comment":
      return { title: t("{name} ne aapki post par comment kiya", { name }),
               body: n.body || "" };
    case "mention": {
      const body = String(n.body || "");
      const sep = body.indexOf(": ");
      return { title: t("{name} ne aapko mention kiya", { name }),
               body: sep >= 0 ? body.slice(sep + 2) : body };
    }
    default:
      return { title: n.title, body: n.body };
  }
}

// Band ki hui type ki notifications dikhti hi nahi. Pasand private
// state me hai, isliye bhejne wala use padh nahi sakta — filter
// yahan, paane wale ke device par lagta hai. Block kiye user
// (actor) ki notification bhi yahin rukti hai — list me bhi nahi,
// unread badge me bhi nahi (unreadNotifCount isi par chalta hai).
// Blocked list private state se state.profile.blocked me aati hai.
const LOCAL_NOTIF_KEY = "yari-local-notifs";
export function localNotifications() {
  try { return JSON.parse(localStorage.getItem(LOCAL_NOTIF_KEY) || "[]"); }
  catch (_) { return []; }
}
function saveLocal(list) {
  try { localStorage.setItem(LOCAL_NOTIF_KEY, JSON.stringify(list.slice(0, 30))); } catch (_) {}
}
// Message auto-delete se pehle save warning: notification section
// me entry + app khula ho to phone notification. Pehchan asal
// expiry hai — padhne/action ke baad wahi warning dobara nahi.
export function addSaveNotification(convId, expiryKey, when) {
  const id = `local-save-${convId}-${expiryKey}`;
  const list = localNotifications();
  if (list.some((n) => n.id === id)) return;
  const title = t("Messages save kar lo");
  const body = t("Purane messages {when} par auto-delete ho jayenge. Rakhna hai to chat khol kar PDF download karo ya starred/pinned karo.", { when });
  list.unshift({ id, type: "save", refId: convId, title, body,
    read: false, createdAt: Date.now() });
  saveLocal(list);
  showSystemNotification(title, body, { type: "save", refId: convId, tag: id });
  state.refresh?.();
}
function visibleNotifications() {
  const prefs = getSettings().notifications || {};
  const blocked = state.profile?.blocked || [];
  return [...localNotifications(), ...state.notifications].filter((n) => {
    // Admin ka sandesh hamesha dikhega — band type ya block se
    // nahi rukega (account wali zaroori baat ho sakti hai).
    if (n.type === "admin" || n.type === "save") return true;
    if (blocked.includes(n.actorId)) return false;
    const key = (n.type === "message" || n.type === "group")
      ? "messages" : "social";
    return prefs[key] !== false;
  });
}

// Per-chat mute: muted chat ki notification center me dikhti hai
// (muted nishan ke saath) lekin badge/sound/phone-notification
// me nahi gin-ti — mute ka matlab hi shanti hai.
export function isMutedNotif(n) {
  if (n.type !== "message" && n.type !== "group") return false;
  const conv = state.conversations.find((c) => c.id === n.refId);
  return !!conv && (conv.mutedBy || []).includes(state.user?.uid);
}
const alertable = (list) => list.filter((n) => !isMutedNotif(n));

export const unreadNotifCount = () =>
  alertable(visibleNotifications()).filter((n) => !n.read).length;

// Grouping: ek hi chat/post ke kai notification ek row me —
// taaza wala upar, ginti saath me. Duplicate id bhi yahin saaf.
function groupedNotifications() {
  const seen = new Set();
  const groups = new Map();
  for (const n of visibleNotifications()) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    // Like aur comment alag group: pehle dono ek "post:" group me
    // mil jate the — comment ki khabar like ke peeche chhup jati
    // thi aur row kholne par comments bhi nahi khulte the.
    const key = (n.type === "message" || n.type === "group")
      ? `chat:${n.refId || n.actorId}`
      : (n.type === "like" || n.type === "comment" || n.type === "mention")
        ? `${n.type}:${n.refId || n.id}`
        : n.type === "admin" ? `admin:${n.id}` // har sandesh alag row
        : `${n.type}:${n.actorId || n.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n);
  }
  return [...groups.values()]
    .map((items) => ({ items, latest: items[0],
      unread: items.filter((n) => !n.read).length }));
}

// Screen par ek baar me 50 group — usse zyada hon to neeche saaf
// likha aayega (chup-chaap gayab nahi).
const NOTIF_GROUP_LIMIT = 50;

export async function markAllNotificationsRead() {
  // Sirf dikh rahi (visible) notifications mark karo — band type
  // wali chup-chaap read nahi hongi.
  const unread = visibleNotifications().filter((n) => !n.read);
  if (!unread.length) return;
  saveLocal(localNotifications().map((n) => ({ ...n, read: true })));
  const remote = unread.filter((n) => !String(n.id).startsWith("local-"));
  if (!remote.length) return;
  const batch = writeBatch(db);
  remote.slice(0, 400).forEach((n) =>
    batch.update(doc(db, "notifications", n.id), { read: true }));
  await batch.commit();
}


// Purani padhi hui notifications saaf karo (30 din se purani,
// ya saari padhi hui) — center halka rahe.
export async function cleanupOldNotifications(allRead = false) {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const targets = state.notifications.filter((n) => n.read
    && (allRead || (n.createdAt?.toMillis?.() || 0) < cutoff));
  for (let i = 0; i < targets.length; i += 400) {
    const batch = writeBatch(db);
    targets.slice(i, i + 400).forEach((n) =>
      batch.delete(doc(db, "notifications", n.id)));
    await batch.commit();
  }
  return targets.length;
}

// ---------- System notification + app icon badge ----------
// Permission sirf user ke tap par mangi jati hai (Settings wala
// button) — app khulte hi popup nahi aata.
export function systemNotifPermission() {
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission; // "default" | "granted" | "denied"
}

export async function requestSystemNotifPermission() {
  if (!("Notification" in window)) return "unsupported";
  try {
    const result = await Notification.requestPermission();
    if (result === "granted") {
      await showSystemNotification(t("YARI notifications on ho gayi"),
        t("Ab naya message ya friend request aane par phone par notification dikhega (app khula/background me ho tab)."),
        { type: "info" });
    }
    return result;
  } catch (_) {
    return Notification.permission;
  }
}

// App icon badge (home-screen icon par unread ginti). Sirf kuch
// browser/PWA me support hai — na ho to chup-chaap kuch nahi.
let lastBadge = -1;
export function updateAppBadge(count) {
  const n = Math.max(0, Math.floor(count || 0));
  if (n === lastBadge) return;
  lastBadge = n;
  try {
    if (n > 0 && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (n === 0 && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch (_) { /* support nahi — theek hai */ }
}

async function showSystemNotification(title, body, data = {}) {
  if (systemNotifPermission() !== "granted") return;
  const prefs = getSettings().notifications || {};
  const options = {
    body: body || "",
    icon: data.icon || "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: data.tag || "yari-notification",
    renotify: true,
    silent: prefs.sound === false,
    vibrate: prefs.vibration === false ? [] : [80, 40, 80],
    timestamp: Date.now(),
    data: { notifType: data.type || "", refId: data.refId || "" },
  };
  try {
    // Service worker se dikhao taaki background tab me bhi aaye
    // aur tap par app khule (sw.js notificationclick).
    const reg = await navigator.serviceWorker?.ready;
    if (reg?.showNotification) {
      await reg.showNotification(title, options);
      return;
    }
  } catch (_) { /* neeche wala raasta try karo */ }
  try { new Notification(title, options); } catch (_) { /* ignore */ }
}

// Kaunsi notifications pehle dekh li hain — pehla snapshot sirf
// seed hota hai, taaki login par purani unread ka shor na mache.
// Uske baad jo nayi aaye aur app screen par na ho (background
// tab / dusri app), usi par system notification bajta hai.
// Settings me band type aur blocked user ki notification yahan
// bhi nahi aati (visibleNotifications wahi filter hai).
let audioCtx = null;
function playNotifSound() {
  const prefs = getSettings().notifications || {};
  if (prefs.sound === false) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.25);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(); osc.stop(audioCtx.currentTime + 0.3);
  } catch (_) { /* awaaz na baje to koi baat nahi */ }
}
function vibratePhone() {
  const prefs = getSettings().notifications || {};
  if (prefs.vibration === false) return;
  try { navigator.vibrate?.([80, 40, 80]); } catch (_) {}
}

let seenNotifIds = null;
export function resetSystemNotifications() {
  seenNotifIds = null;
  updateAppBadge(0);
}
export function onNotificationsSnapshot() {
  const visible = visibleNotifications();
  // App icon badge main.js renderShell lagata hai (notification +
  // chat unread mila kar) — yahan dobara nahi, warna ginti ladegi.
  if (seenNotifIds === null) {
    seenNotifIds = new Set(state.notifications.map((n) => n.id));
    return;
  }
  const fresh = alertable(visible)
    .filter((n) => !seenNotifIds.has(n.id) && !n.read);
  state.notifications.forEach((n) => seenNotifIds.add(n.id));
  if (!fresh.length) return;
  playNotifSound();
  vibratePhone();
  const appInFront = document.visibilityState === "visible" && document.hasFocus();
  if (appInFront) return; // app saamne hai — badge + awaaz kaafi hai
  // Ek hi chat/post ki kai nayi ek saath: ek hi notification,
  // ginti ke saath (duplicate shor nahi). Zyada se zyada 3 group.
  const byTag = new Map();
  for (const n of fresh) {
    const tag = `yari-${n.type}-${n.refId || n.actorId || n.id}`;
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(n);
  }
  [...byTag.entries()].slice(0, 3).forEach(([tag, items]) => {
    const n = items[0];
    const { title, body } = localizedNotif(n);
    const actor = state.users.get(n.actorId);
    showSystemNotification(title,
      items.length > 1
        ? t("{count} naye notification — {body}", { count: items.length, body })
        : body,
      { type: n.type, refId: n.refId || "", tag,
        // Admin ki photo kabhi nahi — pehchan chhupi rahe.
        icon: n.type !== "admin" && actor?.photoURL
          ? avatarUrl(actor.photoURL, 192) : "" });
  });
}

export function renderNotifications(el) {
  const allGroups = groupedNotifications();
  const groups = allGroups.slice(0, NOTIF_GROUP_LIMIT);
  const list = visibleNotifications();
  const prefs = getSettings().notifications || {};
  const someOff = prefs.messages === false || prefs.social === false;
  const hasRead = list.some((n) => n.read);
  el.innerHTML = `
    <div class="greeting">${t("Notifications")}</div>
    <p class="muted notif-sub">${t("Message, friend request, like, comment — sab yahan.")}</p>
    <div class="notif-actions">
      ${unreadNotifCount() ? `<button class="btn btn-ghost btn-sm" data-mark-all>${t("Sab padha hua mark karo")}</button>` : ""}
      ${hasRead ? `<button class="btn btn-ghost btn-sm" data-clean-old>${t("Padhi hui saaf karo")}</button>` : ""}
    </div>
    ${!state.loaded.notifications && !groups.length
      ? `<div class="empty">${t("Load ho raha hai…")}</div>` : ""}
    ${groups.length ? `<div class="list">${groups.map((g, gi) => {
      const n = g.latest;
      const actor = state.users.get(n.actorId);
      const { title, body } = localizedNotif(n);
      const muted = isMutedNotif(n);
      return `
      <button class="notif-row ${g.unread ? "unread is-unread" : ""}" data-notif-group="${gi}"${g.unread ? ` aria-label="${esc(t("Naya"))}: ${esc(title)}"` : ""}>
        ${n.type === "admin"
          ? `<span class="avatar sm" aria-hidden="true">${icon("shield")}</span>`
          : avatarHTML(actor, "sm")}
        <span class="grow notif-text">
          <b class="notif-title">${esc(title)}${g.items.length > 1 ? ` <span class="notif-count" title="${esc(t("{count} notifications ek saath", { count: g.items.length }))}">×${g.items.length}</span>` : ""}</b>
          ${body ? `<span class="notif-body">${esc(body)}</span>` : ""}
          <span class="muted small notif-meta">${esc(fmtAgo(n.createdAt))}${muted ? ` · ${icon("mute")} ${t("Mute hai")}` : ""}</span>
        </span>
        ${g.unread ? `<span class="unread-pill">${t("Naya")}</span>` : ""}
      </button>`;
    }).join("")}</div>`
    : state.loaded.notifications ? `<div class="empty"><b>${t("Koi notification nahi hai.")}</b><br>${someOff
        ? t("Kuch notification types Settings me band hain, isliye wo yahan nahi dikhte.")
        : t("Message ya friend request aane par yahan dikhega.")}${someOff
        ? `<br><button class="btn btn-ghost btn-sm" data-notif-settings style="margin-top:12px">${t("Settings kholo")}</button>` : ""}</div>` : ""}
    ${allGroups.length > NOTIF_GROUP_LIMIT
      ? `<p class="muted small notif-cap-note">${esc(t("Abhi taaza {shown} notification groups dikh rahe hain — kul {total} hain. Padhi hui saaf karne se purani bhi dikhengi.", { shown: NOTIF_GROUP_LIMIT, total: allGroups.length }))}</p>` : ""}
    <p class="muted small notif-foot">
      ${icon("info")} ${t("Phone notification Settings se on karo — app khula ya background me ho to naya message/request phone par dikhega. App poori band ho tab wala push abhi nahi hai; uske liye Firebase Cloud Messaging + server chahiye hoga.")}
    </p>`;

  const settingsBtn = $("[data-notif-settings]", el);
  if (settingsBtn) settingsBtn.onclick = () => state.navigate("settings");
  const markBtn = $("[data-mark-all]", el);
  if (markBtn) markBtn.onclick = async () => {
    try { await markAllNotificationsRead(); toast(t("Sab notifications padhe hue mark kar diye.")); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const cleanBtn = $("[data-clean-old]", el);
  if (cleanBtn) cleanBtn.onclick = async () => {
    cleanBtn.disabled = true;
    try {
      const removed = await cleanupOldNotifications(true);
      toast(t("{count} padhi hui notifications saaf ho gayi.", { count: removed }));
    } catch (err) { toast(friendlyError(err), true); cleanBtn.disabled = false; }
  };

  $$("[data-notif-group]", el).forEach((b) => b.onclick = async () => {
    const g = groups[Number(b.dataset.notifGroup)];
    if (!g) return;
    const n = g.latest;
    // Group ki saari unread ek saath padhi hui mark karo.
    const unread = g.items.filter((x) => !x.read);
    if (unread.length) {
      saveLocal(localNotifications().map((x) =>
        unread.some((u) => u.id === x.id) ? { ...x, read: true } : x));
      const remote = unread.filter((x) => !String(x.id).startsWith("local-"));
      if (remote.length) {
        const batch = writeBatch(db);
        remote.slice(0, 400).forEach((x) =>
          batch.update(doc(db, "notifications", x.id), { read: true }));
        batch.commit().catch(() => {});
      }
    }
    if (n.type === "message" || n.type === "group" || n.type === "save") {
      if (n.refId) state.openChat(n.refId);
      else state.navigate("chats");
    } else if (n.type === "friend_request" || n.type === "friend_accept") {
      state.navigate("friends");
    } else if (n.type === "mention") {
      const [kind, a, b] = String(n.refId || "").split(":");
      if (kind === "chat" && a) state.openChat(a);
      else if ((kind === "post" || kind === "comment") && a) {
        const { openPostFromNotification } = await import("./social.js");
        openPostFromNotification(a, kind === "comment");
      } else state.navigate("home");
    } else if (n.type === "like" || n.type === "comment") {
      if (n.refId) {
        const { openPostFromNotification } = await import("./social.js");
        openPostFromNotification(n.refId, n.type === "comment");
      } else state.navigate("home");
    } else {
      state.navigate("notifications");
    }
  });
}
