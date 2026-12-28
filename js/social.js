// YARI — home dashboard, friends-only feed (post/like/comment/share),
// 24-hour stories (viewers, reply, delete).

import {
  db, collection, doc, addDoc, updateDoc, deleteDoc, query, orderBy,
  limitToLast, onSnapshot, serverTimestamp, Timestamp, arrayUnion, arrayRemove,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtAgo, fmtTime, userName,
  toast, notify, openModal, confirmModal, openMediaViewer, friendlyError,
  icon, toMillis, openReportModal, fmtSize, isPublicPost, registerModalLayer,
} from "./core.js";
import { getSettings } from "./settings.js";
import {
  uploadMedia, validateFile, mediaKind, previewUrl, videoPosterUrl,
  originalDownloadUrl, isMediaConfigured, MEDIA_PENDING_MSG,
} from "./media.js";
import { ensureDM, sendMessage, convTitle } from "./chat.js";
import { openUserProfile } from "./friends.js";
import { t } from "./i18n.js";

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
      <span>${myStories.length ? t("Meri story") : t("Story lagao")}</span>
    </button>`;
  const others = [...byAuthor.entries()].filter(([uid]) => uid !== me);
  others.sort((a, b) => toMillis(b[1].at(-1).createdAt) - toMillis(a[1].at(-1).createdAt));
  for (const [uid, list] of others) {
    const p = state.users.get(uid);
    const seen = list.every((s) => (s.viewers || []).includes(me));
    html += `
    <button class="story-item" data-story-open="${esc(uid)}">
      <span class="story-ring ${seen ? "seen" : ""}">${avatarHTML(p)}</span>
      <span class="ellipsis" style="max-width:68px">${esc((p?.name || t("Dost")).split(" ")[0])}</span>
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
    <div class="modal-title">${t("Story lagao")} <span class="muted small">(${t("24 ghante rahegi")})</span></div>
    <div class="field"><label>${t("Text story")}</label>
      <textarea class="input" data-s-text maxlength="200" placeholder="${esc(t("Kya chal raha hai?"))}"></textarea></div>
    <div class="field"><label>${t("Ya photo / video choose karo")}</label>
      <input class="input" type="file" accept="image/*,video/*" data-s-file /></div>
    <div class="field"><label>${t("Caption (photo/video ke saath)")}</label>
      <input class="input" data-s-caption maxlength="120" placeholder="${esc(t("Caption likho (optional)"))}" /></div>
    <div data-s-error></div>
    <button class="btn btn-primary btn-block" data-s-post>${t("Story lagao")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $("[data-s-post]", root).onclick = async (e) => {
    const text = $("[data-s-text]", root).value.trim();
    const file = $("[data-s-file]", root).files[0];
    const caption = $("[data-s-caption]", root).value.trim();
    const errBox = $("[data-s-error]", root);
    if (!text && !file) {
      errBox.innerHTML = `<div class="form-error">${t("Text likho ya photo/video choose karo.")}</div>`;
      return;
    }
    e.target.disabled = true;
    e.target.textContent = t("Story lag rahi hai…");
    try {
      let mediaUrl = "", mediaType = "text", up = null;
      if (file) {
        mediaType = validateFile(file);
        if (mediaType === "file" || mediaType === "voice") {
          throw new Error(t("Story me sirf photo ya video chalega."));
        }
        up = await uploadMedia(file, { kind: mediaType, folder: "yari/stories" });
        mediaUrl = up.url;
      }
      await addDoc(collection(db, "stories"), {
        authorId: state.user.uid,
        text: file ? caption : text,
        mediaUrl, mediaType,
        mediaPublicId: up?.publicId || "",
        fileName: up?.fileName || "", fileSize: up?.bytes || 0,
        audience: audience(), viewers: [],
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + 24 * 3600 * 1000),
      });
      close();
      toast(t("Story lag gayi! 24 ghante me khud hat jayegi."));
      state.refresh();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = t("Story lagao");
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
  // Story viewer bhi ek back-layer hai: back dabane par story band,
  // app nahi. (closeViewer neeche isi se bandhta hai.)
  let closeViewer = () => {};
  const layerClose = registerModalLayer(() => {
    clearTimeout(timer);
    root.innerHTML = "";
  });

  const draw = () => {
    const s = list[index];
    if (!s) { closeViewer(); return; }
    if (!mine && !(s.viewers || []).includes(state.user.uid)) {
      updateDoc(doc(db, "stories", s.id), { viewers: arrayUnion(state.user.uid) }).catch(() => {});
    }
    const media = s.mediaType === "photo"
      ? `<img src="${esc(previewUrl(s.mediaUrl, 1080))}" alt="${esc(t("Story"))}" />`
      : s.mediaType === "video"
        ? `<video src="${esc(s.mediaUrl)}" poster="${esc(videoPosterUrl(s.mediaUrl))}" autoplay playsinline controls></video>`
        : `<div class="story-text-big">${esc(s.text)}</div>`;
    root.innerHTML = `
    <div class="viewer">
      <div class="story-progress">
        ${list.map((_, i) => `<div><i style="width:${i < index ? 100 : 0}%" data-bar="${i}"></i></div>`).join("")}
      </div>
      <div class="viewer-head">
        ${avatarHTML(author, "sm")}
        <div class="grow">
          <b>${esc(mine ? t("Meri story") : author?.name || t("Dost"))}</b>
          <div class="small" style="opacity:.8">${esc(fmtAgo(s.createdAt))} · ${esc(t("{count} views", { count: (s.viewers || []).length }))}</div>
        </div>
        ${s.mediaUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(originalDownloadUrl(s.mediaUrl, s.fileName))}" target="_blank" rel="noopener" download>${t("Original download")}</a>` : ""}
        ${mine ? `<button class="btn btn-ghost btn-sm" data-story-viewers>${t("Dekhne wale")}</button>
                  <button class="btn btn-danger btn-sm" data-story-delete>${t("Delete")}</button>` : ""}
        <button class="icon-btn" data-story-close aria-label="${esc(t("Band karo"))}">${icon("back")}</button>
      </div>
      <div class="viewer-body" data-story-body>${media}</div>
      ${s.mediaType !== "text" && s.text ? `<div class="story-caption">${esc(s.text)}</div>` : ""}
      <div style="display:flex;gap:10px;padding:14px">
        <button class="btn btn-ghost" data-story-prev ${index === 0 ? "disabled" : ""}>${t("Pichli")}</button>
        ${mine
          ? `<button class="btn btn-primary grow" data-story-new>${t("Nayi story lagao")}</button>`
          : `<input class="input grow" data-story-reply placeholder="${esc(t("{name} ko reply bhejo…", { name: author?.name?.split(" ")[0] || t("Dost") }))}" style="border-radius:999px" />
             <button class="send-btn" data-story-send aria-label="${esc(t("Reply bhejo"))}">${icon("send")}</button>`}
        <button class="btn btn-ghost" data-story-next>${index === list.length - 1 ? t("Khatm") : t("Agli")}</button>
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
      if (await confirmModal(t("Story delete karo?"), t("Ye story abhi hat jayegi."), t("Delete karo"))) {
        try {
          await deleteDoc(doc(db, "stories", s.id));
          toast(t("Story delete ho gayi."));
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
        <div class="modal-title">${t("Story kisne dekhi ({count})", { count: viewers.length })}</div>
        ${viewers.length ? viewers.map((p) => `
          <div class="row" style="padding:8px 0">${avatarHTML(p, "sm")}
            <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span></div>`).join("")
          : `<div class="empty">${t("Abhi kisi ne nahi dekhi.")}</div>`}
        <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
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
        toast(t("Reply bhej diya. Chat me jaakar baat jaari rakho."));
        closeViewer();
        state.openChat(convId);
      } catch (err) { toast(friendlyError(err), true); sendBtn.disabled = false; }
    };
  };
  closeViewer = () => { clearTimeout(timer); layerClose(); };
  draw();
}

