// YARI — home dashboard, friends-only feed (post/like/comment/share),
// 24-hour stories (viewers, reply, delete).

import {
  db, collection, doc, addDoc, updateDoc, deleteDoc, query, orderBy,
  limitToLast, onSnapshot, serverTimestamp, Timestamp, arrayUnion, arrayRemove,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtAgo, fmtTime, userName,
  toast, notify, openModal, confirmModal, openMediaViewer, friendlyError,
  icon, validateFile, mediaKind, uploadFile, prepareUpload, safeFileName,
  toMillis,
} from "./core.js";
import { ensureDM, sendMessage, convTitle } from "./chat.js";
import { openUserProfile } from "./friends.js";

const audience = () => [state.user.uid, ...state.friends];

// ---------- Stories ----------

export function activeStories() {
  const now = Date.now();
  return state.stories.filter((s) => toMillis(s.expiresAt) > now);
}

function storiesByAuthor() {
  const map = new Map();
  for (const s of activeStories()) {
    if (!map.has(s.authorId)) map.set(s.authorId, []);
    map.get(s.authorId).push(s);
  }
  for (const list of map.values()) {
    list.sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
  }
  return map;
}

export function storiesRowHTML() {
  const byAuthor = storiesByAuthor();
  const me = state.user.uid;
  const myStories = byAuthor.get(me) || [];
  let html = `
    <button class="story-item" data-story-add>
      <span class="story-ring story-add ${myStories.length ? "" : "seen"}">
        ${avatarHTML(state.profile)}
        <span class="plus">+</span>
      </span>
      <span>${myStories.length ? "Meri story" : "Story lagao"}</span>
    </button>`;
  const others = [...byAuthor.entries()].filter(([uid]) => uid !== me);
  others.sort((a, b) => toMillis(b[1].at(-1).createdAt) - toMillis(a[1].at(-1).createdAt));
  for (const [uid, list] of others) {
    const p = state.users.get(uid);
    const seen = list.every((s) => (s.viewers || []).includes(me));
    html += `
    <button class="story-item" data-story-open="${esc(uid)}">
      <span class="story-ring ${seen ? "seen" : ""}">${avatarHTML(p)}</span>
      <span class="ellipsis" style="max-width:68px">${esc((p?.name || "Dost").split(" ")[0])}</span>
    </button>`;
  }
  if (myStories.length) {
    html = html.replace("data-story-add", `data-story-open="${esc(me)}" data-my-story="1"`);
  }
  return `<div class="stories-row">${html}</div>`;
}

export function bindStories(root) {
  const addBtn = $("[data-story-add]", root);
  if (addBtn) addBtn.onclick = openStoryComposer;
  $$("[data-story-open]", root).forEach((b) => {
    b.onclick = () => openStoryViewer(b.dataset.storyOpen);
  });
}

