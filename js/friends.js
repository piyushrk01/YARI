// YARI — dost search, friend requests, friends list, block/unblock.

import {
  db, doc, getDoc, deleteDoc, writeBatch,
  serverTimestamp, arrayUnion, arrayRemove,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtAgo, pairId, toast, notify,
  confirmModal, friendlyError, icon, canViewFullProfile,
  isPublicProfile, isPublicPost, openMediaViewer, canDownloadMedia,
  openReportModal, shareYari, nameHTML, toMillis, postPhotos,
} from "./core.js";
import { previewUrl, originalDownloadUrl } from "./media.js";
import { ensureDM } from "./chat.js";
import { goBack } from "./history.js";
import { savePrivateState, privateStateRef } from "./private-state.js";
import { t } from "./i18n.js";
import { socialLinksHTML } from "./social-links.js";

export const isBlocked = (uid) => (state.profile?.blocked || []).includes(uid);

export async function sendFriendRequest(toUid) {
  if (isBlocked(toUid)) throw new Error(t("Aapne is user ko block kiya hua hai. Pehle unblock karo."));
  // Pehle se dost / request bheji hui / uski request aayi hui ho to
  // dobara setDoc mat karo — maujooda doc par setDoc "update" ban jata
  // hai aur rules use rok kar permission-denied de dete hain.
  // Return value sach batati hai taaki caller "bhej di" ka jhooth
  // na bole jab request pehle se thi / dosti pehle se thi.
  if (state.friends.has(toUid)) return "already-friends";
  if (state.requestsOut.some((r) => r.to === toUid)) return "already-sent";
  const incoming = state.requestsIn.find((r) => r.from === toUid);
  if (incoming) { await acceptRequest(incoming); return "accepted"; }
  // Deterministic id: ek hi jodi ki duplicate request nahi banegi, aur
  // rules friendship banane se pehle is request ka hona check kar sakte hain.
  // Rate-limit (audit #4): usi batch me private state ka
  // rlFriendRequestAt server time par set hota hai — rules 10
  // second se jaldi dusri request rok dete hain. Block bhi rules
  // server-side check karte hain (dusre ki blocked list se).
  const batch = writeBatch(db);
  batch.set(doc(db, "friendRequests", `${state.user.uid}_${toUid}`), {
    from: state.user.uid, to: toUid, status: "pending", createdAt: serverTimestamp(),
  });
  batch.set(privateStateRef(state.user.uid),
    { rlFriendRequestAt: serverTimestamp() }, { merge: true });
  try {
    await batch.commit();
  } catch (err) {
    if (err?.code === "permission-denied") {
      throw new Error(t("Request abhi nahi ja payi. Thodi der ruk kar phir try karo — ho sakta hai is user ne aapko block kiya ho."));
    }
    throw err;
  }
  try {
    await notify(toUid, "friend_request", "Nayi friend request",
      `${state.profile.name} (@${state.profile.username}) ne aapko friend request bheji hai.`);
  } catch (_) {}
  return "sent";
}

// sendFriendRequest ke asal result par sahi toast.
export function toastFriendRequestResult(result) {
  if (result === "already-friends") toast(t("Aap pehle se dost ho."));
  else if (result === "already-sent") toast(t("Friend request pehle se bheji hui hai."));
  else if (result === "accepted") { /* acceptRequest khud toast karta hai */ }
  else toast(t("Friend request bhej di."));
}

export async function acceptRequest(req) {
  if (!req) return;
  if (isBlocked(req.from)) {
    // Block kiye user ki purani request accept nahi hogi —
    // request saaf karke ruk jao.
    await deleteDoc(doc(db, "friendRequests", req.id)).catch(() => {});
    toast(t("Aapne is user ko block kiya hua hai. Pehle unblock karo."), true);
    return;
  }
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
  try {
    await notify(req.from, "friend_accept", "Request accept ho gayi",
      `${state.profile.name} ne aapki friend request accept kar li. Ab chat kar sakte ho!`);
  } catch (_) {}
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
  // Blocked list SIRF private state me — public profile doc me
  // legacy fallback se leak nahi hogi. Save fail ho to local
  // haalat wapas (rollback) aur error upar, jhootha success nahi.
  const before = [...(state.profile?.blocked || [])];
  if (state.profile) {
    state.profile.blocked = [...new Set([...before, uid])];
  }
  let saved = false;
  try {
    saved = await savePrivateState(state.user.uid,
      { blocked: arrayUnion(uid) });
  } catch (_) { saved = false; }
  if (!saved) {
    if (state.profile) state.profile.blocked = before;
    throw new Error(t("Block save nahi ho paya. Internet check karke dobara try karo."));
  }
  if (state.friends.has(uid)) {
    try { await deleteDoc(doc(db, "friendships", pairId(state.user.uid, uid))); } catch (_) {}
  }
  // Pending requests bhi saaf — warna block ke baad bhi Accept
  // dabakar dosti ban sakti thi.
  await Promise.all([
    deleteDoc(doc(db, "friendRequests", `${state.user.uid}_${uid}`)).catch(() => {}),
    deleteDoc(doc(db, "friendRequests", `${uid}_${state.user.uid}`)).catch(() => {}),
  ]);
  toast(t("Block kar diya. Ab ye aapko message nahi bhej payega."));
}