// ---------- Feed ----------

let composerFile = null;
// Is post ki visibility: default user ki profile privacy choice se
// aata hai (profile public -> post public, private -> sirf dost).
// Composer me har post ke liye alag se badal sakte ho.
let composerVisibility = "friends";
const defaultPostVisibility = () =>
  getSettings().privacy?.profileVisibility === "public" ? "public" : "friends";

export function feedComposerHTML() {
  composerVisibility = defaultPostVisibility();
  return `
  <div class="card composer">
    <div class="row" style="align-items:flex-start">
      ${avatarHTML(state.profile, "sm")}
      <textarea class="input grow" data-post-text maxlength="1000"
        placeholder="${esc(t("Doston ke saath kuch share karo, {name}…", { name: state.profile.name.split(" ")[0] }))}"></textarea>
    </div>
    <div data-post-preview></div>
    <div class="composer-actions">
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">${icon("image")} ${t("Photo")}
        <input type="file" accept="image/*" data-post-file class="hidden" /></label>
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">${icon("video")} ${t("Video")}
        <input type="file" accept="video/*" data-post-file class="hidden" /></label>
      <span class="grow"></span>
      <span class="muted small" data-post-status aria-live="polite"></span>
      <button class="btn btn-primary btn-sm" data-post-submit>${t("Post karo")}</button>
    </div>
    <div class="visibility-picker" role="group" aria-label="${esc(t("Post kaun dekh sakta hai?"))}">
      <button type="button" data-post-vis="public" class="${composerVisibility === "public" ? "on" : ""}" aria-pressed="${composerVisibility === "public"}">${icon("globe")} ${t("Public")}</button>
      <button type="button" data-post-vis="friends" class="${composerVisibility === "friends" ? "on" : ""}" aria-pressed="${composerVisibility === "friends"}">${icon("lock")} ${t("Sirf dost")}</button>
    </div>
    <p class="muted small" style="margin-top:8px" data-post-vis-note>${composerVisibility === "public"
      ? t("Ye post YARI ke sab logged-in users ko dikhegi.")
      : t("Post sirf aapke doston ko dikhegi.")}${isMediaConfigured ? " " + t("Photo/video original quality me jayega.") : ""}</p>
    ${isMediaConfigured ? "" : `<div class="form-error" style="margin-top:8px">${esc(MEDIA_PENDING_MSG)}</div>`}
  </div>`;
}