export function openStoryComposer() {
  const { root, close } = openModal(`
    <div class="modal-title">Story lagao <span class="muted small">(24 ghante rahegi)</span></div>
    <div class="field"><label>Text story</label>
      <textarea class="input" data-s-text maxlength="200" placeholder="Kya chal raha hai?"></textarea></div>
    <div class="field"><label>Ya photo / video choose karo</label>
      <input class="input" type="file" accept="image/*,video/*" data-s-file /></div>
    <div class="field"><label>Caption (photo/video ke saath)</label>
      <input class="input" data-s-caption maxlength="120" placeholder="Caption likho (optional)" /></div>
    <div data-s-error></div>
    <button class="btn btn-primary btn-block" data-s-post>Story lagao</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $("[data-s-post]", root).onclick = async (e) => {
    const text = $("[data-s-text]", root).value.trim();
    const file = $("[data-s-file]", root).files[0];
    const caption = $("[data-s-caption]", root).value.trim();
    const errBox = $("[data-s-error]", root);
    if (!text && !file) {
      errBox.innerHTML = `<div class="form-error">Text likho ya photo/video choose karo.</div>`;
      return;
    }
    e.target.disabled = true;
    e.target.textContent = "Story lag rahi hai…";
    try {
      let mediaUrl = "", mediaType = "text";
      if (file) {
        mediaType = validateFile(file);
        if (mediaType === "file") throw new Error("Story me sirf photo ya video chalega.");
        const prepared = await prepareUpload(file, { maxDim: 1280 });
        mediaUrl = await uploadFile(
          `stories/${state.user.uid}/${Date.now()}_${safeFileName(prepared.name)}`, prepared);
      }
      await addDoc(collection(db, "stories"), {
        authorId: state.user.uid,
        text: file ? caption : text,
        mediaUrl, mediaType,
        audience: audience(), viewers: [],
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + 24 * 3600 * 1000),
      });
      close();
      toast("Story lag gayi! 24 ghante me khud hat jayegi.");
      state.refresh();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = "Story lagao";
    }
  };
}

function openStoryViewer(authorId) {
  const list = storiesByAuthor().get(authorId) || [];
  if (!list.length) { openStoryComposer(); return; }
  const author = state.users.get(authorId);
  const mine = authorId === state.user.uid;
  let index = 0;
  let timer = null;
  const root = $("#modal-root");

  const draw = () => {
    const s = list[index];
    if (!s) { closeViewer(); return; }
    if (!mine && !(s.viewers || []).includes(state.user.uid)) {
      updateDoc(doc(db, "stories", s.id), { viewers: arrayUnion(state.user.uid) }).catch(() => {});
    }
    const media = s.mediaType === "photo"
      ? `<img src="${esc(s.mediaUrl)}" alt="Story" />`
      : s.mediaType === "video"
        ? `<video src="${esc(s.mediaUrl)}" autoplay playsinline controls></video>`
        : `<div class="story-text-big">${esc(s.text)}</div>`;
    root.innerHTML = `
    <div class="viewer">
      <div class="story-progress">
        ${list.map((_, i) => `<div><i style="width:${i < index ? 100 : 0}%" data-bar="${i}"></i></div>`).join("")}
      </div>
      <div class="viewer-head">
        ${avatarHTML(author, "sm")}
        <div class="grow">
          <b>${esc(mine ? "Meri story" : author?.name || "Dost")}</b>
          <div class="small" style="opacity:.8">${esc(fmtAgo(s.createdAt))} · ${(s.viewers || []).length} views</div>
        </div>
        ${mine ? `<button class="btn btn-ghost btn-sm" data-story-viewers>Dekhne wale</button>
                  <button class="btn btn-danger btn-sm" data-story-delete>Delete</button>` : ""}
        <button class="icon-btn" data-story-close aria-label="Band karo">${icon("back")}</button>
      </div>
      <div class="viewer-body" data-story-body>${media}</div>
      ${s.mediaType !== "text" && s.text ? `<div class="story-caption">${esc(s.text)}</div>` : ""}
      <div style="display:flex;gap:10px;padding:14px">
        <button class="btn btn-ghost" data-story-prev ${index === 0 ? "disabled" : ""}>Pichli</button>
        ${mine
          ? `<button class="btn btn-primary grow" data-story-new>Nayi story lagao</button>`
          : `<input class="input grow" data-story-reply placeholder="${esc(author?.name?.split(" ")[0] || "Dost")} ko reply bhejo…" style="border-radius:999px" />
             <button class="send-btn" data-story-send aria-label="Reply bhejo">${icon("send")}</button>`}
        <button class="btn btn-ghost" data-story-next>${index === list.length - 1 ? "Khatm" : "Agli"}</button>
      </div>
    </div>`;

    clearTimeout(timer);
    const bar = root.querySelector(`[data-bar="${index}"]`);
    if (bar && s.mediaType !== "video") {
      bar.style.transition = "width 5s linear";
      requestAnimationFrame(() => { bar.style.width = "100%"; });
      timer = setTimeout(() => { index++; draw(); }, 5000);
    }
    $("[data-story-close]", root).onclick = closeViewer;
    $("[data-story-prev]", root).onclick = () => { index = Math.max(0, index - 1); draw(); };
    $("[data-story-next]", root).onclick = () => { index++; draw(); };
    const newBtn = $("[data-story-new]", root);
    if (newBtn) newBtn.onclick = () => { closeViewer(); openStoryComposer(); };
    const delBtn = $("[data-story-delete]", root);
    if (delBtn) delBtn.onclick = async () => {
      clearTimeout(timer);
      if (await confirmModal("Story delete karo?", "Ye story abhi hat jayegi.", "Delete karo")) {
        try {
          await deleteDoc(doc(db, "stories", s.id));
          toast("Story delete ho gayi.");
          closeViewer();
          state.refresh();
        } catch (err) { toast(friendlyError(err), true); }
      } else draw();
    };
    const viewersBtn = $("[data-story-viewers]", root);
    if (viewersBtn) viewersBtn.onclick = () => {
      clearTimeout(timer);
      const viewers = (s.viewers || []).map((uid) => state.users.get(uid)).filter(Boolean);
      openModal(`
        <div class="modal-title">Story kisne dekhi (${viewers.length})</div>
        ${viewers.length ? viewers.map((p) => `
          <div class="row" style="padding:8px 0">${avatarHTML(p, "sm")}
            <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span></div>`).join("")
          : `<div class="empty">Abhi kisi ne nahi dekhi.</div>`}
        <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Band karo</button>`);
    };
    const sendBtn = $("[data-story-send]", root);
    if (sendBtn) sendBtn.onclick = async () => {
      const input = $("[data-story-reply]", root);
      const text = input.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      try {
        const convId = await ensureDM(authorId);
        const conv = state.conversations.find((c) => c.id === convId) ||
          { id: convId, type: "dm", members: [state.user.uid, authorId], mutedBy: [] };
        await sendMessage(conv, { text: `Story reply: ${text}` });
        toast("Reply bhej diya. Chat me jaakar baat jaari rakho.");
        closeViewer();
        state.openChat(convId);
      } catch (err) { toast(friendlyError(err), true); sendBtn.disabled = false; }
    };
  };
  const closeViewer = () => { clearTimeout(timer); root.innerHTML = ""; };
  draw();
}

// ---------- Feed ----------

let composerFile = null;

export function feedComposerHTML() {
  return `
  <div class="card composer">
    <div class="row" style="align-items:flex-start">
      ${avatarHTML(state.profile, "sm")}
      <textarea class="input grow" data-post-text maxlength="1000"
        placeholder="Doston ke saath kuch share karo, ${esc(state.profile.name.split(" ")[0])}…"></textarea>
    </div>
    <div data-post-preview></div>
    <div class="composer-actions">
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">${icon("image")} Photo
        <input type="file" accept="image/*" data-post-file class="hidden" /></label>
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">${icon("video")} Video
        <input type="file" accept="video/*" data-post-file class="hidden" /></label>
      <span class="grow"></span>
      <span class="muted small" data-post-status></span>
      <button class="btn btn-primary btn-sm" data-post-submit>Post karo</button>
    </div>
    <p class="muted small" style="margin-top:8px">Post sirf aapke doston ko dikhegi.</p>
  </div>`;
}

export function bindFeedComposer(root) {
  composerFile = null;
  $$("[data-post-file]", root).forEach((input) => {
    input.onchange = () => {
      const file = input.files[0];
      if (!file) return;
      try { validateFile(file); } catch (err) { toast(err.message, true); return; }
      composerFile = file;
      const url = URL.createObjectURL(file);
      const preview = $("[data-post-preview]", root);
      preview.innerHTML = `
        <div class="media-preview">
          ${mediaKind(file) === "video"
            ? `<video src="${url}" controls playsinline></video>`
            : `<img src="${url}" alt="Preview" />`}
          <button class="media-remove" data-post-remove aria-label="Hatao">×</button>
        </div>`;
      $("[data-post-remove]", preview).onclick = () => {
        composerFile = null;
        preview.innerHTML = "";
        input.value = "";
      };
    };
  });
  const submit = $("[data-post-submit]", root);
  if (!submit) return;
  submit.onclick = async () => {
    const text = $("[data-post-text]", root).value.trim();
    const status = $("[data-post-status]", root);
    if (!text && !composerFile) { toast("Kuch likho ya photo/video choose karo.", true); return; }
    submit.disabled = true;
    try {
      let mediaUrl = "", mediaType = "text";
      if (composerFile) {
        mediaType = mediaKind(composerFile);
        status.textContent = "Upload ho raha hai… 0%";
        const prepared = await prepareUpload(composerFile);
        mediaUrl = await uploadFile(
          `posts/${state.user.uid}/${Date.now()}_${safeFileName(prepared.name)}`,
          prepared,
          (pct) => { status.textContent = `Upload ho raha hai… ${pct}%`; });
      }
      await addDoc(collection(db, "posts"), {
        authorId: state.user.uid, text, mediaUrl, mediaType,
        audience: audience(), likes: [], commentCount: 0,
        createdAt: serverTimestamp(),
      });
      toast("Post ho gayi! Doston ko dikhegi.");
      composerFile = null;
      state.refresh();
    } catch (err) {
      toast(friendlyError(err), true);
      submit.disabled = false;
      status.textContent = "";
    }
  };
}

function postHTML(post) {
  const author = state.users.get(post.authorId);
  const mine = post.authorId === state.user.uid;
  const liked = (post.likes || []).includes(state.user.uid);
  const media = post.mediaType === "photo" && post.mediaUrl
    ? `<img class="post-media" src="${esc(post.mediaUrl)}" alt="Post photo" loading="lazy" data-post-media="${esc(post.id)}" style="cursor:pointer" />`
    : post.mediaType === "video" && post.mediaUrl
      ? `<video class="post-media" src="${esc(post.mediaUrl)}" controls playsinline preload="metadata"></video>`
      : "";
  return `
  <article class="card post" data-post="${esc(post.id)}">
    <div class="post-head">
      <button data-author="${esc(post.authorId)}">${avatarHTML(author, "sm")}</button>
      <div class="grow">
        <b>${esc(mine ? "Aap" : author?.name || "Dost")}</b>
        <div class="muted small">@${esc(author?.username || "")} · ${esc(fmtAgo(post.createdAt))}</div>
      </div>
      ${mine ? `<button class="icon-btn" data-post-delete="${esc(post.id)}" aria-label="Post delete karo">${icon("trash")}</button>` : ""}
    </div>
    ${post.text ? `<div class="post-text">${esc(post.text)}</div>` : ""}
    ${media}
    <div class="post-actions">
      <button data-post-like="${esc(post.id)}" class="${liked ? "liked" : ""}">
        ${icon("heart")} ${(post.likes || []).length || ""} Pasand</button>
      <button data-post-comments="${esc(post.id)}">
        ${icon("comment")} ${post.commentCount || ""} Comment</button>
      <button data-post-share="${esc(post.id)}">${icon("share")} Dost ko bhejo</button>
    </div>
    <div data-comments-holder="${esc(post.id)}" class="hidden"></div>
  </article>`;
}

export function feedHTML() {
  if (!state.posts.length) {
    return `<div class="empty"><b>Feed khaali hai.</b><br>Pehli post aap karo, ya doston ko YARI par bulao taaki unki posts yahan dikhein.</div>`;
  }
  return state.posts.map(postHTML).join("");
}

const commentUnsubs = new Map();

export function bindFeed(root) {
  $$("[data-author]", root).forEach((b) => b.onclick = () => openUserProfile(b.dataset.author));
  $$("[data-post-media]", root).forEach((img) => {
    img.onclick = () => {
      const post = state.posts.find((p) => p.id === img.dataset.postMedia);
      if (post) openMediaViewer(post.mediaUrl, "photo", userName(post.authorId) + " ki post");
    };
  });
  $$("[data-post-like]", root).forEach((b) => b.onclick = async () => {
    const post = state.posts.find((p) => p.id === b.dataset.postLike);
    if (!post) return;
    const liked = (post.likes || []).includes(state.user.uid);
    try {
      await updateDoc(doc(db, "posts", post.id), {
        likes: liked ? arrayRemove(state.user.uid) : arrayUnion(state.user.uid),
      });
      if (!liked) {
        await notify(post.authorId, "like", "Post pasand aayi",
          `${state.profile.name} ko aapki post pasand aayi.`, post.id);
      }
    } catch (err) { toast(friendlyError(err), true); }
  });
  $$("[data-post-delete]", root).forEach((b) => b.onclick = async () => {
    if (!(await confirmModal("Post delete karo?", "Ye post doston ko bhi nahi dikhegi.", "Delete karo"))) return;
    try {
      await deleteDoc(doc(db, "posts", b.dataset.postDelete));
      toast("Post delete ho gayi.");
    } catch (err) { toast(friendlyError(err), true); }
  });
  $$("[data-post-share]", root).forEach((b) => b.onclick = () => {
    const post = state.posts.find((p) => p.id === b.dataset.postShare);
    if (post) openSharePost(post);
  });
  $$("[data-post-comments]", root).forEach((b) => b.onclick = () => toggleComments(b.dataset.postComments, root));
}

function openSharePost(post) {
  const friendProfiles = [...state.friends].map((uid) => state.users.get(uid)).filter(Boolean);
  if (!friendProfiles.length) { toast("Share karne ke liye pehle dost banao.", true); return; }
  const { root, close } = openModal(`
    <div class="modal-title">Kis dost ko bhejun?</div>
    <div class="list">
      ${friendProfiles.map((p) => `
        <button class="list-row" data-share-to="${esc(p.uid)}">
          ${avatarHTML(p, "sm")}
          <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
          <span class="muted">Bhejo</span>
        </button>`).join("")}
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Cancel</button>`);
  $$("[data-share-to]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      const convId = await ensureDM(b.dataset.shareTo);
      const conv = state.conversations.find((c) => c.id === convId) ||
        { id: convId, type: "dm", members: [state.user.uid, b.dataset.shareTo], mutedBy: [] };
      const label = `Post share ki (${userName(post.authorId)}): ${post.text || ""}`.trim();
      if (post.mediaUrl && (post.mediaType === "photo" || post.mediaType === "video")) {
        await sendMessage(conv, { text: label, type: post.mediaType, mediaUrl: post.mediaUrl });
      } else {
        await sendMessage(conv, { text: label });
      }
      toast("Post dost ko bhej di.");
      close();
    } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

function toggleComments(postId, root) {
  const holder = root.querySelector(`[data-comments-holder="${CSS.escape(postId)}"]`);
  if (!holder) return;
  if (!holder.classList.contains("hidden")) {
    holder.classList.add("hidden");
    commentUnsubs.get(postId)?.();
    commentUnsubs.delete(postId);
    return;
  }
  holder.classList.remove("hidden");
  holder.innerHTML = `
    <div class="comments" data-comments-list><div class="muted small">Comments load ho rahe hain…</div></div>
    <form class="comment-form" data-comment-form>
      ${avatarHTML(state.profile, "sm")}
      <input class="input grow" data-comment-input maxlength="500" placeholder="Comment likho…" />
      <button class="btn btn-primary btn-sm" type="submit">Bhejo</button>
    </form>`;
  const listEl = holder.querySelector("[data-comments-list]");
  const q = query(collection(db, "posts", postId, "comments"), orderBy("createdAt", "asc"), limitToLast(200));
  const unsub = onSnapshot(q, (snap) => {
    const comments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    // Top-level comments aur unke replies alag karo.
    const tops = comments.filter((c) => !c.parentId);
    const repliesOf = (id) => comments.filter((c) => c.parentId === id);
    const commentRow = (c, isReply = false) => {
      const author = state.users.get(c.authorId);
      return `
      <div class="comment" style="${isReply ? "margin-left:44px" : ""}">
        ${avatarHTML(author, "sm")}
        <div class="bubble-c grow">
          <b>${esc(c.authorId === state.user.uid ? "Aap" : author?.name || "Dost")}</b>
          <span class="muted small"> · ${esc(fmtAgo(c.createdAt))}</span>
          <div>${esc(c.text)}</div>
          <div style="margin-top:4px;display:flex;gap:12px">
            ${!isReply ? `<button class="muted small" data-reply-to="${esc(c.id)}"><b>Reply</b></button>` : ""}
            ${c.authorId === state.user.uid ? `<button class="muted small" data-comment-delete="${esc(c.id)}"><b>Delete</b></button>` : ""}
          </div>
        </div>
      </div>`;
    };
    listEl.innerHTML = tops.length
      ? tops.map((c) => commentRow(c) + repliesOf(c.id).map((r) => commentRow(r, true)).join("")).join("")
      : `<div class="muted small">Abhi koi comment nahi. Pehla comment aap karo!</div>`;

    $$("[data-comment-delete]", listEl).forEach((b) => b.onclick = async () => {
      try {
        await deleteDoc(doc(db, "posts", postId, "comments", b.dataset.commentDelete));
        const post = state.posts.find((p) => p.id === postId);
        if (post) await updateDoc(doc(db, "posts", postId), { commentCount: Math.max(0, (post.commentCount || 1) - 1) });
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-reply-to]", listEl).forEach((b) => b.onclick = () => {
      const input = holder.querySelector("[data-comment-input]");
      input.dataset.parentId = b.dataset.replyTo;
      const parent = comments.find((c) => c.id === b.dataset.replyTo);
      input.placeholder = `${userName(parent?.authorId)} ko reply…`;
      input.focus();
    });
  }, (err) => { listEl.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`; });
  commentUnsubs.set(postId, unsub);

  holder.querySelector("[data-comment-form]").onsubmit = async (e) => {
    e.preventDefault();
    const input = holder.querySelector("[data-comment-input]");
    const text = input.value.trim();
    if (!text) return;
    const parentId = input.dataset.parentId || null;
    input.value = "";
    delete input.dataset.parentId;
    input.placeholder = "Comment likho…";
    try {
      await addDoc(collection(db, "posts", postId, "comments"), {
        authorId: state.user.uid, text, parentId, createdAt: serverTimestamp(),
      });
      const post = state.posts.find((p) => p.id === postId);
      if (post) {
        await updateDoc(doc(db, "posts", postId), { commentCount: (post.commentCount || 0) + 1 });
        await notify(post.authorId, "comment", "Post par comment",
          `${state.profile.name}: ${text.slice(0, 80)}`, postId);
      }
    } catch (err) { toast(friendlyError(err), true); }
  };
}