export async function unblockUser(uid) {
  const before = [...(state.profile?.blocked || [])];
  if (state.profile) {
    state.profile.blocked = before.filter((u) => u !== uid);
  }
  let saved = false;
  try {
    saved = await savePrivateState(state.user.uid,
      { blocked: arrayRemove(uid) });
  } catch (_) { saved = false; }
  if (!saved) {
    if (state.profile) state.profile.blocked = before;
    throw new Error(t("Unblock save nahi ho paya. Internet check karke dobara try karo."));
  }
  toast(t("Unblock kar diya."));
}

function userRow(profile, actionsHTML) {
  const online = isOnline(profile);
  return `
  <div class="list-row user-row" data-user-row="${esc(profile.uid)}" role="button" tabindex="0" aria-label="${esc(t("{name} ki profile kholo", { name: profile.name || profile.username || "" }))}">
    <div class="avatar-wrap" data-presence-uid="${esc(profile.uid || "")}">${avatarHTML(profile)}<span class="online-dot" ${online ? "" : "hidden"}></span></div>
    <div class="grow">
      <div class="list-name ellipsis">${nameHTML(profile)}</div>
      <div class="list-sub ellipsis">@${esc(profile.username)} · ${isPublicProfile(profile) ? t("Public profile") : t("Private profile")}${online ? ` · ${t("online")}` : profile.privacy?.showLastSeen === false ? "" : profile.lastSeen ? ` · ${esc(fmtAgo(profile.lastSeen))}` : ""}</div>
    </div>
    ${actionsHTML}
  </div>`;
}

// Profile kholo: card/modal NAHI, poori screen ka page
// (main.js ka "user" view). Back button pichle page par le jata hai.
export function openUserProfile(uid) {
  if (state.openUserProfile) { state.openUserProfile(uid); return; }
  toast(t("User nahi mila."), true);
}

// Dusre user ke profile details (cover/about/bio/social
// links/pronouns) users/{uid}/details/profile doc me hain —
// public doc me Private profile par ye scrub ho jate hain,
// isliye dost/Public profile par details doc se laakar merge
// karte hain. 5 minute cache; fail par 60 second tak dobara
// koshish nahi (har re-render par read na ho).
const DETAIL_FIELDS = ["coverURL", "coverPublicId", "about", "bio",
  "socialLinks", "pronouns"];
const profileDetailsCache = new Map(); // uid -> { at, data }
const profileDetailsInFlight = new Map(); // uid -> promise
const profileDetailsAttemptAt = new Map(); // uid -> samay
function pickDetails(data) {
  const out = {};
  if (!data || typeof data !== "object") return out;
  for (const field of DETAIL_FIELDS) {
    if (field === "socialLinks") {
      if (Array.isArray(data[field])) out[field] = data[field];
    } else if (typeof data[field] === "string") {
      out[field] = data[field];
    }
  }
  return out;
}
function fetchProfileDetails(uid) {
  if (profileDetailsInFlight.has(uid)) {
    return profileDetailsInFlight.get(uid);
  }
  if (Date.now() - (profileDetailsAttemptAt.get(uid) || 0) < 60 * 1000) {
    return Promise.resolve(null);
  }
  profileDetailsAttemptAt.set(uid, Date.now());
  const promise = getDoc(doc(db, "users", uid, "details", "profile"))
    .then((snap) => {
      const data = snap.exists() ? pickDetails(snap.data()) : {};
      profileDetailsCache.set(uid, { at: Date.now(), data });
      return data;
    })
    .catch(() => null) // purani/rules-na-hon to public doc wala hi dikhega
    .finally(() => profileDetailsInFlight.delete(uid));
  profileDetailsInFlight.set(uid, promise);
  return promise;
}