export function bindFeedComposer(root) {
  composerFile = null;
  composerVisibility = defaultPostVisibility();
  $$("[data-post-vis]", root).forEach((b) => b.onclick = () => {
    composerVisibility = b.dataset.postVis;
    $$("[data-post-vis]", root).forEach((x) => {
      const on = x.dataset.postVis === composerVisibility;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", String(on));
    });
    const note = $("[data-post-vis-note]", root);
    if (note) note.textContent = (composerVisibility === "public"
      ? t("Ye post YARI ke sab logged-in users ko dikhegi.")
      : t("Post sirf aapke doston ko dikhegi."))
      + (isMediaConfigured ? " " + t("Photo/video original quality me jayega.") : "");
  });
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
            : `<img src="${url}" alt="${esc(t("Preview"))}" />`}
          <button class="media-remove" data-post-remove aria-label="${esc(t("Hatao"))}">×</button>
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
    if (!text && !composerFile) { toast(t("Kuch likho ya photo/video choose karo."), true); return; }
    submit.disabled = true;
    try {
      let mediaUrl = "", mediaType = "text", up = null;
      if (composerFile) {
        mediaType = validateFile(composerFile);
        status.textContent = t("Original upload ho raha hai… {pct}%", { pct: 0 });
        up = await uploadMedia(composerFile, {
          kind: mediaType, folder: "yari/posts",
          onProgress: (pct) => { status.textContent = t("Original upload ho raha hai… {pct}%", { pct }); },
        });
        mediaUrl = up.url;
      }
      await addDoc(collection(db, "posts"), {
        authorId: state.user.uid, text, mediaUrl, mediaType,
        mediaPublicId: up?.publicId || "",
        fileName: up?.fileName || "", fileSize: up?.bytes || 0,
        audience: audience(), visibility: composerVisibility,
        likes: [], commentCount: 0,
        createdAt: serverTimestamp(),
      });
      toast(composerVisibility === "public"
        ? t("Post ho gayi! Sabko dikhegi.")
        : t("Post ho gayi! Doston ko dikhegi."));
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
    ? `<img class="post-media" src="${esc(previewUrl(post.mediaUrl, 900))}" alt="${esc(t("Post photo"))}" loading="lazy" data-post-media="${esc(post.id)}" style="cursor:pointer" />`
    : post.mediaType === "video" && post.mediaUrl
      ? `<video class="post-media" src="${esc(post.mediaUrl)}" poster="${esc(videoPosterUrl(post.mediaUrl))}" controls playsinline preload="metadata"></video>`
      : "";
  const downloadBtn = post.mediaUrl
    ? `<a class="orig-download" href="${esc(originalDownloadUrl(post.mediaUrl, post.fileName))}"
         target="_blank" rel="noopener" download>${icon("download")}
         ${t("Original download karo")}${post.fileSize ? ` (${esc(fmtSize(post.fileSize))})` : ""}</a>`
    : "";
  return `
  <article class="card post" data-post="${esc(post.id)}">
    <div class="post-head">
      <button data-author="${esc(post.authorId)}">${avatarHTML(author, "sm")}</button>
      <div class="grow">
        <b>${esc(mine ? t("Aap") : author?.name || t("Dost"))}</b>
        <div class="muted small">@${esc(author?.username || "")} · ${esc(fmtAgo(post.createdAt))}
          · <span class="vis-tag">${isPublicPost(post) ? `${icon("globe")} ${t("Public")}` : `${icon("lock")} ${t("Sirf dost")}`}</span></div>
      </div>
      ${mine || state.isAdmin ? `<button class="icon-btn" data-post-delete="${esc(post.id)}" aria-label="${esc(t("Post delete karo"))}">${icon("trash")}</button>` : ""}
      ${!mine ? `<button class="icon-btn" data-post-report="${esc(post.id)}" aria-label="${esc(t("Post report karo"))}">${icon("flag")}</button>` : ""}
    </div>
    ${post.text ? `<div class="post-text">${esc(post.text)}</div>` : ""}
    ${media}
    ${downloadBtn}
    <div class="post-actions">
      <button data-post-like="${esc(post.id)}" class="${liked ? "liked" : ""}">
        ${icon("heart")} ${(post.likes || []).length || ""} ${t("Pasand")}</button>
      <button data-post-comments="${esc(post.id)}">
        ${icon("comment")} ${post.commentCount || ""} ${t("Comment")}</button>
      <button data-post-share="${esc(post.id)}">${icon("share")} ${t("Dost ko bhejo")}</button>
    </div>
    <div data-comments-holder="${esc(post.id)}" class="hidden"></div>
  </article>`;
}

