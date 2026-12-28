// YARI — dost search, friend requests, friends list, block/unblock.

import {
  db, doc, setDoc, deleteDoc, updateDoc, writeBatch,
  serverTimestamp, arrayUnion, arrayRemove,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtAgo, pairId, toast, notify,
  openModal, confirmModal, friendlyError, icon,
} from "./core.js";
import { ensureDM } from "./chat.js";

export const isBlocked = (uid) => (state.profile?.blocked || []).includes(uid);

export async function sendFriendRequest(toUid) {
  if (isBlocked(toUid)) throw new Error("Aapne is user ko block kiya hua hai. Pehle unblock karo.");
  // Deterministic id: ek hi jodi ki duplicate request nahi banegi, aur
  // rules friendship banane se pehle is request ka hona check kar sakte hain.
  await setDoc(doc(db, "friendRequests", `${state.user.uid}_${toUid}`), {
    from: state.user.uid, to: toUid, status: "pending", createdAt: serverTimestamp(),
  });
  await notify(toUid, "friend_request", "Nayi friend request",
    `${state.profile.name} (@${state.profile.username}) ne aapko friend request bheji hai.`);
}

export async function acceptRequest(req) {
  const batch = writeBatch(db);
  batch.set(doc(db, "friendships", pairId(state.user.uid, req.from)), {
    users: [state.user.uid, req.from].sort(), createdAt: serverTimestamp(),
  });
  batch.delete(doc(db, "friendRequests", req.id));
  await batch.commit();
  await notify(req.from, "friend_accept", "Request accept ho gayi",
    `${state.profile.name} ne aapki friend request accept kar li. Ab chat kar sakte ho!`);
  toast("Dost ban gaya! Ab chat kar sakte ho.");
}

export async function rejectRequest(req) {
  await deleteDoc(doc(db, "friendRequests", req.id));
  toast("Request hata di.");
}

export async function cancelRequest(req) {
  await deleteDoc(doc(db, "friendRequests", req.id));
  toast("Request wapas le li.");
}

export async function removeFriend(uid) {
  await deleteDoc(doc(db, "friendships", pairId(state.user.uid, uid)));
  toast("Friend list se hata diya.");
}

export async function blockUser(uid) {
  await updateDoc(doc(db, "users", state.user.uid), { blocked: arrayUnion(uid) });
  if (state.friends.has(uid)) {
    try { await deleteDoc(doc(db, "friendships", pairId(state.user.uid, uid))); } catch (_) {}
  }
  toast("Block kar diya. Ab ye aapko message nahi bhej payega.");
}

export async function unblockUser(uid) {
  await updateDoc(doc(db, "users", state.user.uid), { blocked: arrayRemove(uid) });
  toast("Unblock kar diya.");
}

function userRow(profile, actionsHTML) {
  const online = isOnline(profile);
  return `
  <div class="list-row" data-user-row="${esc(profile.uid)}">
    <div class="avatar-wrap">${avatarHTML(profile)}${online ? '<span class="online-dot"></span>' : ""}</div>
    <div class="grow">
      <div class="list-name ellipsis">${esc(profile.name)}</div>
      <div class="list-sub ellipsis">@${esc(profile.username)}${online ? " · online" : profile.privacy?.showLastSeen === false ? "" : profile.lastSeen ? ` · ${esc(fmtAgo(profile.lastSeen))}` : ""}</div>
    </div>
    ${actionsHTML}
  </div>`;
}