// Profile posts server se (social.js visiblePostsByAuthor:
// public + audience merge). Yahan cache isliye ki re-render par
// list turant wahi dikhe, feed wali loaded list par wapas na
// gire. 60 second TTL social wale cache jaisa hi.
const profilePostsCache = new Map(); // uid -> { at, posts }
const profilePostsInFlight = new Map(); // uid -> promise
const profilePostsAttemptAt = new Map(); // uid -> samay
function fetchProfilePosts(uid) {
  const hit = profilePostsCache.get(uid);
  if (hit && Date.now() - hit.at < 60 * 1000) {
    return Promise.resolve(hit.posts);
  }
  if (profilePostsInFlight.has(uid)) return profilePostsInFlight.get(uid);
  if (Date.now() - (profilePostsAttemptAt.get(uid) || 0) < 60 * 1000) {
    return Promise.resolve(null);
  }
  profilePostsAttemptAt.set(uid, Date.now());
  const promise = import("./social.js")
    .then((m) => m.visiblePostsByAuthor(uid))
    .then((posts) => {
      if (posts) profilePostsCache.set(uid, { at: Date.now(), posts });
      return posts;
    })
    .catch(() => null)
    .finally(() => profilePostsInFlight.delete(uid));
  profilePostsInFlight.set(uid, promise);
  return promise;
}

