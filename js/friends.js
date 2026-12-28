// YARI — dost search, friend requests, friends list, block/unblock.

import {
  db, doc, setDoc, deleteDoc, writeBatch,
  serverTimestamp, arrayUnion, arrayRemove,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtAgo, pairId, toast, notify,
  openModal, confirmModal, friendlyError, icon, canViewFullProfile,
  isPublicProfile, isPublicPost, openMediaViewer, canDownloadMedia,
} from "./core.js";
import { previewUrl, videoPosterUrl, videoPreviewUrl } from "./media.js";
import { ensureDM } from "./chat.js";
import { saveRoute, getCurrentRoute } from "./history.js";
import { savePrivateState } from "./private-state.js";
import { t } from "./i18n.js";
import { socialLinksHTML } from "./social-links.js";

export const isBlocked = (uid) => (state.profile?.blocked || []).includes(uid);

export async function sendFriendRequest(toUid) {
  if (isBlocked(toUid)) throw new Error(t("Aapne is user ko block kiya hua hai. Pehle unblock karo."));
  // Pehle se dost / request bheji hui / uski request aayi hui ho to
  // dobara setDoc mat karo — maujooda doc par setDoc "update" ban jata
  // hai aur rules use rok kar permission-denied de dete hain.
  if (state.friends.has(toUid)) return;
  if (state.requestsOut.some((r) => r.to === toUid)) return;
  const incoming = state.requestsIn.find((r) => r.from === toUid);
  if (incoming) { await acceptRequest(incoming); return; }
  // Deterministic id: ek hi jodi ki duplicate request nahi banegi, aur
  // rules friendship banane se pehle is request ka hona check kar sakte hain.
  await setDoc(doc(db, "friendRequests", `${state.user.uid}_${toUid}`), {
    from: state.user.uid, to: toUid, status: "pending", createdAt: serverTimestamp(),
  });
  await notify(toUid, "friend_request", "Nayi friend request",
    `${state.profile.name} (@${state.profile.username}) ne aapko friend request bheji hai.`);
}

export async function acceptRequest(req) {
  if (!req) return;
  if (!state.friends.has(req.from)) {
    const batch = writeBatch(db);
    batch.set(doc(db, "friendships", pairId(state.user.uid, req.from)), {
      users: [state.user.uid, req.from].sort(), createdAt: serverTimestamp(),
    });
    batch.delete(doc(db, "friendRequests", req.id));
    await batch.commit();
  }
  // Accept hote hi DM conversation bana do taaki dono taraf chat list
  // me chat turant dikhe aur khulne par koi permission error na aaye.
  // Ye fail ho jaye to bhi dosti ban chuki hai — chat kholne par
  // ensureDM dobara koshish karega.
  try { await ensureDM(req.from); } catch (e) { console.warn("DM create fail", e); }
  await notify(req.from, "friend_accept", "Request accept ho gayi",
    `${state.profile.name} ne aapki friend request accept kar li. Ab chat kar sakte ho!`);
  toast(t("Dost ban gaya! Ab chat kar sakte ho."));
}

export async function rejectRequest(req) {
  await deleteDoc(doc(db, "friendRequests", req.id));
  toast(t("Request hata di."));
}

export async function cancelRequest(req) {
  await deleteDoc(doc(db, "friendRequests", req.id));
  toast(t("Request wapas le li."));
}

export async function removeFriend(uid) {
  await deleteDoc(doc(db, "friendships", pairId(state.user.uid, uid)));
  toast(t("Friend list se hata diya."));
}

export async function blockUser(uid) {
  // Blocked list private state me — dusre users use padh nahi sakte.
  if (state.profile) {
    state.profile.blocked = [...new Set([...(state.profile.blocked || []), uid])];
  }
  await savePrivateState(state.user.uid,
    { blocked: arrayUnion(uid) }, { blocked: arrayUnion(uid) });
  if (state.friends.has(uid)) {
    try { await deleteDoc(doc(db, "friendships", pairId(state.user.uid, uid))); } catch (_) {}
  }
  toast(t("Block kar diya. Ab ye aapko message nahi bhej payega."));
}

export async function unblockUser(uid) {
  if (state.profile) {
    state.profile.blocked = (state.profile.blocked || []).filter((u) => u !== uid);
  }
  await savePrivateState(state.user.uid,
    { blocked: arrayRemove(uid) }, { blocked: arrayRemove(uid) });
  toast(t("Unblock kar diya."));
}

function userRow(profile, actionsHTML) {
  const online = isOnline(profile);
  return `
  <div class="list-row" data-user-row="${esc(profile.uid)}">
    <div class="avatar-wrap">${avatarHTML(profile)}${online ? '<span class="online-dot"></span>' : ""}</div>
    <div class="grow">
      <div class="list-name ellipsis">${esc(profile.name)}</div>
      <div class="list-sub ellipsis">@${esc(profile.username)} · ${isPublicProfile(profile) ? t("Public profile") : t("Private profile")}${online ? ` · ${t("online")}` : profile.privacy?.showLastSeen === false ? "" : profile.lastSeen ? ` · ${esc(fmtAgo(profile.lastSeen))}` : ""}</div>
    </div>
    ${actionsHTML}
  </div>`;
}