export function openUserProfile(uid) {
  const p = state.users.get(uid);
  if (!p) { toast("User nahi mila.", true); return; }
  const isFriend = state.friends.has(uid);
  const blocked = isBlocked(uid);
  const sent = state.requestsOut.find((r) => r.to === uid);
  const received = state.requestsIn.find((r) => r.from === uid);
  const online = isOnline(p);

  let actions = "";
  if (uid === state.user.uid) {
    actions = `<button class="btn btn-ghost btn-block" data-act="my-profile">Meri profile dekho</button>`;
  } else if (blocked) {
    actions = `<button class="btn btn-ghost btn-block" data-act="unblock">Unblock karo</button>`;
  } else if (isFriend) {
    actions = `
      <button class="btn btn-primary btn-block" data-act="message">Message bhejo</button>
      <div class="row" style="gap:10px;margin-top:10px">
        <button class="btn btn-ghost grow" data-act="remove">Friend hatao</button>
        <button class="btn btn-danger grow" data-act="block">Block karo</button>
      </div>`;
  } else if (received) {
    actions = `
      <div class="row" style="gap:10px">
        <button class="btn btn-primary grow" data-act="accept">Request accept karo</button>
        <button class="btn btn-ghost grow" data-act="reject">Reject</button>
      </div>`;
  } else if (sent) {
    actions = `<button class="btn btn-ghost btn-block" data-act="cancel">Request bheji hui hai — wapas lo</button>`;
  } else {
    actions = `
      <button class="btn btn-primary btn-block" data-act="add">Friend request bhejo</button>
      <button class="btn btn-danger btn-block" data-act="block" style="margin-top:10px">Block karo</button>`;
  }

  const { root, close } = openModal(`
    <div style="text-align:center">
      <div style="display:flex;justify-content:center">${avatarHTML(p, "lg")}</div>
      <div class="profile-name">${esc(p.name)}</div>
      <div class="muted">@${esc(p.username)}${online ? " · online" : ""}</div>
      ${p.bio ? `<p style="margin:12px 0;line-height:1.55">${esc(p.bio)}</p>` : ""}
      <div class="muted small" style="margin:10px 0 18px">YARI par ${p.createdAt ? esc(fmtAgo(p.createdAt)) : ""} se hai</div>
      ${actions}
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Band karo</button>
    </div>`);

  const run = async (fn) => {
    try { await fn(); close(); state.refresh(); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const on = (act, fn) => { const b = root.querySelector(`[data-act="${act}"]`); if (b) b.onclick = () => run(fn); };
  on("add", async () => { await sendFriendRequest(uid); toast("Friend request bhej di."); });
  on("accept", () => acceptRequest(received));
  on("reject", () => rejectRequest(received));
  on("cancel", () => cancelRequest(sent));
  on("remove", async () => {
    if (await confirmModal("Friend hatao?", `${p.name} aapki friend list se hat jayega. Chat history rahegi.`, "Hatao")) {
      await removeFriend(uid);
    }
  });
  on("block", async () => {
    if (await confirmModal("Block karo?", `${p.name} aapko message ya friend request nahi bhej payega.`, "Block karo")) {
      await blockUser(uid);
    }
  });
  on("unblock", () => unblockUser(uid));
  on("message", async () => {
    const convId = await ensureDM(uid);
    state.openChat(convId);
  });
  const myBtn = root.querySelector('[data-act="my-profile"]');
  if (myBtn) myBtn.onclick = () => { close(); state.navigate("profile"); };
}

let searchText = "";

export function renderFriends(el) {
  const me = state.user.uid;
  const q = searchText.trim().toLowerCase();
  const all = [...state.users.values()].filter((p) => p.uid !== me);
  const matches = (p) =>
    !q || p.name.toLowerCase().includes(q) || p.usernameLowerCase.includes(q);
  const discoverable = (p) =>
    p.privacy?.discoverable !== false || p.usernameLowerCase === q;

  const incoming = state.requestsIn;
  const outgoing = state.requestsOut;
  const friends = all.filter((p) => state.friends.has(p.uid) && matches(p));
  const requestedIds = new Set([...incoming.map((r) => r.from), ...outgoing.map((r) => r.to)]);
  const suggestions = all.filter((p) =>
    !state.friends.has(p.uid) && !requestedIds.has(p.uid) && !isBlocked(p.uid) &&
    discoverable(p) && matches(p));

  const section = (title, rows, emptyText) => `
    <div class="section-title">${title}</div>
    ${rows.length ? `<div class="list">${rows.join("")}</div>` : `<div class="empty">${emptyText}</div>`}`;

  el.innerHTML = `
    <div class="greeting">Dost</div>
    <p class="muted" style="margin-bottom:14px">Username ya naam se dost dhundho, request bhejo, chat shuru karo.</p>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-search placeholder="Naam ya username search karo…" value="${esc(searchText)}" autocapitalize="none" />
    </div>
    ${incoming.length ? section(`Aayi hui requests (${incoming.length})`,
      incoming.map((r) => {
        const p = state.users.get(r.from);
        return p ? userRow(p, `
          <button class="btn btn-primary btn-sm" data-accept="${esc(r.id)}">Accept</button>
          <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">Reject</button>`) : "";
      }), "") : ""}
    ${section(`Mere dost (${state.friends.size})`,
      friends.map((p) => userRow(p, `<button class="btn btn-primary btn-sm" data-message="${esc(p.uid)}">Chat</button>`)),
      q ? "Is search me koi dost nahi mila." : "<b>Abhi koi dost nahi hai.</b><br>Neeche se doston ko search karke friend request bhejo. Doston ko YARI ka link bhejo taaki wo bhi account banayein.")}
    ${outgoing.length ? section("Bheji hui requests",
      outgoing.map((r) => {
        const p = state.users.get(r.to);
        return p ? userRow(p, `<button class="btn btn-ghost btn-sm" data-cancel="${esc(r.id)}">Wapas lo</button>`) : "";
      }), "") : ""}
    ${section("Dost dhundho",
      suggestions.slice(0, 50).map((p) => userRow(p, `<button class="btn btn-ghost btn-sm" data-add="${esc(p.uid)}">+ Request</button>`)),
      q ? "Is naam/username ka koi user nahi mila. Username sahi likha hai, check karo." : "YARI par abhi aur koi registered user nahi hai. Doston ko link bhejo!")}
  `;

  const search = $("[data-search]", el);
  search.oninput = () => {
    searchText = search.value;
    const pos = search.selectionStart;
    renderFriends(el);
    const again = $("[data-search]", el);
    again.focus();
    again.setSelectionRange(pos, pos);
  };

  $$("[data-user-row]", el).forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      openUserProfile(row.dataset.userRow);
    });
  });
  const bind = (attr, fn) => $$(`[data-${attr}]`, el).forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { await fn(b.dataset[attr]); }
      catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    };
  });
  bind("add", async (uid) => { await sendFriendRequest(uid); toast("Friend request bhej di."); });
  bind("accept", (id) => acceptRequest(incoming.find((r) => r.id === id)));
  bind("reject", (id) => rejectRequest(incoming.find((r) => r.id === id)));
  bind("cancel", (id) => cancelRequest(outgoing.find((r) => r.id === id)));
  bind("message", async (uid) => state.openChat(await ensureDM(uid)));
}