export function renderUserProfile(el, uid) {
  el.dataset.profileUid = uid;
  let p = state.users.get(uid);
  if (!p) {
    el.innerHTML = `
      <button class="icon-btn page-back" data-page-back aria-label="${esc(t("Wapas"))}">${icon("back")}</button>
      <div class="empty">${t("Load ho raha hai…")}</div>`;
    el.querySelector("[data-page-back]").onclick = () => goBack();
    return;
  }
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
  if (uid !== state.user.uid) {
    actions += `<button class="btn btn-ghost btn-block" data-act="report" style="margin-top:10px;color:var(--danger)">${icon("flag")} ${t("Is user ki report karo")}</button>`;
  }
  const full = !blocked && canViewFullProfile(p);
  // Async kaam (details/posts/count) poora hone tak page badal
  // gaya ho to purani profile ka data nayi screen par nahi
  // lagega — el wahi hai aur uspar ab bhi yahi uid hai, tabhi.
  // el container har view ke liye wahi rehta hai, isliye sirf
  // isConnected kaafi nahi — view ab bhi yahi profile ho tabhi.
  const stillHere = () => el.isConnected
    && el.dataset.profileUid === uid
    && state.view === "user" && state.profileUid === uid;
  if (full && uid !== state.user.uid) {
    const cached = profileDetailsCache.get(uid);
    if (cached?.data) p = { ...p, ...cached.data };
    if (!cached || Date.now() - cached.at > 5 * 60 * 1000) {
      const before = JSON.stringify(
        DETAIL_FIELDS.map((f) => p[f] ?? null));
      fetchProfileDetails(uid).then((data) => {
        if (!data || !stillHere()) return;
        const after = JSON.stringify(DETAIL_FIELDS.map(
          (f) => (f in data ? data[f] : p[f]) ?? null));
        if (after !== before) renderUserProfile(el, uid);
      });
    }
  }
  // Posts: pehle loaded feed wali, server wali (public +
  // audience merge, social.js) aate hi list taaza. Dikhne ka
  // niyam count wala hi hai — public, ya audience me main.
  const loadedPosts = full
    ? state.posts.filter((post) => post.authorId === uid
        && (uid === state.user.uid || isPublicPost(post)
          || (post.audience || []).includes(state.user.uid)))
    : [];
  let theirPosts = loadedPosts;
  if (full && uid !== state.user.uid) {
    const mergePosts = (serverPosts) => {
      const byId = new Map();
      [...serverPosts, ...loadedPosts].forEach((post) =>
        byId.set(post.id, post));
      return [...byId.values()]
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
        .slice(0, 50);
    };
    theirPosts = mergePosts(profilePostsCache.get(uid)?.posts || []);
    const renderedSig = theirPosts.map((post) => post.id).join(",");
    fetchProfilePosts(uid).then((posts) => {
      if (!posts || !stillHere()) return;
      const sig = mergePosts(posts).map((post) => post.id).join(",");
      if (sig !== renderedSig) renderUserProfile(el, uid);
    });
  }
  // Like/comment yahan bhi asal button hain (pehle sirf icon+count
  // dikhta tha, click nahi hota tha — owner screenshot). Count
  // hide ho to dusro ko ginti nahi dikhti, button phir bhi chalta
  // hai; author ko apni ginti dikhti hai. Handlers social.js ke
  // bindFeed se aate hain (neeche dynamic import — static import
  // se friends<->social cycle ban jata).
  const postRows = theirPosts.map((post) => {
    const mine = post.authorId === state.user.uid;
    const liked = (post.likes || []).includes(state.user.uid);
    const showCounts = !(post.hideCounts && !mine);
    return `
      <div class="profile-post" id="post-${esc(post.id)}" data-post="${esc(post.id)}">
        <div class="muted small">${esc(fmtAgo(post.createdAt))} · ${isPublicPost(post) ? t("Public") : t("Sirf dost")}</div>
        ${post.text ? `<div style="line-height:1.55;margin-top:4px">${esc(post.text)}</div>` : ""}
        ${postPhotos(post).length
          ? `<div class="post-photo-grid count-${postPhotos(post).length}">${postPhotos(post).map((photo, i) =>
              `<img class="post-media" src="${esc(previewUrl(photo.mediaUrl, 800))}" alt="${esc(t("Post photo"))}" loading="lazy" draggable="false" data-profile-post-media="${esc(post.id)}" data-profile-photo-index="${i}" style="cursor:pointer" />`).join("")}</div>`
          : post.mediaType === "video" && post.mediaUrl
            ? `<div class="video-blocked post-video-blocked">${icon("video")}<b>${esc(t("Video band hai"))}</b><span>${esc(t("Video sirf story me chalta hai."))}</span></div>`
            : ""}
        ${post.mediaUrl && canDownloadMedia(post)
          ? `<a class="orig-download" href="${esc(originalDownloadUrl(post.mediaUrl, post.fileName))}" target="_blank" rel="noopener" download>${icon("download")} ${t("Original download karo")}</a>` : ""}
        <div class="profile-post-actions">
          <button type="button" data-post-like="${esc(post.id)}" class="${liked ? "liked" : ""}"
            aria-label="${esc(t("Pasand"))}" aria-pressed="${liked}">
            ${icon("heart")} ${showCounts ? ((post.likes || []).length || "") : ""} ${t("Pasand")}</button>
          <button type="button" data-post-comments="${esc(post.id)}"
            aria-label="${esc(t("Comment"))}">
            ${icon("comment")} ${showCounts ? (post.commentCount || "") : ""} ${t("Comment")}</button>
          <button type="button" data-post-share="${esc(post.id)}"
            aria-label="${esc(t("Share"))}">${icon("share")} ${t("Share")}</button>
        </div>
        <div data-comments-holder="${esc(post.id)}" class="hidden"></div>
      </div>`;
  }).join("");
  const root = el;
  el.innerHTML = `
    <div class="user-profile user-profile-page">
      <button class="icon-btn page-back" data-page-back aria-label="${esc(t("Wapas"))}">${icon("back")}</button>
      ${full ? `<div class="cover profile-cover${p.coverURL ? "" : " cover-placeholder"}"${p.coverURL ? ` style="background-image:url('${esc(previewUrl(p.coverURL, 1080))}')"` : ""}>${p.coverURL ? "" : `<span class="cover-placeholder-initials" aria-hidden="true">${esc((p.name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase())}</span>`}</div>` : ""}
      <div class="user-profile-body${full ? " has-cover" : ""}">
      <div class="profile-top">
        ${p.photoURL
          ? `<button type="button" class="avatar-change" data-avatar-view aria-label="${esc(t("Profile photo badi dekho"))}">${avatarHTML(p, "lg")}</button>`
          : avatarHTML(p, "lg")}
        ${full && uid !== state.user.uid ? `
        <div class="profile-stats">
          <button type="button" class="profile-stat" data-stat-posts
            aria-label="${esc(t("Posts"))}">
            <b>${theirPosts.length}</b><span>${t("Posts")}</span>
          </button>
        </div>` : ""}
      </div>
      <div class="profile-name">${nameHTML(p)}</div>
      <div class="profile-username">@${esc(p.username)}${full && p.pronouns ? `<span class="profile-pronouns">${esc(p.pronouns)}</span>` : ""}</div>
      <div class="profile-chips">
        <span class="profile-chip">${isPublicProfile(p)
          ? `${icon("globe")} ${t("Public profile")}` : `${icon("lock")} ${t("Private profile")}`}</span>
        <span class="profile-chip online-chip" data-presence-chip="${esc(p.uid || "")}" ${online ? "" : "hidden"}><i></i>${t("online")}</span>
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
      </div>
    </div>`;
  root.querySelector("[data-page-back]").onclick = () => goBack();
  const avatarView = root.querySelector("[data-avatar-view]");
  if (avatarView) avatarView.onclick = () =>
    openMediaViewer(p.photoURL, "photo", p.name, "", { allowDownload: false });
  const statPosts = root.querySelector("[data-stat-posts]");
  if (statPosts) statPosts.onclick = () => {
    root.querySelector("[data-user-posts-title]")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $$("[data-profile-post-media]", root).forEach((img) => {
    img.onclick = () => {
      const post = theirPosts.find((x) => x.id === img.dataset.profilePostMedia);
      const photo = post ? postPhotos(post)[Number(img.dataset.profilePhotoIndex || 0)] : null;
      if (post && photo) openMediaViewer(photo.mediaUrl, "photo", t("{name} ki post", { name: p.name }), photo.fileName, { allowDownload: canDownloadMedia(post) });
    };
  });
  // Like/comment/share handlers feed wale hi hain. Loaded post
  // state.posts me hai, server se aayi profile post social.js ke
  // extraPostsById me — bindFeed dono jagah dhundhta hai.
  // Dynamic import cycle se bachata hai.
  if (theirPosts.length) {
    import("./social.js")
      .then((m) => { if (root.isConnected) m.bindFeed(root); })
      .catch(() => {});
  }

  // Asal post ginti server count se (public + audience - dono,
  // social.js visiblePostCount). Tab tak loaded list wali ginti
  // dikhti hai; count fail ho to wahi rehti hai, jhoothi ginti
  // nahi. Stat aur title dono patch hote hain.
  if (full && uid !== state.user.uid) {
    import("./social.js")
      .then((m) => m.visiblePostCount(uid))
      .then((count) => {
        if (count === null || count === undefined || !stillHere()) return;
        const stat = root.querySelector("[data-stat-posts] b");
        if (stat) stat.textContent = String(count);
        const title = root.querySelector("[data-user-posts-title]");
        if (title) title.textContent = t("Posts ({count})", { count });
      })
      .catch(() => {});
  }

  const run = async (fn) => {
    const btns = $$("[data-act]", root);
    btns.forEach((b) => { b.disabled = true; });
    try {
      const result = await fn();
      if (result === false) { // confirm cancel — profile khuli rahe
        btns.forEach((b) => { b.disabled = false; });
        return;
      }
      state.refresh(); // page wahi rahe, nayi haalat dikhe
    } catch (err) {
      toast(friendlyError(err), true);
      btns.forEach((b) => { b.disabled = false; });
    }
  };
  const on = (act, fn) => { const b = root.querySelector(`[data-act="${act}"]`); if (b) b.onclick = () => run(fn); };
  on("add", async () => { toastFriendRequestResult(await sendFriendRequest(uid)); });
  on("accept", () => acceptRequest(received));
  on("reject", () => rejectRequest(received));
  on("cancel", () => cancelRequest(sent));
  on("remove", async () => {
    if (!(await confirmModal(t("Friend hatao?"), t("{name} aapki friend list se hat jayega. Chat history rahegi.", { name: p.name }), t("Hatao")))) return false;
    await removeFriend(uid);
  });
  on("block", async () => {
    if (!(await confirmModal(t("Block karo?"), t("{name} aapko message ya friend request nahi bhej payega.", { name: p.name }), t("Block karo")))) return false;
    await blockUser(uid);
  });
  on("unblock", () => unblockUser(uid));
  const reportBtn = root.querySelector('[data-act="report"]');
  if (reportBtn) reportBtn.onclick = () => openReportModal({
    targetType: "user", targetId: uid, targetAuthorId: uid,
    preview: `@${p.username}`,
  });
  on("message", async () => {
    const convId = await ensureDM(uid);
    state.openChat(convId);
  });
  const myBtn = root.querySelector('[data-act="my-profile"]');
  if (myBtn) myBtn.onclick = () => state.navigate("profile");
}

let searchText = "";
let suggestionLimit = 50;
// Suggestions server se cursor page me aati hain (main.js
// loadSuggestions: naye users pehle, 50-50). Bina search ke
// pehli baar / 5 minute TTL ke baad pehla page taaza hota hai;
// "Aur dikhao" agla cursor page lata hai. state.users me jo
// pehle se hain wo bhi list me milte rehte hain (dedupe uid se).
let suggestionsForUid = "";
let suggestionsLoadedAt = 0;
let suggestionsCursor = null;
let suggestionsHasMore = true;
let suggestionsLoading = false;
let suggestionsRetryAt = 0;
let suggestionsError = false;
// Promise atka rahe to "Load ho raha hai…" hamesha ke liye na
// atke — 12 second baad error haalat, dobara try ka raasta.
const withTimeout = (promise, ms = 12000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(
    () => reject(new Error("timeout")), ms)),
]);
function fetchSuggestionsPage(el, mode) {
  if (suggestionsLoading || !state.loadSuggestions) return;
  suggestionsLoading = true;
  suggestionsError = false;
  const firstLoad = !suggestionsLoadedAt;
  const cursor = mode === "next" ? suggestionsCursor : null;
  withTimeout(state.loadSuggestions(cursor))
    .then((page) => {
      // TTL refresh par sirf pehla page taaza hota hai — cursor
      // wahi rehta hai jahan tak user "Aur dikhao" se gaya tha,
      // warna agla click wahi page dobara lata.
      if (mode === "next" || firstLoad) {
        suggestionsCursor = page?.cursor ?? null;
        suggestionsHasMore = !!page?.hasMore;
      }
      suggestionsLoadedAt = Date.now();
    })
    .catch(() => {
      suggestionsError = true;
      suggestionsRetryAt = Date.now() + 60 * 1000;
    })
    .finally(() => {
      suggestionsLoading = false;
      // Search chal rahi ho to screen mat chhedo (focus/cursor
      // udega) — data state.users me hai, search saaf hote hi
      // dikhega.
      if (el.isConnected && state.view === "friends"
          && !searchText.trim()) renderFriends(el);
    });
}
// Server search ke results (state.searchUsers, main.js): state.users
// me sirf dost/cache wale hain, naya banda search query se hi
// milega. Results usi query ke liye rakhe hain jispar aaye the —
// purani query ke results nayi search me nahi ghusenge.
let remoteResults = [];
let remoteQuery = "";
let remoteLoading = false;
let remoteError = false;
let remoteSeq = 0;
let remoteTimer = null;