export function openUserProfile(uid) {
  const p = state.users.get(uid);
  if (!p) { toast(t("User nahi mila."), true); return; }
  const isFriend = state.friends.has(uid);
  const blocked = isBlocked(uid);
  const sent = state.requestsOut.find((r) => r.to === uid);
  const received = state.requestsIn.find((r) => r.from === uid);
  const online = isOnline(p);

  let actions = "";
  if (uid === state.user.uid) {
    actions = `<button class="btn btn-ghost btn-block" data-act="my-profile">${t("Meri profile dekho")}</button>`;
  } else if (blocked) {
    actions = `<button class="btn btn-ghost btn-block" data-act="unblock">${t("Unblock karo")}</button>`;
  } else if (isFriend) {
    actions = `
      <button class="btn btn-primary btn-block" data-act="message">${t("Message bhejo")}</button>
      <div class="row" style="gap:10px;margin-top:10px">
        <button class="btn btn-ghost grow" data-act="remove">${t("Friend hatao")}</button>
        <button class="btn btn-danger grow" data-act="block">${t("Block karo")}</button>
      </div>`;
  } else if (received) {
    actions = `
      <div class="row" style="gap:10px">
        <button class="btn btn-primary grow" data-act="accept">${t("Request accept karo")}</button>
        <button class="btn btn-ghost grow" data-act="reject">${t("Reject")}</button>
      </div>`;
  } else if (sent) {
    actions = `<button class="btn btn-ghost btn-block" data-act="cancel">${t("Request bheji hui hai — wapas lo")}</button>`;
  } else {
    actions = `
      <button class="btn btn-primary btn-block" data-act="add">${t("Friend request bhejo")}</button>
      <button class="btn btn-danger btn-block" data-act="block" style="margin-top:10px">${t("Block karo")}</button>`;
  }

  // Profile photo SABKO dikhti hai (dost ho ya na ho, profile
  // private ho ya public). Cover/about/posts sirf tab, jab profile
  // public ho ya dekhne wala dost/khud ho. Admin ko bhi yahan koi
  // khaas chhoot nahi — uski power sirf Admin Panel me hai.
  const full = canViewFullProfile(p);
  const theirPosts = full
    ? state.posts.filter((post) => post.authorId === uid
        && (isFriend || uid === state.user.uid || isPublicPost(post)))
    : [];
  const postRows = theirPosts.map((post) => `
      <div class="profile-post">
        <div class="muted small">${esc(fmtAgo(post.createdAt))} · ${isPublicPost(post) ? t("Public") : t("Sirf dost")}</div>
        ${post.text ? `<div style="line-height:1.55;margin-top:4px">${esc(post.text)}</div>` : ""}
        ${post.mediaType === "photo" && post.mediaUrl
          ? `<img class="post-media" src="${esc(previewUrl(post.mediaUrl, 800))}" alt="${esc(t("Post photo"))}" loading="lazy" data-profile-post-media="${esc(post.id)}" style="cursor:pointer" />`
          : post.mediaType === "video" && post.mediaUrl
            ? `<video class="post-media" src="${esc(videoPreviewUrl(post.mediaUrl, 720))}" poster="${esc(videoPosterUrl(post.mediaUrl))}" controls playsinline preload="none"></video>`
            : ""}
      </div>`).join("");
  const { root, close } = openModal(`
    <div class="user-profile">
      ${full ? `<div class="cover profile-cover"${p.coverURL ? ` style="background-image:url('${esc(previewUrl(p.coverURL, 1080))}')"` : ""}></div>` : ""}
      <div class="user-profile-body${full ? " has-cover" : ""}">
      <div class="profile-top">
        ${avatarHTML(p, "lg")}
        ${full && uid !== state.user.uid ? `
        <div class="profile-stats">
          <button type="button" class="profile-stat" data-stat-posts
            aria-label="${esc(t("Posts"))}">
            <b>${theirPosts.length}</b><span>${t("Posts")}</span>
          </button>
        </div>` : ""}
      </div>
      <div class="profile-name">${esc(p.name)}</div>
      <div class="profile-username">@${esc(p.username)}${full && p.pronouns ? `<span class="profile-pronouns">${esc(p.pronouns)}</span>` : ""}</div>
      <div class="profile-chips">
        <span class="profile-chip">${isPublicProfile(p)
          ? `${icon("globe")} ${t("Public profile")}` : `${icon("lock")} ${t("Private profile")}`}</span>
        ${online ? `<span class="profile-chip online-chip"><i></i>${t("online")}</span>` : ""}
        ${full && p.createdAt ? `<span class="profile-chip">${esc(t("YARI par {time} se hai", { time: fmtAgo(p.createdAt) }))}</span>` : ""}
      </div>
      ${full ? `
      ${p.about ? `<div class="profile-about">${esc(p.about)}</div>` : ""}
      ${p.bio ? `<p class="profile-bio">${esc(p.bio)}</p>` : ""}
      ${socialLinksHTML(p)}
      <div style="margin-bottom:16px"></div>
      ` : `
      <div class="locked-profile">${icon("lock")}
        <b>${t("Ye profile private hai.")}</b>
        <span class="muted small">${t("Cover, about aur posts sirf doston ko dikhte hain. Friend request bhejo — accept hote hi sab dikhega.")}</span>
      </div>`}
      ${actions}
      ${full && uid !== state.user.uid ? `
      <div class="section-title" data-user-posts-title>${t("Posts ({count})", { count: theirPosts.length })}</div>
      ${theirPosts.length ? `<div>${postRows}</div>`
        : `<div class="empty">${t("Abhi koi post nahi hai.")}</div>`}` : ""}
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Band karo")}</button>
      </div>
    </div>`, {
    hash: `#/user/${uid}`,
    // Band hone par route se profile hatao — lekin Message dabakar
    // chat khul gayi ho to chat wala route mat chhedo.
    onClose: () => {
      // chatId route me rehta hai, sirf profile hat ti hai.
      if (getCurrentRoute().profileUid === uid) {
        saveRoute({ profileUid: null });
      }
    },
  });
  // Refresh restore: khuli hui profile route me yaad rakho.
  saveRoute({ profileUid: uid });
  const statPosts = root.querySelector("[data-stat-posts]");
  if (statPosts) statPosts.onclick = () => {
    root.querySelector("[data-user-posts-title]")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $$("[data-profile-post-media]", root).forEach((img) => {
    img.onclick = () => {
      const post = theirPosts.find((x) => x.id === img.dataset.profilePostMedia);
      if (post) openMediaViewer(post.mediaUrl, "photo", t("{name} ki post", { name: p.name }), post.fileName, { allowDownload: canDownloadMedia(post) });
    };
  });

  const run = async (fn) => {
    try { await fn(); close(); state.refresh(); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const on = (act, fn) => { const b = root.querySelector(`[data-act="${act}"]`); if (b) b.onclick = () => run(fn); };
  on("add", async () => { await sendFriendRequest(uid); toast(t("Friend request bhej di.")); });
  on("accept", () => acceptRequest(received));
  on("reject", () => rejectRequest(received));
  on("cancel", () => cancelRequest(sent));
  on("remove", async () => {
    if (await confirmModal(t("Friend hatao?"), t("{name} aapki friend list se hat jayega. Chat history rahegi.", { name: p.name }), t("Hatao"))) {
      await removeFriend(uid);
    }
  });
  on("block", async () => {
    if (await confirmModal(t("Block karo?"), t("{name} aapko message ya friend request nahi bhej payega.", { name: p.name }), t("Block karo"))) {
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
    <div class="greeting">${t("Dost")}</div>
    <p class="muted" style="margin-bottom:14px">${t("Username ya naam se dost dhundho, request bhejo, chat shuru karo.")}</p>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-search type="search" inputmode="search" aria-label="${esc(t("Dost search karo"))}" placeholder="${esc(t("Naam ya username search karo…"))}" value="${esc(searchText)}" autocapitalize="none" autocomplete="off" />
    </div>
    ${incoming.length ? section(t("Aayi hui requests ({count})", { count: incoming.length }),
      incoming.map((r) => {
        const p = state.users.get(r.from);
        return p ? userRow(p, `
          <button class="btn btn-primary btn-sm" data-accept="${esc(r.id)}">${t("Accept")}</button>
          <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">${t("Reject")}</button>`) : "";
      }), "") : ""}
    ${section(t("Mere dost ({count})", { count: state.friends.size }),
      friends.map((p) => userRow(p, `<button class="btn btn-primary btn-sm" data-message="${esc(p.uid)}">${t("Chat")}</button>`)),
      q ? esc(t("Is search me koi dost nahi mila.")) : `<b>${t("Abhi koi dost nahi hai.")}</b><br>${t("Neeche se doston ko search karke friend request bhejo. Doston ko YARI ka link bhejo taaki wo bhi account banayein.")}`)}
    ${outgoing.length ? section(t("Bheji hui requests"),
      outgoing.map((r) => {
        const p = state.users.get(r.to);
        return p ? userRow(p, `<button class="btn btn-ghost btn-sm" data-cancel="${esc(r.id)}">${t("Wapas lo")}</button>`) : "";
      }), "") : ""}
    ${section(t("Dost dhundho"),
      suggestions.slice(0, 50).map((p) => userRow(p, `<button class="btn btn-ghost btn-sm" data-add="${esc(p.uid)}">+ ${t("Request")}</button>`)),
      esc(q ? t("Is naam/username ka koi user nahi mila. Username sahi likha hai, check karo.") : t("YARI par abhi aur koi registered user nahi hai. Doston ko link bhejo!")))}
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
  bind("add", async (uid) => { await sendFriendRequest(uid); toast(t("Friend request bhej di.")); });
  bind("accept", (id) => acceptRequest(incoming.find((r) => r.id === id)));
  bind("reject", (id) => rejectRequest(incoming.find((r) => r.id === id)));
  bind("cancel", (id) => cancelRequest(outgoing.find((r) => r.id === id)));
  bind("message", async (uid) => state.openChat(await ensureDM(uid)));
}
