// YARI — in-app notification center.
// Note: background push (FCM) is web version me nahi hai; notifications
// app khulne par / app ke andar turant dikhte hain.

import {
  db, doc, updateDoc, writeBatch,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, fmtAgo, toast, friendlyError, icon,
} from "./core.js";

export const unreadNotifCount = () =>
  state.notifications.filter((n) => !n.read).length;

export async function markAllNotificationsRead() {
  const unread = state.notifications.filter((n) => !n.read);
  if (!unread.length) return;
  const batch = writeBatch(db);
  unread.slice(0, 400).forEach((n) =>
    batch.update(doc(db, "notifications", n.id), { read: true }));
  await batch.commit();
}

export function renderNotifications(el) {
  const list = state.notifications;
  el.innerHTML = `
    <div class="row">
      <div class="grow">
        <div class="greeting">Notifications</div>
        <p class="muted">Message, friend request, like, comment — sab yahan.</p>
      </div>
      ${unreadNotifCount() ? `<button class="btn btn-ghost btn-sm" data-mark-all>Sab padha hua mark karo</button>` : ""}
    </div>
    <div style="height:14px"></div>
    ${list.length ? `<div class="list">${list.map((n) => {
      const actor = state.users.get(n.actorId);
      return `
      <button class="notif-row ${n.read ? "" : "unread"}" data-notif="${esc(n.id)}">
        ${avatarHTML(actor, "sm")}
        <span class="grow">
          <b>${esc(n.title)}</b>
          <span style="display:block;font-size:13.5px;line-height:1.45;margin-top:2px">${esc(n.body)}</span>
          <span class="muted small">${esc(fmtAgo(n.createdAt))}</span>
        </span>
        ${n.read ? "" : `<span class="unread-pill">Naya</span>`}
      </button>`;
    }).join("")}</div>`
    : `<div class="empty"><b>Koi notification nahi hai.</b><br>Message ya friend request aane par yahan dikhega.</div>`}
    <p class="muted small" style="margin-top:16px;line-height:1.55">
      ${icon("info")} Ye in-app notifications hain. Phone par background push notification
      (app band hone par bhi) is web version me nahi hai — uske liye aage Firebase Cloud
      Messaging jodna padega.
    </p>`;

  const markBtn = $("[data-mark-all]", el);
  if (markBtn) markBtn.onclick = async () => {
    try { await markAllNotificationsRead(); toast("Sab notifications padhe hue mark kar diye."); }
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
      state.navigate("home");
    }
  });
}