export function renderFriends(el) {
  const me = state.user.uid;
  if (suggestionsForUid !== me) {
    suggestionsForUid = me;
    suggestionsLoadedAt = 0;
    suggestionsCursor = null;
    suggestionsHasMore = true;
    suggestionsRetryAt = 0;
    suggestionLimit = 50;
  }
  const q = searchText.trim().toLowerCase();
  const all = [...state.users.values()].filter((p) => p.uid !== me);
  const uname = (p) => p.usernameLower || (p.username || "").toLowerCase();
  const matches = (p) =>
    !q || (p.name || "").toLowerCase().includes(q) || uname(p).includes(q);
  const discoverable = (p) =>
    p.privacy?.discoverable !== false || uname(p) === q;

  const reqMatches = (uid) => {
    const p = state.users.get(uid);
    return !q || !p || matches(p);
  };
  const incoming = state.requestsIn.filter((r) => !isBlocked(r.from) && reqMatches(r.from));
  // Block kiya banda search/list me kahin na aaye — dost ya
  // bheji-request wali list me bhi nahi.
  const outgoing = state.requestsOut.filter((r) => !isBlocked(r.to) && reqMatches(r.to));
  const friends = all.filter((p) => state.friends.has(p.uid)
      && !isBlocked(p.uid) && matches(p))
    .sort((a, b) => (isOnline(b) - isOnline(a))
      || (a.name || "").localeCompare(b.name || ""));
  const requestedIds = new Set([
    ...state.requestsIn.map((r) => r.from),
    ...state.requestsOut.map((r) => r.to),
  ]);
  const suggestionById = new Map();
  for (const p of all) {
    if (!state.friends.has(p.uid) && !requestedIds.has(p.uid)
        && !isBlocked(p.uid) && discoverable(p) && matches(p)) {
      suggestionById.set(p.uid, p);
    }
  }
  // Server se aaye naye log (cache me nahi the) bhi suggestions me.
  if (q && remoteQuery === q) {
    for (const p of remoteResults) {
      if (p.uid !== me && !state.friends.has(p.uid)
          && !requestedIds.has(p.uid) && !isBlocked(p.uid)
          && discoverable(p) && matches(p)) {
        suggestionById.set(p.uid, p);
      }
    }
  }
  const suggestions = [...suggestionById.values()]
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

  // Bina search: pehli baar ya TTL (5 min) khatm ho to server
  // se suggestions ka pehla page lao. Loading flag template se
  // pehle set hota hai taaki loading text dikhe.
  if (!q && state.loadSuggestions && !suggestionsLoading
      && Date.now() >= suggestionsRetryAt
      && (!suggestionsLoadedAt
        || Date.now() - suggestionsLoadedAt > 5 * 60 * 1000)) {
    fetchSuggestionsPage(el, "first");
  }

  const section = (title, rows, emptyText) => `
    <div class="section-title">${title}</div>
    ${rows.length ? `<div class="list">${rows.join("")}</div>` : `<div class="empty">${emptyText}</div>`}`;

  el.innerHTML = `
    <div class="greeting">${t("Dost")}</div>
    <p class="muted" style="margin-bottom:12px">${t("Username ya naam se dost dhundho, request bhejo, chat shuru karo.")}</p>
    <button class="btn btn-ghost btn-block" data-invite style="margin-bottom:14px">${icon("share")} ${t("Doston ko YARI par invite karo")}</button>
    <div class="search-box">
      ${icon("search")}
      <input class="input" data-search type="search" inputmode="search" aria-label="${esc(t("Dost search karo"))}" placeholder="${esc(t("Naam ya username search karo…"))}" value="${esc(searchText)}" autocapitalize="none" autocomplete="off" />
    </div>
    ${incoming.length ? section(t("Aayi hui requests ({count})", { count: incoming.length }),
      incoming.map((r) => {
        const p = state.users.get(r.from);
        return p ? userRow(p, `
          <button class="btn btn-primary btn-sm" data-accept="${esc(r.id)}">${t("Accept")}</button>
          <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">${t("Reject")}</button>`)
          : `<div class="list-row"><div class="grow muted">${t("Ye user delete ho chuka hai.")}</div>
             <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">${t("Hatao")}</button></div>`;
      }), "") : ""}
    ${section(t("Mere dost ({count})", { count: friends.length }),
      friends.map((p) => userRow(p, `<button class="btn btn-primary btn-sm" data-message="${esc(p.uid)}">${t("Chat")}</button>`)),
      q ? esc(t("Is search me koi dost nahi mila.")) : `<b>${t("Abhi koi dost nahi hai.")}</b><br>${t("Neeche se doston ko search karke friend request bhejo. Doston ko YARI ka link bhejo taaki wo bhi account banayein.")}`)}
    ${outgoing.length ? section(t("Bheji hui requests"),
      outgoing.map((r) => {
        const p = state.users.get(r.to);
        return p ? userRow(p, `<button class="btn btn-ghost btn-sm" data-cancel="${esc(r.id)}">${t("Wapas lo")}</button>`)
          : `<div class="list-row"><div class="grow muted">${t("Ye user delete ho chuka hai.")}</div>
             <button class="btn btn-ghost btn-sm" data-cancel="${esc(r.id)}">${t("Hatao")}</button></div>`;
      }), "") : ""}
    ${section(suggestions.length > suggestionLimit
        ? t("Dost dhundho ({shown}/{count})", { shown: suggestionLimit, count: suggestions.length })
        : t("Dost dhundho ({count})", { count: suggestions.length }),
      suggestions.slice(0, suggestionLimit).map((p) => userRow(p, `<button class="btn btn-ghost btn-sm" data-add="${esc(p.uid)}">+ ${t("Request")}</button>`)),
      esc((q && remoteLoading) || (!q && suggestionsLoading)
        ? t("Load ho raha hai…")
        : (q && remoteError) || (!q && suggestionsError)
          ? t("Load nahi ho paya. Internet check karke dobara try karo.")
          : q.length === 1
            ? t("Ek aur akshar likho — phir poori YARI me search hoga. Upar sirf is device par pehle se load log dikh rahe hain.")
            : q ? t("Is naam/username ka koi user nahi mila. Username sahi likha hai, check karo.") : t("YARI par abhi aur koi registered user nahi hai. Doston ko link bhejo!")))}
    ${q && remoteLoading && suggestions.length
      ? `<div class="empty search-progressive">${t("Upar is device ke results hain — server par aur dhundh rahe hain…")}</div>` : ""}
    ${q && remoteError && suggestions.length
      ? `<div class="empty search-error">${t("Server search nahi ho payi — upar sirf is device par load log dikh rahe hain.")}</div>` : ""}
    ${!q && suggestionsLoading && suggestions.length
      ? `<div class="empty">${t("Load ho raha hai…")}</div>` : ""}
    ${(!q && suggestionsError) || (q && remoteError)
      ? `<button class="btn btn-ghost btn-block" data-retry-suggestions style="margin-top:12px">${t("Dobara try karo")}</button>` : ""}
    ${suggestions.length > suggestionLimit
        || (!q && suggestionsLoadedAt && suggestionsHasMore)
      ? `<button class="btn btn-ghost btn-block" data-more-suggestions style="margin-top:12px" ${suggestionsLoading ? "disabled" : ""}>${suggestionsLoading
        ? t("Load ho raha hai…")
        : suggestions.length > suggestionLimit
          ? t("Aur dikhao ({count} bache hain)", { count: suggestions.length - suggestionLimit })
          : t("Aur dikhao")}</button>` : ""}
  `;

  $("[data-invite]", el).onclick = () => shareYari();
  const retryBtn = $("[data-retry-suggestions]", el);
  if (retryBtn) retryBtn.onclick = () => {
    suggestionsRetryAt = 0;
    suggestionsError = false;
    remoteError = false;
    if (searchText.trim().length >= 2 && state.searchUsers) {
      const input = $("[data-search]", el);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      fetchSuggestionsPage(el, "first");
      renderFriends(el);
    }
  };
  const moreBtn = $("[data-more-suggestions]", el);
  if (moreBtn) moreBtn.onclick = () => {
    // Pehle loaded list ke bache hue dikhao; wo khatm hon aur
    // server par aur page ho to cursor se agla page lao.
    if (suggestions.length > suggestionLimit) {
      suggestionLimit += 50;
      renderFriends(el);
      return;
    }
    if (!q && suggestionsHasMore && !suggestionsLoading) {
      suggestionLimit += 50;
      fetchSuggestionsPage(el, "next");
      renderFriends(el); // loading text/button disabled dikhe
    }
  };
  const search = $("[data-search]", el);
  // Hindi IME composition (audit #53): composition ke dauraan
  // re-render hoga to aadha bana akshar toot jayega. Composition
  // khatm hone par hi search chalao.
  let composing = false;
  const applySearch = () => {
    searchText = search.value;
    const pos = search.selectionStart;
    // Local results pehle, server baad me: loading flag render se
    // pehle set karo taaki "server par dhundh rahe hain" note
    // local results ke saath hi dikhe.
    if (searchText.trim().length >= 2 && state.searchUsers) {
      remoteLoading = true;
      remoteError = false;
    }
    renderFriends(el);
    const again = $("[data-search]", el);
    again.focus();
    try { again.setSelectionRange(pos, pos); } catch (_) {}
    // Server search (debounce): local results turant dikhe, naye
    // log query se aakar jud jayenge. Focus/cursor dobara render
    // par bhi wahi rahega.
    const q = searchText.trim().toLowerCase();
    clearTimeout(remoteTimer);
    if (q.length < 2 || !state.searchUsers) {
      remoteLoading = false;
      remoteError = false;
      return;
    }
    const seq = ++remoteSeq;
    remoteLoading = true;
    remoteError = false;
    remoteTimer = setTimeout(async () => {
      try {
        const results = await withTimeout(state.searchUsers(q));
        if (seq !== remoteSeq) return;
        remoteResults = results || [];
        remoteQuery = q;
      } catch (_) {
        if (seq !== remoteSeq) return;
        // Error aur "0 results" alag baat hai — UI dono alag
        // dikhayega, khaali list ko "koi nahi mila" nahi kahega.
        remoteResults = [];
        remoteQuery = q;
        remoteError = true;
      }
      remoteLoading = false;
      if (!el.isConnected
          || searchText.trim().toLowerCase() !== q) return;
      const input = $("[data-search]", el);
      const cursor = input?.selectionStart;
      const hadFocus = document.activeElement === input;
      renderFriends(el);
      if (hadFocus) {
        const again = $("[data-search]", el);
        again?.focus();
        try { again?.setSelectionRange(cursor, cursor); } catch (_) {}
      }
    }, 300);
  };
  search.addEventListener("compositionstart", () => { composing = true; });
  search.addEventListener("compositionend", () => {
    composing = false;
    applySearch();
  });
  search.oninput = (e) => {
    if (composing || e.isComposing) return;
    applySearch();
  };

  $$("[data-user-row]", el).forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      openUserProfile(row.dataset.userRow);
    });
    // Keyboard: Enter/Space se profile khule (audit #37). Row ke
    // andar ke button par ye nahi chalega — unka apna kaam hai.
    row.addEventListener("keydown", (e) => {
      if (e.target !== row) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openUserProfile(row.dataset.userRow);
      }
    });
  });
  const bind = (attr, fn) => $$(`[data-${attr}]`, el).forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { await fn(b.dataset[attr]); }
      catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    };
  });
  bind("add", async (uid) => { toastFriendRequestResult(await sendFriendRequest(uid)); });
  bind("accept", (id) => acceptRequest(incoming.find((r) => r.id === id)));
  bind("reject", (id) => rejectRequest(incoming.find((r) => r.id === id)));
  bind("cancel", (id) => cancelRequest(outgoing.find((r) => r.id === id)));
  bind("message", async (uid) => state.openChat(await ensureDM(uid)));
}
