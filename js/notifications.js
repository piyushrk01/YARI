// YARI — in-app notification center.
// Note: background push (FCM) is web version me nahi hai; notifications
// app khulne par / app ke andar turant dikhte hain.

import {
  db, doc, updateDoc, writeBatch,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, fmtAgo, toast, friendlyError, icon,
} from "./core.js";
import { t } from "./i18n.js";
import { getSettings } from "./settings.js";

// Notification ka title/body type + actor ke naam se current language me
// banao. Stored title/body purane (Hinglish) hain — unknown type ya actor
// na mile to wahi dikhao. Message/comment ka preview (user ka likha)
// stored body se hi aata hai.
function localizedNotif(n) {
  const actor = state.users.get(n.actorId);
  const name = actor?.name || actor?.username;
  if (!name) return { title: n.title, body: n.body };
  switch (n.type) {
    case "friend_request":
      return { title: t("{name} ne friend request bheji", { name }),
               body: t("Dost wale page se accept ya reject karo.") };
    case "friend_accept":
      return { title: t("{name} ne request accept kar li", { name }),
               body: t("Ab aap dono dost ho — chat shuru karo!") };
    case "message":
      return { title: t("{name} ka message", { name }),
               body: n.body || t("Naya message aaya hai.") };
    case "group":
      return { title: t("{name} ne aapko group me add kiya", { name }),
               body: n.body || "" };
    case "like":
      return { title: t("{name} ko aapki post pasand aayi", { name }), body: "" };
    case "comment":
      return { title: t("{name} ne aapki post par comment kiya", { name }),
               body: n.body || "" };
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
function visibleNotifications() {
  const prefs = getSettings().notifications || {};
  const blocked = state.profile?.blocked || [];
  return state.notifications.filter((n) => {
    if (blocked.includes(n.actorId)) return false;
    const key = (n.type === "message" || n.type === "group")
      ? "messages" : "social";
    return prefs[key] !== false;
  });
}

export const unreadNotifCount = () =>
  visibleNotifications().filter((n) => !n.read).length;

export async function markAllNotificationsRead() {
  // Sirf dikh rahi (visible) notifications mark karo — band type
  // wali chup-chaap read nahi hongi.
  const unread = visibleNotifications().filter((n) => !n.read);
  if (!unread.length) return;
  const batch = writeBatch(db);
  unread.slice(0, 400).forEach((n) =>
    batch.update(doc(db, "notifications", n.id), { read: true }));
  await batch.commit();
}

export function renderNotifications(el) {
  const list = visibleNotifications();
  const prefs = getSettings().notifications || {};
  const someOff = prefs.messages === false || prefs.social === false;
  el.innerHTML = `
    <div class="greeting">${t("Notifications")}</div>
    <p class="muted" style="margin-bottom:12px">${t("Message, friend request, like, comment — sab yahan.")}</p>
    ${unreadNotifCount() ? `<button class="btn btn-ghost btn-sm" data-mark-all style="margin-bottom:14px">${t("Sab padha hua mark karo")}</button>` : ""}
    ${!state.loaded.notifications && !list.length
      ? `<div class="empty">${t("Load ho raha hai…")}</div>` : ""}
    ${list.length ? `<div class="list">${list.map((n) => {
      const actor = state.users.get(n.actorId);
      const { title, body } = localizedNotif(n);
      return `
      <button class="notif-row ${n.read ? "" : "unread"}" data-notif="${esc(n.id)}">
        ${avatarHTML(actor, "sm")}
        <span class="grow">
          <b>${esc(title)}</b>
          ${body ? `<span style="display:block;font-size:13.5px;line-height:1.45;margin-top:2px">${esc(body)}</span>` : ""}
          <span class="muted small">${esc(fmtAgo(n.createdAt))}</span>
        </span>
        ${n.read ? "" : `<span class="unread-pill">${t("Naya")}</span>`}
      </button>`;
    }).join("")}</div>`
    : state.loaded.notifications ? `<div class="empty"><b>${t("Koi notification nahi hai.")}</b><br>${someOff
        ? t("Kuch notification types Settings me band hain, isliye wo yahan nahi dikhte.")
        : t("Message ya friend request aane par yahan dikhega.")}${someOff
        ? `<br><button class="btn btn-ghost btn-sm" data-notif-settings style="margin-top:12px">${t("Settings kholo")}</button>` : ""}</div>` : ""}
    <p class="muted small" style="margin-top:16px;line-height:1.55">
      ${icon("info")} ${t("Ye in-app notifications hain. Phone par background push notification (app band hone par bhi) is web version me nahi hai — uske liye aage Firebase Cloud Messaging jodna padega.")}
    </p>`;

  const settingsBtn = $("[data-notif-settings]", el);
  if (settingsBtn) settingsBtn.onclick = () => state.navigate("settings");
  const markBtn = $("[data-mark-all]", el);
  if (markBtn) markBtn.onclick = async () => {
    try { await markAllNotificationsRead(); toast(t("Sab notifications padhe hue mark kar diye.")); }
    catch (err) { toast(friendlyError(err), true); }
  };

  $$("[data-notif]", el).forEach((b) => b.onclick = async () => {
    const n = list.find((x) => x.id === b.dataset.notif);
    if (!n) return;
    if (!n.read) updateDoc(doc(db, "notifications", n.id), { read: true }).catch(() => {});
    if (n.type === "message" || n.type === "group") {
      if (n.refId) state.openChat(n.refId);
      else state.navigate("chats");
    } else if (n.type === "friend_request" || n.type === "friend_accept") {
      state.navigate("friends");
    } else if (n.type === "like" || n.type === "comment") {
      if (n.refId) {
        const { openPostFromNotification } = await import("./social.js");
        openPostFromNotification(n.refId, n.type === "comment");
      } else state.navigate("home");
    }
  });
}