// ---------- Home ----------

export function renderHome(el) {
  const me = state.user.uid;
  const onlineFriends = [...state.friends]
    .map((uid) => state.users.get(uid))
    .filter((p) => p && isOnline(p));
  const recent = [...state.conversations]
    .sort((a, b) => toMillis(b.lastMessageAt) - toMillis(a.lastMessageAt))
    .slice(0, 5);
  const unreadTotal = state.conversations.reduce(
    (sum, c) => sum + (c.unread?.[me] || 0), 0);
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Suprabhat" : hour < 17 ? "Namaste" : "Shubh sandhya";

  el.innerHTML = `
    <div class="greeting">${greet}, ${esc(state.profile.name.split(" ")[0])}</div>
    <p class="muted" style="margin-bottom:14px">
      ${unreadTotal ? `${unreadTotal} naye message aapka intezaar kar rahe hain.` : "Doston ke saath judne ka sahi time hai."}
    </p>
    ${storiesRowHTML()}
    <div class="quick-actions">
      <button data-qa="chats">${icon("chat")} Chat</button>
      <button data-qa="friends">${icon("users")} Dost dhundho</button>
      <button data-qa="groups">${icon("group")} Group</button>
      <button data-qa="story">${icon("plus")} Story</button>
    </div>
    ${onlineFriends.length ? `
      <div class="section-title">Online dost (${onlineFriends.length})</div>
      <div class="stories-row">
        ${onlineFriends.map((p) => `
          <button class="story-item" data-online-friend="${esc(p.uid)}">
            <span class="avatar-wrap">${avatarHTML(p)}<span class="online-dot"></span></span>
            <span class="ellipsis" style="max-width:68px">${esc(p.name.split(" ")[0])}</span>
          </button>`).join("")}
      </div>` : ""}
    ${recent.length ? `
      <div class="section-title">Haal ki chats</div>
      <div class="list">
        ${recent.map((c) => `
          <button class="list-row" data-open-chat="${esc(c.id)}">
            ${c.type === "group"
              ? (c.photoURL ? `<img class="avatar" src="${esc(c.photoURL)}" alt="" />` : `<div class="avatar">${esc((c.name || "G")[0].toUpperCase())}</div>`)
              : avatarHTML(state.users.get(c.members.find((m) => m !== me)))}
            <span class="grow">
              <span class="list-name ellipsis" style="display:block">${esc(convTitle(c))}</span>
              <span class="list-sub ellipsis" style="display:block">${esc(c.lastMessage || "Chat shuru karo")}</span>
            </span>
            ${(c.unread?.[me] || 0) ? `<span class="unread-pill">${c.unread[me]}</span>` : `<span class="time-label">${esc(fmtTime(c.lastMessageAt))}</span>`}
          </button>`).join("")}
      </div>` : ""}
    <div class="section-title">Doston ki feed</div>
    ${feedComposerHTML()}
    ${feedHTML()}
  `;

  bindStories(el);
  bindFeedComposer(el);
  bindFeed(el);
  $$("[data-qa]", el).forEach((b) => b.onclick = () => {
    if (b.dataset.qa === "story") openStoryComposer();
    else state.navigate(b.dataset.qa);
  });
  $$("[data-open-chat]", el).forEach((b) => b.onclick = () => state.openChat(b.dataset.openChat));
  $$("[data-online-friend]", el).forEach((b) => b.onclick = async () => {
    try { state.openChat(await ensureDM(b.dataset.onlineFriend)); }
    catch (err) { toast(friendlyError(err), true); }
  });
}