export function feedHTML() {
  if (!state.posts.length) {
    return `<div class="empty"><b>${t("Feed khaali hai.")}</b><br>${t("Pehli post aap karo, ya doston ko YARI par bulao taaki unki posts yahan dikhein.")}<br><button class="btn btn-ghost btn-sm" data-qa="friends" style="margin-top:12px">${t("Dost dhundho")}</button></div>`;
  }
  return state.posts.map(postHTML).join("");
}

const commentUnsubs = new Map();

export function bindFeed(root) {
  $$("[data-author]", root).forEach((b) => b.onclick = () => openUserProfile(b.dataset.author));
  $$("[data-post-media]", root).forEach((img) => {
    img.onclick = () => {
      const post = state.posts.find((p) => p.id === img.dataset.postMedia);
      if (post) openMediaViewer(post.mediaUrl, "photo", t("{name} ki post", { name: userName(post.authorId) }), post.fileName);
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
    if (!(await confirmModal(t("Post delete karo?"), t("Ye post doston ko bhi nahi dikhegi."), t("Delete karo")))) return;
    try {
      await deleteDoc(doc(db, "posts", b.dataset.postDelete));
      toast(t("Post delete ho gayi."));
    } catch (err) { toast(friendlyError(err), true); }
  });
  $$("[data-post-report]", root).forEach((b) => b.onclick = () => {
    const post = state.posts.find((p) => p.id === b.dataset.postReport);
    if (post) openReportModal({
      targetType: "post", targetId: post.id,
      targetAuthorId: post.authorId,
      preview: post.text || `${post.mediaType} post`,
    });
  });
  $$("[data-post-share]", root).forEach((b) => b.onclick = () => {
    const post = state.posts.find((p) => p.id === b.dataset.postShare);
    if (post) openSharePost(post);
  });
  $$("[data-post-comments]", root).forEach((b) => b.onclick = () => toggleComments(b.dataset.postComments, root));
}

function openSharePost(post) {
  const friendProfiles = [...state.friends].map((uid) => state.users.get(uid)).filter(Boolean);
  if (!friendProfiles.length) { toast(t("Share karne ke liye pehle dost banao."), true); return; }
  const { root, close } = openModal(`
    <div class="modal-title">${t("Kis dost ko bhejun?")}</div>
    <div class="list">
      ${friendProfiles.map((p) => `
        <button class="list-row" data-share-to="${esc(p.uid)}">
          ${avatarHTML(p, "sm")}
          <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
          <span class="muted">${t("Bhejo")}</span>
        </button>`).join("")}
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Cancel")}</button>`);
  $$("[data-share-to]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      const convId = await ensureDM(b.dataset.shareTo);
      const conv = state.conversations.find((c) => c.id === convId) ||
        { id: convId, type: "dm", members: [state.user.uid, b.dataset.shareTo], mutedBy: [] };
      const label = `Post share ki (${userName(post.authorId)}): ${post.text || ""}`.trim();
      if (post.mediaUrl && (post.mediaType === "photo" || post.mediaType === "video")) {
        await sendMessage(conv, {
          text: label, type: post.mediaType, mediaUrl: post.mediaUrl,
          mediaPublicId: post.mediaPublicId || "",
          fileName: post.fileName || "", fileSize: post.fileSize || 0,
        });
      } else {
        await sendMessage(conv, { text: label });
      }
      toast(t("Post dost ko bhej di."));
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
    <div class="comments" data-comments-list><div class="muted small">${t("Comments load ho rahe hain…")}</div></div>
    <form class="comment-form" data-comment-form>
      ${avatarHTML(state.profile, "sm")}
      <input class="input grow" data-comment-input maxlength="500" placeholder="${esc(t("Comment likho…"))}" />
      <button class="btn btn-primary btn-sm" type="submit">${t("Bhejo")}</button>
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
          <b>${esc(c.authorId === state.user.uid ? t("Aap") : author?.name || t("Dost"))}</b>
          <span class="muted small"> · ${esc(fmtAgo(c.createdAt))}</span>
          <div>${esc(c.text)}</div>
          <div style="margin-top:4px;display:flex;gap:12px">
            ${!isReply ? `<button class="muted small" data-reply-to="${esc(c.id)}"><b>${t("Reply")}</b></button>` : ""}
            ${c.authorId === state.user.uid ? `<button class="muted small" data-comment-delete="${esc(c.id)}"><b>${t("Delete")}</b></button>` : ""}
          </div>
        </div>
      </div>`;
    };
    listEl.innerHTML = tops.length
      ? tops.map((c) => commentRow(c) + repliesOf(c.id).map((r) => commentRow(r, true)).join("")).join("")
      : `<div class="muted small">${t("Abhi koi comment nahi. Pehla comment aap karo!")}</div>`;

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
      input.placeholder = t("{name} ko reply…", { name: userName(parent?.authorId) });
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
    input.placeholder = t("Comment likho…");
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
  const greet = hour < 12 ? t("Suprabhat") : hour < 17 ? t("Namaste") : t("Shubh sandhya");

  el.innerHTML = `
    <div class="greeting">${greet}, ${esc(state.profile.name.split(" ")[0])}</div>
    <p class="muted" style="margin-bottom:14px">
      ${esc(unreadTotal ? t("{count} naye message aapka intezaar kar rahe hain.", { count: unreadTotal }) : t("Doston ke saath judne ka sahi time hai."))}
    </p>
    ${storiesRowHTML()}
    <div class="quick-actions">
      <button data-qa="chats">${icon("chat")} ${t("Chat")}</button>
      <button data-qa="friends">${icon("users")} ${t("Dost dhundho")}</button>
      <button data-qa="groups">${icon("group")} ${t("Group")}</button>
      <button data-qa="story">${icon("plus")} ${t("Story")}</button>
    </div>
    ${onlineFriends.length ? `
      <div class="section-title">${t("Online dost ({count})", { count: onlineFriends.length })}</div>
      <div class="stories-row">
        ${onlineFriends.map((p) => `
          <button class="story-item" data-online-friend="${esc(p.uid)}">
            <span class="avatar-wrap">${avatarHTML(p)}<span class="online-dot"></span></span>
            <span class="ellipsis" style="max-width:68px">${esc(p.name.split(" ")[0])}</span>
          </button>`).join("")}
      </div>` : ""}
    ${recent.length ? `
      <div class="section-title">${t("Haal ki chats")}</div>
      <div class="list">
        ${recent.map((c) => `
          <button class="list-row" data-open-chat="${esc(c.id)}">
            ${c.type === "group"
              ? (c.photoURL ? `<img class="avatar" src="${esc(c.photoURL)}" alt="" />` : `<div class="avatar">${esc((c.name || "G")[0].toUpperCase())}</div>`)
              : avatarHTML(state.users.get(c.members.find((m) => m !== me)))}
            <span class="grow">
              <span class="list-name ellipsis" style="display:block">${esc(convTitle(c))}</span>
              <span class="list-sub ellipsis" style="display:block">${esc(c.lastMessage || t("Chat shuru karo"))}</span>
            </span>
            ${(c.unread?.[me] || 0) ? `<span class="unread-pill">${c.unread[me]}</span>` : `<span class="time-label">${esc(fmtTime(c.lastMessageAt))}</span>`}
          </button>`).join("")}
      </div>` : ""}
    <div class="section-title">${t("Feed")}</div>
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
