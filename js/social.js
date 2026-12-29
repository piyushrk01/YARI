// YARI — home dashboard, friends-only feed (post/like/comment/share),
// 24-hour stories (viewers, reply, delete).

import {
  db, collection, doc, updateDoc, deleteDoc, query, orderBy,
  limitToLast, endBefore, onSnapshot, serverTimestamp, Timestamp, arrayUnion, arrayRemove,
  getDoc, getDocs, getCountFromServer, writeBatch, where, limit, increment,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, groupAvatarHTML, isOnline, fmtAgo, fmtTime, userName,
  toast, notify, openModal, confirmModal, openMediaViewer, friendlyError,
  icon, toMillis, openReportModal, fmtSize, fmtDuration, isPublicPost, registerModalLayer,
  canDownloadMedia, nameHTML, verifiedBadge, bindAutoGrow, fitAutoGrow,
  normalizePost, postPhotos,
} from "./core.js";
import {
  getSettings, updateSettings,
  normalizeStoryVisibility, normalizeStoryDownload, normalizePostDownload,
} from "./settings.js";
import {
  uploadMedia, validateFile, mediaKind, previewUrl, videoPosterUrl,
  videoPreviewUrl, STORY_LIMITS,
  originalDownloadUrl, isMediaConfigured, MEDIA_PENDING_MSG,
} from "./media.js";
import {
  ensureDM, sendMessage, convTitleHTML, fmtExactDateTime,
  localizedLastMessage, isBlockedDM,
} from "./chat.js";
import { openUserProfile } from "./friends.js";
import { savePrivateState, privateStateRef } from "./private-state.js";
import { t } from "./i18n.js";
import {
  bindMentionInput, resolveMentions, notifyMentions, richTextHTML,
} from "./mentions.js";

const blockedIds = () => new Set(state.profile?.blocked || []);
// Nayi post/story ki audience me block kiye log kabhi nahi.
const audience = () => [state.user.uid,
  ...[...state.friends].filter((uid) => !blockedIds().has(uid))];
// v3.0.0: app khulte hi story/post lagao to dost-list listener ka
// pehla snapshot aaya hi nahi hota tha — audience me sirf khud
// reh jata tha aur doston ko story/post dikhti hi nahi thi.
// Create se pehle dost list server se taaza le lo (ek chhoti query).
async function freshAudience() {
  try {
    const snap = await getDocs(query(collection(db, "friendships"),
      where("users", "array-contains", state.user.uid), limit(500)));
    const friends = new Set(snap.docs
      .flatMap((d) => (Array.isArray(d.data().users) ? d.data().users : []))
      .filter((u) => u !== state.user.uid));
    if (friends.size || state.friends.size) {
      state.friends = friends.size ? friends : state.friends;
    }
  } catch (_) { /* listener wali list se kaam chalao */ }
  return audience();
}
// Purani audience me ex-friend/blocked reh gaya ho to client par
// saaf: blocked author ki cheez nahi dikhegi, aur friends-only
// post/story sirf tab jab author ab bhi dost ho (ya khud ho).
const audienceStillValid = (item) => {
  const me = state.user?.uid;
  if (!item || item.authorId === me) return true;
  if (blockedIds().has(item.authorId)) return false;
  if (item.visibility === "public") return true;
  return state.friends.has(item.authorId);
};

// ---------- Stories ----------
// Story 24 ghante rehti hai, phir database (Firestore) se khud
// delete ho jati hai (neeche sweepExpiredStories). Photo story
// 7 second dikhti hai, video story max 10 second ki hoti hai.
// Long-press (dabaye rakho) par story ruk jati hai, chhodne par
// wahi se aage chalti hai. Tap left/right = pichli/agli story.

const DAY_MS = 24 * 3600 * 1000;
const STORY_IMAGE_MS = 7000;
const STORY_TEXT_MS = 5000;
const STORY_VIDEO_MAX_MS = 15 * 1000; // sabke liye story video max 15s

// Story kab khatm hogi: expiresAt field se, purani stories me
// createdAt + 24 ghante. Dono na hon (server time abhi aaya nahi)
// to 0 = abhi khatm nahi maano.
export function storyExpiresMs(s) {
  const exp = toMillis(s?.expiresAt);
  if (exp) return exp;
  const created = toMillis(s?.createdAt);
  return created ? created + DAY_MS : 0;
}
export const isStoryExpired = (s, now = Date.now()) => {
  const exp = storyExpiresMs(s);
  return exp > 0 && exp <= now;
};

// Story kaun dekh sakta hai (doc ka visibility field; purani
// stories me field nahi = sirf dost, purana behaviour).
export const storyVisibilityOf = (s) => normalizeStoryVisibility(s?.visibility);
// Original download kaun kar sakta hai (purani = sirf dost).
export const storyDownloadOf = (s) => normalizeStoryDownload(s?.download);

export function canViewStory(s) {
  if (!s) return false;
  const me = state.user?.uid;
  // Admin ko normal UI me khaas chhoot nahi (pehchan chhupi rahe);
  // admin sab stories Admin Panel se dekhta/download karta hai.
  if (s.authorId === me) return true;
  if (!audienceStillValid(s)) return false;
  const vis = storyVisibilityOf(s);
  if (vis === "public") return true;
  if (vis === "private") return false;
  return (s.audience || []).includes(me);
}

// Download button dikhe ya nahi. Ye app-level rok hai: media ka
// direct Cloudinary link jiske paas ho wo file khol sakta hai
// (README me saaf likha hai) — isliye "koi bhi nahi" ka matlab hai
// app me download ka raasta nahi dikhega.
export function canDownloadStory(s) {
  return canDownloadMedia(s, { allowStoryVideo: true });
}

// Post ki photo/video original download kaun kar sakta hai (doc ka
// download field; purani post me field nahi = sirf dost). Sirf author
// hamesha download kar sakta hai; admin panel se download karta hai.
export const postDownloadOf = (p) => normalizePostDownload(p?.download);
export function canDownloadPost(p) {
  return canDownloadMedia(p);
}

export function activeStories() {
  return state.stories.filter((s) => !isStoryExpired(s) && canViewStory(s));
}

// 24 ghante purani stories ko Firestore se delete karo (database
// khaali rahe, backend halka rahe). App load / story list
// aane par ye sweep chalta hai: jo expired story mujhe dikh rahi
// hai (meri ya audience wali) use delete karne ki koshish hoti
// hai — rules expired story ko koi bhi signed-in user delete
// karne dete hain. Ek session me ek story par ek hi koshish
// (rules purane hon to baar-baar fail write na ho; agle app load
// par phir koshish hogi). Cloudinary ki media file unsigned
// upload se delete nahi hoti — doc delete hote hi link app me
// kahin nahi dikhta (README dekho).
const sweepAttempted = new Set();
export function sweepExpiredStories(list) {
  if (!Array.isArray(list)) return [];
  const now = Date.now();
  const active = [];
  let budget = 50;
  for (const s of list) {
    if (!isStoryExpired(s, now)) { active.push(s); continue; }
    if (s.id && budget > 0 && !sweepAttempted.has(s.id)) {
      sweepAttempted.add(s.id);
      budget--;
      deleteDoc(doc(db, "stories", s.id)).catch(() => {});
    }
  }
  return active;
}

// v3.0.6 audience heal: story lagte samay dost-list aadhi mili
// ho to audience me dost chhoot jata tha aur use story kabhi
// dikhti hi nahi thi. Author ke app khulte hi apni chal rahi
// friends/public story ki audience taaza dost-list se bhar do
// (private kabhi nahi). Ek session me ek story ek baar.
const healAttempted = new Set();
export function healOwnStoryAudience(list) {
  const me = state.user?.uid;
  if (!me || !state.friends.size || !Array.isArray(list)) return;
  const want = audience();
  for (const s of list) {
    if (s.authorId !== me || isStoryExpired(s)) continue;
    if (storyVisibilityOf(s) === "private") continue;
    if (healAttempted.has(s.id)) continue;
    const have = new Set(s.audience || []);
    if (want.every((u) => have.has(u))) continue;
    healAttempted.add(s.id);
    updateDoc(doc(db, "stories", s.id), { audience: want })
      .catch(() => {});
  }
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
    <div class="story-item-wrap">
      <button class="story-item" ${myStories.length ? `data-story-open="${esc(me)}" data-my-story="1"` : "data-story-add"}>
        <span class="story-ring story-add ${myStories.length ? "" : "seen"}">
          ${avatarHTML(state.profile)}
        </span>
        <span>${myStories.length ? t("Meri story") : t("Story lagao")}</span>
      </button>
      <button class="story-plus-btn" data-story-add aria-label="${esc(t("Nayi story lagao"))}">+</button>
    </div>`;
  const others = [...byAuthor.entries()].filter(([uid]) => uid !== me);
  // Order: pehle unseen, phir seen; unseen ke andar featured,
  // phir taaza. Pehle featured seen story bhi unseen se aage
  // aa jati thi.
  const unseenOf = (list) => list.some((x) => !(x.viewers || []).includes(me)) ? 1 : 0;
  others.sort((a, b) =>
    (unseenOf(b[1]) - unseenOf(a[1]))
    || ((b[1].some((x) => x.featured) ? 1 : 0) - (a[1].some((x) => x.featured) ? 1 : 0))
    || toMillis(b[1].at(-1).createdAt) - toMillis(a[1].at(-1).createdAt));
  for (const [uid, list] of others) {
    const p = state.users.get(uid);
    const seen = list.every((s) => (s.viewers || []).includes(me));
    html += `
    <button class="story-item" data-story-open="${esc(uid)}">
      <span class="story-ring ${seen ? "seen" : ""}">${avatarHTML(p)}</span>
      <span class="ellipsis" style="max-width:68px">${esc((p?.name || t("Dost")).split(" ")[0])}</span>
    </button>`;
  }
  return `<div class="stories-row">${html}</div>`;
}

// Story fast load (v1.9.0): photo 720px preview (1080 nahi — phone
// par utna hi saaf, file aadhi), usse pehle 160px blurred preview
// turant, agli story pehle se preload, aur ring dikhte hi khaali
// samay (idle) me pehli unseen stories peeche se taiyaar. SW media
// cache wahi URL rakhta hai, isliye dobara kholne par turant aati hai.
const storyPhotoUrl = (s) => previewUrl(s.mediaUrl, 720);
const storyBlurUrl = (s) => previewUrl(s.mediaUrl, 160);
const preloadedStoryUrls = new Set();
function preloadStory(s) {
  if (!s?.mediaUrl) return;
  const url = s.mediaType === "photo" ? storyPhotoUrl(s)
    : s.mediaType === "video" ? videoPosterUrl(s.mediaUrl) : "";
  if (!url || preloadedStoryUrls.has(url)) return;
  preloadedStoryUrls.add(url);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  if (s.mediaType === "photo") {
    const blur = new Image();
    blur.src = storyBlurUrl(s);
  }
}
function preloadFirstStories() {
  const me = state.user?.uid;
  let budget = 6; // data ka dhyan: ek baar me 6 hi
  for (const [uid, list] of storiesByAuthor()) {
    if (budget <= 0) break;
    const first = list.find((x) => uid === me || !(x.viewers || []).includes(me)) || list[0];
    if (first) { preloadStory(first); budget--; }
  }
}

export function bindStories(root) {
  $$("[data-story-add]", root).forEach((b) => b.onclick = openStoryComposer);
  $$("[data-story-open]", root).forEach((b) => {
    b.onclick = () => openStoryViewer(b.dataset.storyOpen);
    // Ungli lagte hi (click se pehle) us dost ki pehli story
    // preload shuru — khulte-khulte photo taiyaar.
    const warm = () => {
      const list = storiesByAuthor().get(b.dataset.storyOpen) || [];
      preloadStory(list[0]);
      preloadStory(list[1]);
    };
    b.addEventListener("pointerdown", warm, { passive: true });
    b.addEventListener("touchstart", warm, { passive: true });
  });
  // Ring screen par aate hi idle samay me preload — app slow nahi
  // hoga, story tap par turant khulegi.
  if ("requestIdleCallback" in window) {
    requestIdleCallback(preloadFirstStories, { timeout: 2500 });
  } else {
    setTimeout(preloadFirstStories, 600);
  }
}

// Video file ki lambai (second) browser se naapo. Naap na ho paye
// (ajeeb format) to 0 — tab size limit hi rokegi, upload ke baad
// Cloudinary duration doc me save ho jata hai.
function probeVideoSeconds(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    let done = false;
    const finish = (sec) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(sec) && sec > 0 ? sec : 0);
    };
    v.preload = "metadata";
    v.onloadedmetadata = () => finish(v.duration);
    v.onerror = () => finish(0);
    setTimeout(() => finish(0), 8000);
    v.src = url;
  });
}

// Story file ki jaanch: sirf photo/video, story wali size limit,
// video max 10 second (lambi video reject — trim ka jhootha
// vaada nahi, saaf message ki chhoti trim karke bhejo).
async function checkStoryFile(file) {
  const kind = validateFile(file, undefined, { allowStoryVideo: true });
  if (!["photo", "video"].includes(kind)) {
    throw new Error(t("Story me sirf photo ya video chalega."));
  }
  const limit = STORY_LIMITS[kind];
  if (kind === "video" ? file.size >= limit : file.size > limit) {
    throw new Error(t("Story ke liye {label} max {limit} ki ho sakti hai, ye {size} ki hai.", {
      label: t(kind === "video" ? "Video" : "Photo"),
      limit: fmtSize(limit), size: fmtSize(file.size),
    }));
  }
  let duration = 0;
  if (kind === "video") {
    duration = await probeVideoSeconds(file);
    if (duration > STORY_LIMITS.videoSeconds + 0.05) {
      throw new Error(t("Story video zyada se zyada 15 second ka ho sakta hai. Ye {seconds} second ka hai — chhota trim karke bhejo.", {
        seconds: Math.ceil(duration),
      }));
    }
  }
  return { kind, duration };
}
export function storyVisibilityLabel(vis) {
  return vis === "public" ? t("Koi bhi (public)")
    : vis === "private" ? t("Sirf main (private)") : t("Sirf dost");
}
export function storyDownloadLabel(dl) {
  return dl === "public" ? t("Koi bhi")
    : dl === "none" ? t("Koi bhi nahi") : t("Sirf dost");
}
export const postDownloadLabel = storyDownloadLabel;

export function openStoryComposer() {
  const privacy = getSettings().privacy || {};
  const vis = normalizeStoryVisibility(privacy.storyVisibility);
  const dl = normalizeStoryDownload(privacy.storyDownload);
  // Sabke liye story 24 ghante; video max 15 second.
  const expiryHours = 24;
  
  const { root, close } = openModal(`
    <div class="modal-title">${t("Story lagao")} <span class="muted small">(${esc(t("{count} ghante rahegi", { count: expiryHours }))})</span></div>
    <div class="field"><label for="s-text">${t("Text story")}</label>
      <textarea class="input" id="s-text" data-s-text maxlength="200" placeholder="${esc(t("Kya chal raha hai?"))}"></textarea></div>
    <div class="field"><span class="field-label">${t("Ya photo/video choose karo")}</span>
      <label class="file-picker story-file-picker" data-s-picker>
        <input class="file-picker-input story-file-input" type="file" accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm,video/3gpp" data-s-file />
        <span class="file-picker-icon story-file-picker-icon">${icon("image")}</span>
        <span class="file-picker-text story-file-picker-text">
          <b data-s-picker-title>${t("Photo/video choose karo")}</b>
          <span class="muted small" data-s-picker-name>${esc(t("Photo max 15 MB. Video max 15 second aur 100 MB se kam."))}</span>
        </span>
      </label>
      <div class="story-file-preview hidden" data-s-preview></div>
      <div class="hint">${esc(t("Story {count} ghante baad khud delete ho jayegi.", { count: expiryHours }))}</div></div>
    <div class="field"><label for="s-caption">${t("Caption (photo/video ke saath)")}</label>
      <input class="input" id="s-caption" data-s-caption maxlength="120" placeholder="${esc(t("Caption likho (optional)"))}" /></div>
    <p class="muted small" style="line-height:1.55;margin-bottom:12px">
      ${esc(t("Dekh sakte hain: {vis} · Download: {dl}. Ye Settings → Privacy se badal sakte ho.", {
        vis: storyVisibilityLabel(vis), dl: storyDownloadLabel(dl),
      }))}</p>
    <div data-s-error></div>
    <button class="btn btn-primary btn-block" data-s-post disabled>${t("Story lagao")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  const fileInput = $("[data-s-file]", root);
  const errBox = $("[data-s-error]", root);
  const postBtn = $("[data-s-post]", root);
  const textEl = $("[data-s-text]", root);
  const capEl = $("[data-s-caption]", root);
  const previewEl = $("[data-s-preview]", root);
  const storyAllowed = () => vis === "private" ? [state.user.uid]
    : vis === "public" ? null : audience();
  bindMentionInput(textEl, { allowedUids: storyAllowed });
  bindMentionInput(capEl, { allowedUids: storyAllowed });
  let previewUrl = "";
  let posting = false;
  const hasContent = () => !!(textEl.value.trim()
    || capEl.value.trim() || fileInput.files[0]);
  const syncPostBtn = () => { postBtn.disabled = posting || !hasContent(); };
  const clearPreview = () => {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ""; }
    previewEl.innerHTML = "";
    previewEl.classList.add("hidden");
    $("[data-s-picker-name]", root).textContent =
      t("Photo max 15 MB. Video max 15 second aur 100 MB se kam.");
    $("[data-s-picker]", root).classList.remove("has-file");
  };
  textEl.addEventListener("input", syncPostBtn);
  capEl.addEventListener("input", syncPostBtn);
  syncPostBtn();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    errBox.innerHTML = "";
    clearPreview();
    syncPostBtn();
    if (!file) return;
    try {
      await checkStoryFile(file);
    } catch (err) {
      // Galat file par text/caption jaisa tha waisa rahe — kuch
      // idhar-udhar nahi hota, drop nahi hota.
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      fileInput.value = "";
      syncPostBtn();
      return;
    }
    // Text likha tha aur caption khaali hai to text caption me
    // le jao (saaf bata kar); dono bhare hon to dono rehte hain
    // aur post par dono jud kar jayenge.
    if (textEl.value.trim() && !capEl.value.trim()) {
      capEl.value = textEl.value.trim().slice(0, 120);
      textEl.value = "";
      toast(t("Aapka text caption me daal diya hai."));
    }
    previewUrl = URL.createObjectURL(file);
    const isVideo = mediaKind(file) === "video";
    previewEl.innerHTML = `
      ${isVideo
        ? `<video class="story-file-preview-media" src="${previewUrl}" controls muted playsinline preload="metadata"></video>`
        : `<img class="story-file-preview-media" src="${previewUrl}" alt="${esc(t("Preview"))}" />`}
      <button type="button" class="story-file-remove" data-s-remove
        aria-label="${esc(t("Hatao"))}">×</button>`;
    previewEl.classList.remove("hidden");
    $("[data-s-picker]", root).classList.add("has-file");
    $("[data-s-picker-name]", root).textContent =
      `${file.name} · ${fmtSize(file.size)}`;
    $("[data-s-remove]", previewEl).onclick = () => {
      fileInput.value = "";
      clearPreview();
      syncPostBtn();
    };
    syncPostBtn();
  };
  postBtn.onclick = async () => {
    const text = textEl.value.trim();
    const file = fileInput.files[0];
    const caption = capEl.value.trim();
    if (!text && !file && !caption) {
      errBox.innerHTML = `<div class="form-error">${t("Text likho ya photo/video choose karo.")}</div>`;
      syncPostBtn();
      return;
    }
    posting = true;
    syncPostBtn();
    postBtn.textContent = t("Story lag rahi hai…");
    try {
      let mediaUrl = "", mediaType = "text", up = null, duration = 0;
      if (file) {
        const checked = await checkStoryFile(file);
        mediaType = checked.kind;
        duration = checked.duration;
        up = await uploadMedia(file, { kind: mediaType, folder: "yari/stories", allowStoryVideo: true });
        mediaUrl = up.url;
        if (!duration && up.duration) duration = up.duration;
        if (mediaType === "video"
            && (!duration || duration > STORY_LIMITS.videoSeconds + 0.05)) {
          throw new Error(t("Story video zyada se zyada 15 second ka ho sakta hai."));
        }
      }
      // Caption aur text dono hon to dono jayenge (nayi line se
      // jude) — ek chup-chaap drop nahi hoga. Rules text max 500.
      const storyText = (file
        ? [caption, text].filter(Boolean).join("\n")
        : (text || caption)).slice(0, 500);
      // Story + rate-limit nishan ek batch me (v2.3.0 rules:
      // 20 second me ek story; rlStoryAt usi batch me chahiye).
      const storyAudience = vis === "private" ? [state.user.uid]
        : await freshAudience();
      const mentions = resolveMentions(storyText,
        vis === "private" ? [state.user.uid]
          : vis === "public" ? null : storyAudience);
      const storyRef = doc(collection(db, "stories"));
      const storyBatch = writeBatch(db);
      storyBatch.set(storyRef, {
        authorId: state.user.uid,
        text: storyText, mentions,
        mediaUrl, mediaType,
        mediaPublicId: up?.publicId || "",
        fileName: up?.fileName || "", fileSize: up?.bytes || 0,
        duration: Math.round(duration * 10) / 10,
        visibility: vis, download: dl,
        audience: storyAudience,
        viewers: [],
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + DAY_MS),
      });
      storyBatch.set(privateStateRef(state.user.uid),
        { rlStoryAt: serverTimestamp() }, { merge: true });
      await storyBatch.commit();
      await notifyMentions(mentions, "story", [storyRef.id], storyText);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      close();
      toast(t("Story lag gayi! {count} ghante me khud hat jayegi.", { count: expiryHours }));
      state.refresh();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      posting = false;
      postBtn.textContent = t("Story lagao");
      syncPostBtn();
    }
  };
}

function openStoryViewer(authorId) {
  const list = storiesByAuthor().get(authorId) || [];
  if (!list.length) { openStoryComposer(); return; }
  const author = state.users.get(authorId);
  const mine = authorId === state.user.uid;
  // Pehli unseen story se shuru — seen wali dobara ghumana nahi.
  let index = mine ? 0 : Math.max(0,
    list.findIndex((s) => !(s.viewers || []).includes(state.user.uid)));
  let closed = false;
  let cleanup = () => {};
  const root = $("#modal-root");
  // Story viewer bhi ek back-layer hai: back dabane par story band,
  // app nahi.
  const layerClose = registerModalLayer(() => {
    closed = true;
    cleanup();
    root.innerHTML = "";
  });
  const closeViewer = () => {
    if (closed) return;
    closed = true;
    cleanup();
    layerClose();
  };

  const draw = () => {
    cleanup();
    cleanup = () => {};
    const s = list[index];
    if (!s) { closeViewer(); return; }
    if (isStoryExpired(s) || !canViewStory(s)) { index++; draw(); return; }
    // Accidental tap par seen na lage: 900ms ruk kar dekho tabhi
    // viewer mark ho. Turant band/agla kar diya to timer cancel
    // (cleanup me clearTimeout hai).
    let seenTimer = 0;
    if (!mine && !(s.viewers || []).includes(state.user.uid)) {
      seenTimer = setTimeout(() => {
        if (closed || document.visibilityState !== "visible") return;
        updateDoc(doc(db, "stories", s.id), { viewers: arrayUnion(state.user.uid) }).catch(() => {});
        s.viewers = [...(s.viewers || []), state.user.uid];
      }, 900);
    }
    // Agli story peeche se taiyaar rakho — next tap par intezaar nahi.
    preloadStory(list[index + 1]);
    const media = s.mediaType === "photo"
      ? `<div class="story-media-wrap">
           <img class="story-blur" src="${esc(storyBlurUrl(s))}" alt="" aria-hidden="true" draggable="false" />
           <img class="story-main" src="${esc(storyPhotoUrl(s))}" alt="${esc(t("Story"))}" draggable="false" fetchpriority="high" decoding="async" />
         </div>`
      : s.mediaType === "video"
        ? `<video class="story-video" src="${esc(videoPreviewUrl(s.mediaUrl))}" playsinline preload="auto"></video>`
        : `<div class="story-text-big">${richTextHTML(s.text, s.mentions)}</div>`;
    const showDownload = canDownloadStory(s);
    root.innerHTML = `
    <div class="viewer story-viewer">
      <div class="story-progress" aria-hidden="true">
        ${list.map((_, i) => `<div><i style="width:${i < index ? 100 : 0}%" data-bar="${i}"></i></div>`).join("")}
      </div>
      <div class="viewer-head story-head">
        ${avatarHTML(author, "sm")}
        <div class="story-head-text">
          <b class="ellipsis">${mine ? esc(t("Meri story")) + verifiedBadge(state.profile) : nameHTML(author)}</b>
          <span class="ellipsis">${esc(fmtAgo(s.createdAt))}${mine ? ` · ${esc(t("{count} views", { count: (s.viewers || []).length }))}` : ""}</span>
        </div>
        <div class="story-head-actions">
          ${s.mediaType === "video" ? `<button class="icon-btn" data-story-mute aria-label="${esc(t("Awaaz on/off"))}" aria-pressed="false">${icon("volume")}</button>` : ""}
          ${showDownload ? `<a class="icon-btn" href="${esc(originalDownloadUrl(s.mediaUrl, s.fileName))}" target="_blank" rel="noopener" download aria-label="${esc(t("Original download"))}" title="${esc(t("Original download"))}">${icon("download")}</a>` : ""}
          <button class="icon-btn" data-story-menu aria-label="${esc(t("Story options"))}" aria-haspopup="true">${icon("dots")}</button>
          <button class="icon-btn" data-story-close aria-label="${esc(t("Band karo"))}">${icon("back")}</button>
        </div>
      </div>
      <div class="viewer-body story-body" data-story-body>${media}</div>
      ${s.mediaType !== "text" && s.text ? `<div class="story-caption">${richTextHTML(s.text, s.mentions)}</div>` : ""}
      <div class="story-foot">
        <button class="btn btn-ghost story-nav-btn" data-story-prev ${index === 0 ? "disabled" : ""} aria-label="${esc(t("Pichli"))}">‹</button>
        ${mine
          ? `<button class="btn btn-primary grow" data-story-new>${t("Nayi story lagao")}</button>`
          : `<input class="input grow" data-story-reply placeholder="${esc(t("{name} ko reply bhejo…", { name: author?.name?.split(" ")[0] || t("Dost") }))}" style="border-radius:999px" />
             <button class="send-btn" data-story-send aria-label="${esc(t("Reply bhejo"))}">${icon("send")}</button>`}
        <button class="btn btn-ghost story-nav-btn" data-story-next aria-label="${esc(index === list.length - 1 ? t("Khatm") : t("Agli"))}">›</button>
      </div>
    </div>`;

    // ---- Timer engine: photo 7s, text 5s, video apni lambai
    // (max 15s). Long-press = hold (timer + video dono rukte
    // hain), chhodne par resume. Menu/sheet khula ho, reply type
    // ho raha ho ya app background me ho to bhi rukta hai.
    const viewerEl = root.querySelector(".story-viewer");
    const body = $("[data-story-body]", root);
    // Asal photo aate hi blurred preview ke upar saaf dikhao.
    // Cache se aayi ho (complete) to turant.
    const mainImg = body.querySelector(".story-main");
    if (mainImg) {
      if (mainImg.complete && mainImg.naturalWidth) mainImg.classList.add("loaded");
      else mainImg.addEventListener("load", () => mainImg.classList.add("loaded"), { once: true });
    }
    const bar = root.querySelector(`[data-bar="${index}"]`);
    const video = body.querySelector("video");
    let durationMs = s.mediaType === "photo" ? STORY_IMAGE_MS : STORY_TEXT_MS;
    let elapsed = 0;
    let last = performance.now();
    let raf = 0;
    let finished = false;
    let holdPaused = false;
    let sheetOpen = false;
    let typingPaused = false;
    const ac = new AbortController();
    const sig = { signal: ac.signal };

    const isPaused = () => holdPaused || sheetOpen || typingPaused
      || document.visibilityState !== "visible";
    const updatePlayback = () => {
      last = performance.now();
      if (!video) return;
      if (isPaused()) { video.pause(); return; }
      video.play().catch(() => {
        // Autoplay awaaz ke saath roka gaya to mute karke chalao;
        // mute button se awaaz wapas on ho sakti hai.
        if (!video.muted) {
          video.muted = true;
          syncMuteBtn();
          video.play().catch(() => {});
        }
      });
    };
    const next = () => {
      if (finished || closed) return;
      finished = true;
      index++;
      draw();
    };
    const frame = (now) => {
      if (closed || finished) return;
      const dt = now - last;
      last = now;
      if (!isPaused()) {
        if (video) {
          // Video ka apna time hi sach hai (buffering par timer
          // bhi rukta hai). 15 second se aage kabhi nahi.
          if (!video.paused && video.readyState >= 2) {
            elapsed = Math.min(video.currentTime * 1000, STORY_VIDEO_MAX_MS);
          }
          if (elapsed >= durationMs - 30 || video.currentTime * 1000 >= STORY_VIDEO_MAX_MS) {
            if (bar) bar.style.width = "100%";
            next();
            return;
          }
        } else {
          elapsed += dt;
          if (elapsed >= durationMs) {
            if (bar) bar.style.width = "100%";
            next();
            return;
          }
        }
        if (bar) bar.style.width = `${Math.min(100, (elapsed / durationMs) * 100)}%`;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    cleanup = () => {
      cancelAnimationFrame(raf);
      clearTimeout(seenTimer);
      ac.abort();
      if (video) {
        video.pause();
        video.removeAttribute("src");
        try { video.load(); } catch (_) { /* ignore */ }
      }
    };

    if (video) {
      video.addEventListener("loadedmetadata", () => {
        if (video.duration > 0 && Number.isFinite(video.duration)) {
          durationMs = Math.min(STORY_VIDEO_MAX_MS, video.duration * 1000);
        }
      }, sig);
      video.addEventListener("ended", next, sig);
      updatePlayback();
    }
    document.addEventListener("visibilitychange", updatePlayback, sig);

    // Mute toggle (video story).
    const muteBtn = $("[data-story-mute]", root);
    const syncMuteBtn = () => {
      if (!muteBtn || !video) return;
      muteBtn.innerHTML = icon(video.muted ? "mute" : "volume");
      muteBtn.setAttribute("aria-pressed", String(video.muted));
    };
    if (muteBtn) muteBtn.onclick = () => {
      video.muted = !video.muted;
      syncMuteBtn();
      if (!video.muted) updatePlayback();
    };

    // Long-press hold + tap left/right (pichli/agli). Hold aur
    // tap me takraav nahi: 250ms se pehle chhoda = tap, uske
    // baad hold (chhodne par sirf resume, story nahi badlegi).
    let downX = 0, downY = 0, downAt = 0, holdTimer = 0, holding = false;
    const endHold = () => {
      clearTimeout(holdTimer);
      if (holding) {
        holding = false;
        holdPaused = false;
        body.classList.remove("story-held");
        updatePlayback();
        return true;
      }
      return false;
    };
    body.addEventListener("pointerdown", (e) => {
      if (e.target.closest?.("a, button")) return;
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
      downX = e.clientX; downY = e.clientY; downAt = performance.now();
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        holding = true;
        holdPaused = true;
        body.classList.add("story-held");
        updatePlayback();
      }, 250);
    }, sig);
    body.addEventListener("pointerup", (e) => {
      if (e.target.closest?.("a, button")) return;
      if (!e.isPrimary) return;
      const wasHolding = endHold();
      if (wasHolding) return;
      const dt = performance.now() - downAt;
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (dt > 300 || moved > 14) return;
      const rect = body.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      if (x < 0.35) { if (index > 0) { index--; draw(); } else draw(); }
      else if (x > 0.65) next();
    }, sig);
    body.addEventListener("pointercancel", endHold, sig);
    body.addEventListener("pointerleave", endHold, sig);
    body.addEventListener("contextmenu", (e) => e.preventDefault(), sig);

    // ---- Viewer ke andar ki sheet (menu/viewers/confirm).
    // Bahar ka modal viewer ko mita deta tha, isliye sheet yahin
    // khulti hai aur story pause rehti hai.
    const closeSheet = () => {
      viewerEl.querySelector(".story-sheet-backdrop")?.remove();
      sheetOpen = false;
      updatePlayback();
    };
    const openSheet = (html) => {
      closeSheet();
      sheetOpen = true;
      updatePlayback();
      const backdrop = document.createElement("div");
      backdrop.className = "story-sheet-backdrop";
      backdrop.innerHTML = `<div class="story-sheet" role="dialog" aria-modal="true">${html}</div>`;
      viewerEl.appendChild(backdrop);
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeSheet();
      }, sig);
      $$("[data-sheet-close]", backdrop).forEach((b) => b.onclick = closeSheet);
      return backdrop;
    };

    const menuRow = (attrs, iconName, label, sub = "", danger = false) => `
      <button class="story-menu-row ${danger ? "danger" : ""}" ${attrs}>
        ${icon(iconName)}
        <span class="grow"><b>${esc(label)}</b>${sub ? `<br><span class="muted small">${esc(sub)}</span>` : ""}</span>
      </button>`;

    const openViewersSheet = (fetched = false) => {
      // Viewers dost na bhi hon (public story) to unki profile
      // on-demand lao (saare users ab load nahi hote — main.js).
      // Aane par sheet khuli ho to dobara banao (ek hi baar —
      // delete ho chuka viewer baar-baar fetch nahi hoga).
      const missing = (s.viewers || []).filter((uid) => !state.users.has(uid));
      if (!fetched && missing.length && state.ensureUsers) {
        state.ensureUsers(missing, { rerender: false }).then(() => {
          if (!closed && sheetOpen
              && viewerEl.querySelector(".story-sheet-backdrop")) {
            openViewersSheet(true);
          }
        }).catch(() => {});
      }
      const viewers = (s.viewers || []).map((uid) => state.users.get(uid)).filter(Boolean);
      openSheet(`
        <div class="modal-title">${icon("eye")} ${t("Story kisne dekhi ({count})", { count: viewers.length })}</div>
        ${viewers.length ? viewers.map((p) => `
          <div class="row" style="padding:8px 0">${avatarHTML(p, "sm")}
            <span class="grow"><b>${nameHTML(p)}</b><br><span class="muted small">@${esc(p.username)}</span></span></div>`).join("")
          : `<div class="empty">${t("Abhi kisi ne nahi dekhi.")}</div>`}
        <button class="btn btn-ghost btn-block" data-sheet-close style="margin-top:14px">${t("Band karo")}</button>`);
    };

    const openDeleteSheet = () => {
      const sheet = openSheet(`
        <div class="modal-title">${icon("trash")} ${t("Story delete karo?")}</div>
        <p class="muted" style="line-height:1.55;margin-bottom:18px">${t("Ye story abhi hat jayegi.")}</p>
        <div class="row" style="gap:10px">
          <button class="btn btn-ghost grow" data-sheet-close>${t("Cancel")}</button>
          <button class="btn btn-danger grow" data-story-delete-yes>${t("Delete karo")}</button>
        </div>`);
      $("[data-story-delete-yes]", sheet).onclick = async (e) => {
        e.target.disabled = true;
        try {
          await deleteDoc(doc(db, "stories", s.id));
          toast(t("Story delete ho gayi."));
          closeViewer();
          state.refresh();
        } catch (err) {
          toast(friendlyError(err), true);
          closeSheet();
        }
      };
    };

    // Apni story ki privacy three-dot se badlo: is story par bhi
    // lagegi aur nayi stories ka default (Settings) bhi banegi.
    const openPrivacySheet = (kind) => {
      const isVis = kind === "visibility";
      const current = isVis ? storyVisibilityOf(s) : storyDownloadOf(s);
      const options = isVis
        ? [
          { id: "friends", icon: "users", label: t("Sirf dost"), desc: t("Sirf aapke dost story dekh sakte hain.") },
          { id: "public", icon: "globe", label: t("Koi bhi (public)"), desc: t("YARI ka koi bhi logged-in user story dekh sakta hai.") },
          { id: "private", icon: "lock", label: t("Sirf main (private)"), desc: t("Story sirf aapko dikhegi, kisi aur ko nahi.") },
        ]
        : [
          { id: "friends", icon: "users", label: t("Sirf dost"), desc: t("Sirf aapke dost original download kar sakte hain.") },
          { id: "public", icon: "globe", label: t("Koi bhi"), desc: t("Story dekhne wala koi bhi original download kar sakta hai.") },
          { id: "none", icon: "block", label: t("Koi bhi nahi"), desc: t("App me kisi ko download ka button nahi dikhega. Aap khud hamesha download kar sakte ho.") },
        ];
      const sheet = openSheet(`
        <div class="modal-title">${icon(isVis ? "eye" : "download")} ${isVis ? t("Story kaun dekh sakta hai?") : t("Story kaun download kar sakta hai?")}</div>
        <p class="muted small" style="line-height:1.55;margin-bottom:8px">${t("Ye choice is story par bhi lagegi aur nayi stories ka default bhi ban jayegi.")}</p>
        ${options.map((o) => `
          <button class="story-menu-row" data-privacy-pick="${o.id}" aria-pressed="${o.id === current}">
            ${icon(o.icon)}
            <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
            ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
          </button>`).join("")}
        <button class="btn btn-ghost btn-block" data-sheet-close style="margin-top:14px">${t("Band karo")}</button>`);
      $$("[data-privacy-pick]", sheet).forEach((b) => b.onclick = async () => {
        const value = b.dataset.privacyPick;
        if (value === current) { closeSheet(); return; }
        b.disabled = true;
        try {
          if (isVis) {
            const nextAudience = value === "private" ? [state.user.uid] : audience();
            await updateDoc(doc(db, "stories", s.id), { visibility: value, audience: nextAudience });
            s.visibility = value;
            s.audience = nextAudience;
            await updateSettings(state.user.uid, { privacy: { storyVisibility: value } });
          } else {
            await updateDoc(doc(db, "stories", s.id), { download: value });
            s.download = value;
            await updateSettings(state.user.uid, { privacy: { storyDownload: value } });
          }
          toast(t("Setting save ho gayi."));
          closeSheet();
          draw();
        } catch (err) {
          toast(friendlyError(err), true);
          b.disabled = false;
        }
      });
    };

    const openMenu = () => {
      const rows = [];
      if (mine) {
        rows.push(menuRow("data-menu-viewers", "eye",
          t("Dekhne wale"), t("{count} views", { count: (s.viewers || []).length })));
        rows.push(menuRow("data-menu-visibility", "eye",
          t("Story kaun dekh sakta hai?"), t("Abhi: {name}", { name: storyVisibilityLabel(storyVisibilityOf(s)) })));
        rows.push(menuRow("data-menu-download-who", "download",
          t("Story kaun download kar sakta hai?"), t("Abhi: {name}", { name: storyDownloadLabel(storyDownloadOf(s)) })));
      }
      if (showDownload) {
        rows.push(`<a class="story-menu-row" href="${esc(originalDownloadUrl(s.mediaUrl, s.fileName))}" target="_blank" rel="noopener" download>
          ${icon("download")}<span class="grow"><b>${esc(t("Original download"))}</b></span></a>`);
      }
      if (!mine) {
        rows.push(menuRow("data-menu-report", "flag", t("Report karo")));
      }
      if (mine) {
        rows.push(menuRow("data-menu-delete", "trash", t("Delete"), "", true));
      }
      const sheet = openSheet(`
        <div class="modal-title">${icon("dots")} ${t("Story options")}</div>
        ${rows.join("")}
        <button class="btn btn-ghost btn-block" data-sheet-close style="margin-top:14px">${t("Band karo")}</button>`);
      const bind = (sel, fn) => { const el = $(sel, sheet); if (el) el.onclick = fn; };
      bind("[data-menu-viewers]", openViewersSheet);
      bind("[data-menu-visibility]", () => openPrivacySheet("visibility"));
      bind("[data-menu-download-who]", () => openPrivacySheet("download"));
      bind("[data-menu-delete]", openDeleteSheet);
      bind("[data-menu-report]", () => {
        closeViewer();
        openReportModal({
          targetType: "story", targetId: s.id,
          targetAuthorId: s.authorId,
          preview: s.text || `${s.mediaType} story`,
        });
      });
    };

    $("[data-story-close]", root).onclick = closeViewer;
    $("[data-story-menu]", root).onclick = openMenu;
    $("[data-story-prev]", root).onclick = () => { if (index > 0) index--; draw(); };
    $("[data-story-next]", root).onclick = next;
    const newBtn = $("[data-story-new]", root);
    if (newBtn) newBtn.onclick = () => { closeViewer(); openStoryComposer(); };
    const replyInput = $("[data-story-reply]", root);
    if (replyInput) bindMentionInput(replyInput,
      { allowedUids: () => [authorId, state.user.uid] });
    if (replyInput) {
      replyInput.addEventListener("focus", () => { typingPaused = true; updatePlayback(); }, sig);
      replyInput.addEventListener("blur", () => { typingPaused = false; updatePlayback(); }, sig);
    }
    const sendBtn = $("[data-story-send]", root);
    if (sendBtn) sendBtn.onclick = async () => {
      const text = replyInput.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      typingPaused = true;
      updatePlayback();
      try {
        const convId = await ensureDM(authorId);
        const conv = state.conversations.find((c) => c.id === convId) ||
          { id: convId, type: "dm", members: [state.user.uid, authorId], mutedBy: [] };
        await sendMessage(conv, { text: `Story reply: ${text}` });
        toast(t("Reply bhej diya. Chat me jaakar baat jaari rakho."));
        closeViewer();
        state.openChat(convId);
      } catch (err) {
        toast(friendlyError(err), true);
        sendBtn.disabled = false;
        typingPaused = false;
        updatePlayback();
      }
    };
  };
  draw();
}

// ---------- Feed ----------

let composerFiles = []; // post me 1-3 photo (v2.7.0)
let composerPreviewUrls = []; // har photo ka ObjectURL, kaam khatm par revoke
// Is post ki visibility: default user ki profile privacy choice se
// aata hai (profile public -> post public, private -> sirf dost).
// Composer me har post ke liye alag se badal sakte ho.
let composerVisibility = "friends";
const defaultPostVisibility = () =>
  getSettings().privacy?.profileVisibility === "public" ? "public" : "friends";
// Is post ko download kaun kar sakta hai: default Settings -> Privacy
// wali choice se, composer me har post ke liye alag badal sakte ho.
let composerDownload = "friends";
// Like/comment count chhupana hai ya nahi (is post ke liye).
// Hide ho to dusro ko count nahi dikhta; author ko dikhta hai
// aur Admin Panel me sab dikhta hai. Default public (dikhna).
let composerHideCounts = false;
const defaultPostDownload = () =>
  normalizePostDownload(getSettings().privacy?.postDownload);
// Composer options re-render par reset NAHI hote (v2.3.0 #24):
// pehle feedComposerHTML/bindFeedComposer har snapshot re-render
// par visibility/download ko default par wapas kar dete the —
// user Public chun kar kuch likhta, beech me snapshot aata, aur
// post chup-chaap "Sirf dost" ho jati thi. Ab default sirf tab
// lagta hai jab (a) is user ke liye pehli baar composer bane, ya
// (b) post ho jaye (nayi post = taazi choice, privacy-safe).
// User badle (shared device) to purane user ki file/options
// bilkul saaf — dusre account me leak nahi.
let composerUid = null;
let composerOptionsOpen = false; // <details> khula tha ya nahi
function resetComposerOptions() {
  composerVisibility = defaultPostVisibility();
  composerDownload = defaultPostDownload();
  composerHideCounts = false;
}
function clearComposerFile() {
  composerFiles = [];
  composerPreviewUrls.forEach((u) => URL.revokeObjectURL(u));
  composerPreviewUrls = [];
}
function ensureComposerForUser() {
  const uid = state.user?.uid || null;
  if (composerUid === uid) return;
  composerUid = uid;
  clearComposerFile();
  composerOptionsOpen = false;
  resetComposerOptions();
}
// Post draft UID-wali key me (v2.3.0 #18): shared device par
// dusra account login kare to pehle ka aadha likha post use
// nahi dikhega. Purani bina-UID key ka malik pata nahi, isliye
// use kisi ko nahi dikhate — saaf kar dete hain.
export const postDraftKey = (uid = state.user?.uid) =>
  `yari-post-draft:${uid || "anon"}`;
function readPostDraft() {
  try {
    localStorage.removeItem("yari-post-draft"); // purani shared key
    return localStorage.getItem(postDraftKey()) || "";
  } catch (_) { return ""; }
}
function savePostDraft(value) {
  try { localStorage.setItem(postDraftKey(), value); } catch (_) {}
}
function clearPostDraft() {
  try {
    localStorage.removeItem(postDraftKey());
    localStorage.removeItem("yari-post-draft");
  } catch (_) {}
}

// ---------- Post limits (hafta) ----------
// Rolling 7 din me zyada se zyada 10 post, unme zyada se zyada
// 3 video post — sab par, admin par bhi (admin normal user jaisa
// dikhta hai). Ye app-level rok hai: Firestore rules me count
// query enforce nahi ho sakta (README me saaf likha hai), lekin
// aam user ke liye ye pakki rok hai aur backend halka rehta hai.
export const POST_LIMIT_WEEK = 10;
export const VIDEO_POST_LIMIT_WEEK = 0;
// Blue tick: double post limit (20 post) — v2.0.0 feature.
export const postLimits = () => state.profile?.verified === true
  ? { posts: 20, videos: 0 } : { posts: POST_LIMIT_WEEK, videos: 0 };
const WEEK_MS = 7 * DAY_MS;

// Pichhle 7 din ki apni posts (server se taaza ginti).
// Pehle bina order ke limit(50) tha: 50 se zyada kul posts hon to
// Firestore koi si bhi 50 deta tha aur is hafte ki posts ginne
// se reh jati thi — limit galat lagti thi (v2.3.0 #20). Ab
// createdAt ki seema ke saath query hai (composite index
// authorId+createdAt chahiye); index na bana ho to fallback:
// author ki taaza-si 500 posts client par chhano (purani ginti
// se phir bhi sahi, bas 500+ posts par seema hai).
// 30 second cache: composer har re-render par query nahi marega.
// Post karte waqt force=true — limit ka faisla taaza data par.
let weekPostsCache = { uid: null, at: 0, posts: null };
// Dusre user ki profile par dikhne wali posts ka cache (neeche
// visiblePostCount / visiblePostsByAuthor). Key uid:viewer hai —
// ginti/list dekhne wale par nirbhar hai (audience me main hoon
// ya nahi), isliye sirf uid wali key dusre account par galat
// ginti de sakti thi.
const visibleCountCache = new Map(); // uid:viewer -> { at, count, promise }
const visiblePostsCache = new Map(); // uid:viewer -> { at, posts, promise }
// Profile se server se aayi posts jo feed page (state.posts) me
// nahi hain. Like/share/menu handler post yahin se dhundhte hain
// (findKnownPost) — state.posts me ghusane se purani profile
// posts Home feed me bhi aa jati.
const extraPostsById = new Map();
const findKnownPost = (id) =>
  state.posts.find((post) => post.id === id) || extraPostsById.get(id);
export function invalidatePostCounts() {
  weekPostsCache = { uid: null, at: 0, posts: null };
  postCountCache = { uid: null, at: 0, count: null };
  visibleCountCache.clear();
  visiblePostsCache.clear();
}
export async function myPostsThisWeek(force = false) {
  const uid = state.user.uid;
  const now = Date.now();
  if (!force && weekPostsCache.uid === uid && weekPostsCache.posts
      && now - weekPostsCache.at < 30 * 1000) {
    return weekPostsCache.posts;
  }
  const since = now - WEEK_MS;
  let docs;
  try {
    const snap = await getDocs(query(collection(db, "posts"),
      where("authorId", "==", uid),
      where("createdAt", ">", Timestamp.fromMillis(since)),
      orderBy("createdAt", "asc"), limit(100)));
    docs = snap.docs;
  } catch (err) {
    if (err?.code !== "failed-precondition") throw err;
    const snap = await getDocs(query(collection(db, "posts"),
      where("authorId", "==", uid), limit(500)));
    docs = snap.docs;
  }
  const posts = docs.map((d) => ({ id: d.id, ...d.data() }))
    // createdAt abhi server se nahi aaya (pending post) = abhi ki
    // post maano, warna post karke turant dusri post par ginti
    // ek kam dikhegi.
    .filter((p) => !p.createdAt || toMillis(p.createdAt) > since)
    .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
  weekPostsCache = { uid, at: now, posts };
  return posts;
}

// Kul post count server count query se (v2.3.0 #26): loaded feed
// ki lambai (page-size tak seemit) count nahi hai. Apni posts
// saari gini jati hain; dusre user ki sirf public — private
// posts ginna rules bhi nahi dete aur privacy bhi yahi hai.
// Fail ho to null (UI purani ginti par rahega, jhooth nahi).
// 60 second cache — profile/composer re-render par read nahi.
let postCountCache = { uid: null, at: 0, count: null };
export async function postCountFromServer(uid = state.user?.uid) {
  if (!uid) return null;
  const now = Date.now();
  if (postCountCache.uid === uid && postCountCache.count !== null
      && now - postCountCache.at < 60 * 1000) {
    return postCountCache.count;
  }
  try {
    const q = uid === state.user?.uid
      ? query(collection(db, "posts"), where("authorId", "==", uid))
      : query(collection(db, "posts"), where("authorId", "==", uid),
          where("visibility", "==", "public"));
    const count = (await getCountFromServer(q)).data().count;
    postCountCache = { uid, at: now, count };
    return count;
  } catch (_) {
    return null;
  }
}

// Profile par asal me dikhne wali post ginti (server count).
// Dusre user ke liye: A = uski public posts, B = jin posts ki
// audience me main hoon (dost wali), C = dono me aane wali
// (public + audience me main). Dikhne wali kul = A + B - C —
// sirf public ginne se dost ko uski dost-wali posts ginti se
// gayab dikhti thi, aur A+B se public-dost posts do baar ginti
// thi. Khud ke liye saari apni posts (authorId count). Teeno
// query rules-compatible hain (public ya audience me main).
// Fail ho to null — UI loaded list wali ginti par rahega.
// 60 second cache (uid:viewer key), chalti query dobara nahi.
export async function visiblePostCount(uid) {
  const viewer = state.user?.uid;
  if (!uid || !viewer) return null;
  const key = `${uid}:${viewer}`;
  const hit = visibleCountCache.get(key);
  if (hit?.promise) return hit.promise;
  if (hit && hit.count !== null && Date.now() - hit.at < 60 * 1000) {
    return hit.count;
  }
  const postsRef = collection(db, "posts");
  const countOf = async (q) => (await getCountFromServer(q)).data().count;
  const promise = (async () => {
    try {
      let count;
      if (uid === viewer) {
        count = await countOf(query(postsRef,
          where("authorId", "==", uid)));
      } else {
        const [a, b, c] = await Promise.all([
          countOf(query(postsRef, where("authorId", "==", uid),
            where("visibility", "==", "public"))),
          countOf(query(postsRef, where("authorId", "==", uid),
            where("audience", "array-contains", viewer))),
          countOf(query(postsRef, where("authorId", "==", uid),
            where("visibility", "==", "public"),
            where("audience", "array-contains", viewer))),
        ]);
        count = Math.max(0, a + b - c);
      }
      visibleCountCache.set(key, { at: Date.now(), count, promise: null });
      return count;
    } catch (_) {
      visibleCountCache.delete(key);
      return null;
    }
  })();
  visibleCountCache.set(key,
    { at: hit?.at || 0, count: hit?.count ?? null, promise });
  return promise;
}

// Profile ki posts list server se: public wali + audience wali
// do query, merge/dedupe, client sort (nayi pehle). orderBy
// nahi lagaya — authorId+visibility/audience+createdAt composite
// index na ho to query hi fail ho jati; bina order ke limit(max)
// har query par hai, isliye max se zyada posts hon to list taaza
// max ke aas-paas ki hai, pakki taaza max nahi (ginti upar wali
// count query se pakki hai). Ek query fail ho to dusri ki list
// chalegi; dono fail hon to null (UI loaded list par rahega).
// Aayi posts extraPostsById me bhi rehti hain taaki profile par
// like/share handler chalein (feed me nahi ghusti).
export async function visiblePostsByAuthor(uid, max = 50) {
  const viewer = state.user?.uid;
  if (!uid || !viewer) return null;
  const key = `${uid}:${viewer}`;
  const hit = visiblePostsCache.get(key);
  if (hit?.promise) return hit.promise;
  if (hit?.posts && Date.now() - hit.at < 60 * 1000) return hit.posts;
  const postsRef = collection(db, "posts");
  const queries = uid === viewer
    ? [query(postsRef, where("authorId", "==", uid), limit(max))]
    : [
      query(postsRef, where("authorId", "==", uid),
        where("visibility", "==", "public"), limit(max)),
      query(postsRef, where("authorId", "==", uid),
        where("audience", "array-contains", viewer), limit(max)),
    ];
  const promise = (async () => {
    const snaps = await Promise.allSettled(queries.map((q) => getDocs(q)));
    const ok = snaps.filter((r) => r.status === "fulfilled");
    if (!ok.length) {
      visiblePostsCache.delete(key);
      return null;
    }
    const byId = new Map();
    ok.forEach((r) => r.value.docs.forEach((d) =>
      byId.set(d.id, normalizePost({ id: d.id, ...d.data() }))));
    const posts = [...byId.values()]
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
      .slice(0, max);
    posts.forEach((post) => extraPostsById.set(post.id, post));
    // Map bada na ho: 300 se zyada hon to sabse purani entry hatao.
    for (const id of extraPostsById.keys()) {
      if (extraPostsById.size <= 300) break;
      extraPostsById.delete(id);
    }
    // Aadhi list (ek query fail) cache mat karo — agli baar poori
    // koshish ho. Dono chal gayi hon tabhi 60 second cache.
    if (ok.length === queries.length) {
      visiblePostsCache.set(key, { at: Date.now(), posts, promise: null });
    } else {
      visiblePostsCache.delete(key);
    }
    return posts;
  })();
  visiblePostsCache.set(key,
    { at: hit?.at || 0, posts: hit?.posts || null, promise });
  return promise;
}

// Limit check: { ok } ya { ok:false, message } exact date/time ke
// saath kab phir post kar sakte ho (sabse purani post 7 din purani
// hote hi jagah khulegi).
export function postLimitCheck(weekPosts) {
  const lim = postLimits();
  if (weekPosts.length >= lim.posts) {
    const freeAt = toMillis(weekPosts[0].createdAt) + WEEK_MS;
    return { ok: false, message: t(
      "Is hafte ki {count} posts puri ho gayi hain. Agli post {when} ke baad kar sakte ho.",
      { count: lim.posts, when: fmtExactDateTime(freeAt) }) };
  }
  return { ok: true };
}

export function feedComposerHTML() {
  // Options yahan reset NAHI hote (#24) — sirf user badalne par
  // default lagta hai (ensureComposerForUser).
  ensureComposerForUser();
  return `
  <div class="composer">
    <div class="row" style="align-items:flex-start">
      ${avatarHTML(state.profile, "sm")}
      <textarea class="input grow auto-grow" data-post-text rows="1" maxlength="1000"
        placeholder="${esc(t("Doston ke saath kuch share karo, {name}…", { name: state.profile.name.split(" ")[0] }))}">${esc(readPostDraft())}</textarea>
    </div>
    <div data-post-preview></div>
    <div class="composer-actions">
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">${icon("image")} <span data-post-photo-label>${t("Photos choose karo (1–3)")}</span>
        <input type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple data-post-file class="hidden" /></label>
      <span class="grow"></span>
      <span class="muted small" data-post-status aria-live="polite"></span>
      <button class="btn btn-primary btn-sm" data-post-submit>${t("Post karo")}</button>
    </div>
    <details class="composer-options" data-composer-options ${composerOptionsOpen ? "open" : ""}>
      <summary>${t("Post options")} · <span data-post-options-summary>${composerVisibility === "public" ? t("Public") : t("Sirf dost")}</span></summary>
    <div class="visibility-picker" role="group" aria-label="${esc(t("Post kaun dekh sakta hai?"))}">
      <button type="button" data-post-vis="public" class="${composerVisibility === "public" ? "on" : ""}" aria-pressed="${composerVisibility === "public"}">${icon("globe")} ${t("Public")}</button>
      <button type="button" data-post-vis="friends" class="${composerVisibility === "friends" ? "on" : ""}" aria-pressed="${composerVisibility === "friends"}">${icon("lock")} ${t("Sirf dost")}</button>
    </div>
    <p class="muted small" style="margin-top:8px" data-post-vis-note>${composerVisibility === "public"
      ? t("Ye post YARI ke sab logged-in users ko dikhegi.")
      : t("Post sirf aapke doston ko dikhegi.")}${isMediaConfigured ? " " + t("Photo original quality me jayega. Video band hai.") : ""}</p>
    <div class="muted small" style="margin-top:12px;font-weight:750">${icon("download")} ${t("Post kaun download kar sakta hai?")}</div>
    <div class="visibility-picker" role="group" aria-label="${esc(t("Post kaun download kar sakta hai?"))}">
      ${[["friends", "users", t("Sirf dost")], ["public", "globe", t("Koi bhi")], ["none", "block", t("Koi bhi nahi")]].map(([id, ic, label]) => `
      <button type="button" data-post-dl="${id}" class="${composerDownload === id ? "on" : ""}" aria-pressed="${composerDownload === id}">${icon(ic)} ${label}</button>`).join("")}
    </div>
    <div class="muted small" style="margin-top:12px;font-weight:750">${icon("eye")} ${t("Like/comment count sabko dikhe?")}</div>
    <div class="visibility-picker" role="group" aria-label="${esc(t("Like/comment count sabko dikhe?"))}">
      <button type="button" data-post-counts="public" class="${composerHideCounts ? "" : "on"}" aria-pressed="${!composerHideCounts}">${icon("globe")} ${t("Public")}</button>
      <button type="button" data-post-counts="hide" class="${composerHideCounts ? "on" : ""}" aria-pressed="${composerHideCounts}">${icon("lock")} ${t("Chhupao")}</button>
    </div>
    <p class="muted small" style="margin-top:8px">${t("Chhupao chunne par dusro ko like/comment ki ginti nahi dikhegi. Aapko khud dikhegi.")}</p>
    <p class="muted small" style="margin-top:10px" data-post-limit-note>${t("Is hafte ki post limit gin rahe hain…")}</p>
    </details>
    ${isMediaConfigured ? "" : `<div class="form-error" style="margin-top:8px">${esc(MEDIA_PENDING_MSG)}</div>`}
  </div>`;
}

function paintComposerPreview(root) {
  const preview = $("[data-post-preview]", root);
  const label = $("[data-post-photo-label]", root);
  if (label) label.textContent = composerFiles.length
    ? t("{count}/3 photo choose hue", { count: composerFiles.length })
    : t("Photos choose karo (1–3)");
  if (!preview) return;
  if (!composerFiles.length) { preview.innerHTML = ""; return; }
  while (composerPreviewUrls.length < composerFiles.length) {
    composerPreviewUrls.push(URL.createObjectURL(
      composerFiles[composerPreviewUrls.length]));
  }
  preview.innerHTML = `<div class="composer-photo-grid count-${composerFiles.length}">${
    composerFiles.map((file, i) => `
      <div class="media-preview">
        <img src="${composerPreviewUrls[i]}" alt="${esc(t("Preview"))}" />
        <button type="button" class="media-remove" data-post-remove="${i}" aria-label="${esc(t("Hatao"))}">×</button>
      </div>`).join("")}</div>`;
  $$("[data-post-remove]", preview).forEach((b) => b.onclick = () => {
    const i = Number(b.dataset.postRemove);
    composerFiles.splice(i, 1);
    const [url] = composerPreviewUrls.splice(i, 1);
    if (url) URL.revokeObjectURL(url);
    paintComposerPreview(root);
  });
}

export function bindFeedComposer(root) {
  ensureComposerForUser();
  // composerFile yahan saaf NAHI karte: snapshot re-render par
  // choose ki hui photo/video ka preview dobara ban jaye, warna
  // user ko lagega file gayab ho gayi (atka-screen fix ka hissa).
  paintComposerPreview(root);
  // Options panel khula tha to re-render ke baad bhi khula rahe.
  const optionsEl = $("[data-composer-options]", root);
  if (optionsEl) optionsEl.addEventListener("toggle", () => {
    composerOptionsOpen = optionsEl.open;
  });
  // Post draft refresh par bhi bache — likhte hi save (UID key),
  // post hone par saaf.
  const postText = $("[data-post-text]", root);
  bindMentionInput(postText, {
    allowedUids: () => composerVisibility === "public" ? null : audience(),
  });
  // Box lines ke saath khud bada ho (max ~6 lines), draft bhi bache.
  bindAutoGrow(postText, 180);
  if (postText) postText.addEventListener("input", () => {
    savePostDraft(postText.value);
  });
  // Composer me bacha hua count dikhao (server ginti se) + kul
  // posts server count query se (#26 — feed ki lambai nahi).
  const limitNote = $("[data-post-limit-note]", root);
  if (limitNote) {
    Promise.all([myPostsThisWeek(), postCountFromServer()])
      .then(([week, total]) => {
        if (!limitNote.isConnected) return;
        limitNote.textContent = t(
          "Is hafte {left}/{total} post bache hain.",
          { left: Math.max(0, postLimits().posts - week.length), total: postLimits().posts })
          + (total !== null ? ` · ${t("Posts")}: ${total}` : "");
      }).catch(() => { limitNote.textContent = ""; });
  }
  // Options yahan bhi reset NAHI hote (#24) — user ki chuni hui
  // visibility/download/count-choice re-render par waisi rahegi.
  $$("[data-post-counts]", root).forEach((b) => b.onclick = () => {
    composerHideCounts = b.dataset.postCounts === "hide";
    $$("[data-post-counts]", root).forEach((x) => {
      const on = (x.dataset.postCounts === "hide") === composerHideCounts;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", String(on));
    });
  });
  $$("[data-post-dl]", root).forEach((b) => b.onclick = () => {
    composerDownload = b.dataset.postDl;
    $$("[data-post-dl]", root).forEach((x) => {
      const on = x.dataset.postDl === composerDownload;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", String(on));
    });
  });
  $$("[data-post-vis]", root).forEach((b) => b.onclick = () => {
    composerVisibility = b.dataset.postVis;
    $$("[data-post-vis]", root).forEach((x) => {
      const on = x.dataset.postVis === composerVisibility;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", String(on));
    });
    const summary = $("[data-post-options-summary]", root);
    if (summary) summary.textContent = composerVisibility === "public" ? t("Public") : t("Sirf dost");
    const note = $("[data-post-vis-note]", root);
    if (note) note.textContent = (composerVisibility === "public"
      ? t("Ye post YARI ke sab logged-in users ko dikhegi.")
      : t("Post sirf aapke doston ko dikhegi."))
      + (isMediaConfigured ? " " + t("Photo original quality me jayega. Video band hai.") : "");
  });
  $$("[data-post-file]", root).forEach((input) => {
    input.onchange = () => {
      const files = [...input.files];
      input.value = "";
      if (!files.length) return;
      let added = 0;
      for (const file of files) {
        if (composerFiles.length >= 3) {
          toast(t("Ek baar me zyada se zyada 3 photo choose karo."), true);
          break;
        }
        try {
          if (validateFile(file) !== "photo") {
            throw new Error(t("Post me sirf photo chalega. Video band hai."));
          }
        } catch (err) { toast(friendlyError(err), true); continue; }
        composerFiles.push(file);
        added++;
      }
      if (added) paintComposerPreview(root);
    };
  });
  const submit = $("[data-post-submit]", root);
  if (!submit) return;
  submit.onclick = async () => {
    const text = $("[data-post-text]", root).value.trim();
    const status = $("[data-post-status]", root);
    if (!composerFiles.length) {
      toast(t("Post ke liye kam se kam 1 photo choose karo. Zyada se zyada 3 photo."), true);
      return;
    }
    submit.disabled = true;
    try {
      // Hafta limit pehle check karo — upload se pehle, taaki
      // limit puri ho to media upload hi na ho.
      const check = postLimitCheck(await myPostsThisWeek(true));
      if (!check.ok) {
        toast(friendlyError(check.message), true);
        submit.disabled = false;
        return;
      }
      const mediaType = "photo";
      const uploads = [];
      for (let i = 0; i < composerFiles.length; i++) {
        const file = composerFiles[i];
        if (validateFile(file) !== "photo") {
          throw new Error(t("Post me sirf photo chalega. Video band hai."));
        }
        status.textContent = t("Original upload ho raha hai… {pct}%", { pct: 0 });
        uploads.push(await uploadMedia(file, {
          kind: "photo", folder: "yari/posts",
          onProgress: (pct) => {
            const overall = Math.round(((i + pct / 100) / composerFiles.length) * 100);
            status.textContent = t("Original upload ho raha hai… {pct}%", { pct: overall });
          },
        }));
      }
      const mediaItems = uploads.map((up) => ({
        mediaUrl: up.url,
        mediaPublicId: up.publicId || "",
        fileName: up.fileName || "",
        fileSize: up.bytes || 0,
      }));
      const first = mediaItems[0];
      // Post + rate-limit nishan ek batch me (v2.3.0 rules:
      // 20 second me ek post; rlPostAt usi batch me chahiye).
      const postAudience = await freshAudience();
      const mentions = resolveMentions(text,
        composerVisibility === "public" ? null : postAudience);
      const postRef = doc(collection(db, "posts"));
      const postDoc = {
        authorId: state.user.uid, text, mentions,
        mediaUrl: first.mediaUrl, mediaType, mediaItems,
        mediaPublicId: first.mediaPublicId,
        fileName: first.fileName, fileSize: first.fileSize,
        audience: postAudience, visibility: composerVisibility,
        download: composerDownload, hideCounts: composerHideCounts,
        likes: [], commentCount: 0,
        createdAt: serverTimestamp(),
      };
      const commitPost = async (docData) => {
        const batch = writeBatch(db);
        batch.set(postRef, docData);
        batch.set(privateStateRef(state.user.uid),
          { rlPostAt: serverTimestamp() }, { merge: true });
        await batch.commit();
      };
      const addPromise = commitPost(postDoc);
      let mentionNotified = false;
      const notifyPostMentions = () => {
        if (mentionNotified) return;
        mentionNotified = true;
        notifyMentions(mentions, "post", [postRef.id], text).catch(() => {});
      };
      // Server ack slow ho to screen atki na rahe, lekin "Post ho
      // gayi" tabhi bolo jab ack aa jaye. Ack na aaya ho to sach
      // bolo ki bhej rahe hain, aur draft tab tak saaf mat karo
      // jab tak post pakki na ho jaye — fail ho to likha hua
      // wapas mil jaye.
      const acked = await Promise.race([
        addPromise.then(() => true),
        new Promise((r) => setTimeout(() => r(false), 6000)),
      ]);
      if (!acked) {
        status.textContent = t("Post bhej rahe hain — internet slow hai, thoda ruko…");
        addPromise.then(() => {
          notifyPostMentions();
          clearPostDraft();
          toast(composerVisibility === "public"
            ? t("Post ho gayi! Sabko dikhegi.")
            : t("Post ho gayi! Doston ko dikhegi."));
          state.refresh();
        }).catch((err) => {
          // Draft device par bacha hai — refresh par wapas dikhega.
          toast(t("Post nahi gayi — aapka likha hua draft me save hai. {error}",
            { error: friendlyError(err) }), true, { force: true });
          state.refresh();
        });
      } else {
        notifyPostMentions();
        toast(composerVisibility === "public"
          ? t("Post ho gayi! Sabko dikhegi.")
          : t("Post ho gayi! Doston ko dikhegi."));
      }
      clearComposerFile(); // ObjectURL bhi revoke (#48)
      // Post ho gayi — agli post ke liye options default par
      // (privacy-safe), draft saaf, count cache taaza hoga.
      resetComposerOptions();
      composerOptionsOpen = false;
      if (acked) clearPostDraft(); // ack baki ho to draft bacha rahe
      invalidatePostCounts();
      // Composer abhi saaf karo taaki refresh par purana text/
      // preview wapas na aaye aur nayi post turant dikhe.
      const box = $("[data-post-text]", root);
      if (box) { box.value = ""; box.blur(); }
      const preview = $("[data-post-preview]", root);
      if (preview) preview.innerHTML = "";
      status.textContent = "";
      submit.disabled = false;
      state.refresh();
    } catch (err) {
      // Fail par likha hua draft me pakka save — gayab nahi hoga.
      if (text) savePostDraft(text);
      toast(friendlyError(err), true);
      submit.disabled = false;
      status.textContent = "";
    }
  };
}

// Comment preview: pehla comment post doc me nahi hota, isliye
// bindFeed me ek baar fetch hokar yahan cache rehta hai (session
// bhar). Fail/null bhi cache — har render par read nahi hoga,
// preview me sirf "saare comments dekho" rahega.
const commentPreviewCache = new Map(); // postId -> {authorId,text} | null
const commentPreviewInFlight = new Set();
function commentPreviewHTML(post, mine) {
  if (!post.commentCount) return "";
  const cached = commentPreviewCache.get(post.id);
  const first = cached
    ? `<b>${esc(userName(cached.authorId))}</b> ${richTextHTML(cached.text, cached.mentions)}` : "";
  const showAll = post.commentCount > 1
    ? `<button type="button" class="comment-preview-all"
        data-post-comments="${esc(post.id)}">${post.hideCounts && !mine
        ? t("Saare comments dekho")
        : t("Saare {count} comments dekho", { count: post.commentCount })}</button>`
    : "";
  return `<div class="comment-preview" data-comment-preview="${esc(post.id)}">
    <div class="comment-preview-first" data-preview-first>${first}</div>
    ${showAll}
  </div>`;
}
function loadCommentPreview(postId, root) {
  if (commentPreviewCache.has(postId)
      || commentPreviewInFlight.has(postId)) return;
  commentPreviewInFlight.add(postId);
  (async () => {
    try {
      const snap = await getDocs(query(
        collection(db, "posts", postId, "comments"),
        orderBy("createdAt", "asc"), limit(5)));
      const comments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const first = comments.find((c) => !c.parentId) || comments[0] || null;
      commentPreviewCache.set(postId, first
        ? { authorId: first.authorId, text: first.text || "",
            mentions: first.mentions || [] } : null);
      for (const id of commentPreviewCache.keys()) {
        if (commentPreviewCache.size <= 300) break;
        commentPreviewCache.delete(id);
      }
      if (!first) return;
      if (first.authorId && !state.users.has(first.authorId)) {
        await state.ensureUsers?.([first.authorId],
          { rerender: false }).catch(() => {});
      }
      const slot = root.querySelector(
        `[data-comment-preview="${CSS.escape(postId)}"] [data-preview-first]`);
      if (slot?.isConnected) {
        slot.innerHTML =
          `<b>${esc(userName(first.authorId))}</b> ${richTextHTML(first.text || "", first.mentions)}`;
      }
    } catch (_) {
      commentPreviewCache.set(postId, null);
    } finally {
      commentPreviewInFlight.delete(postId);
    }
  })();
}

// Featured post 7 din tak hi upar rahegi (featuredAt se, purani
// post me createdAt se) — hamesha ke liye feed ke upar atki nahi.
export const FEATURED_DAYS = 7;
export function isFeaturedActive(post, now = Date.now()) {
  if (!post?.featured) return false;
  const since = toMillis(post.featuredAt) || toMillis(post.createdAt);
  return !since || now - since < FEATURED_DAYS * DAY_MS;
}

// Feed post (Instagram/X style): header avatar+naam+time+dots,
// media full-bleed gole kone (.post-media-wrap), action bar me
// bade saaf icon (like/comment/share, save daahine), caption
// naam ke saath, comment preview. Saare data-action attribute
// purane wale hi hain — bindFeed bina badle chalta hai.
function postHTML(post) {
  const author = state.users.get(post.authorId);
  const mine = post.authorId === state.user.uid;
  const liked = (post.likes || []).includes(state.user.uid);
  const saved = (state.profile?.savedPosts || []).includes(post.id);
  const showCounts = !(post.hideCounts && !mine);
  const authorName = mine
    ? esc(t("Aap")) + verifiedBadge(state.profile) : nameHTML(author);
  const photos = postPhotos(post);
  const mediaInner = photos.length
    ? `<div class="post-photo-grid count-${photos.length}">${photos.map((photo, i) =>
        `<img class="post-media" src="${esc(previewUrl(photo.mediaUrl, 800))}" alt="${esc(t("Post photo"))}" loading="lazy" draggable="false" data-post-media="${esc(post.id)}" data-post-photo-index="${i}" />`).join("")}</div>`
    : post.mediaType === "video" && post.mediaUrl
      ? `<div class="video-blocked post-video-blocked">${icon("video")}<b>${esc(t("Video band hai"))}</b><span>${esc(t("Video sirf story me chalta hai."))}</span></div>`
      : "";
  // Double-tap par dil (.like-heart-pop, bindFeed .show class
  // lagata hai) media ke upar aata hai. Video par duration badge:
  // doc me duration ho to wahi, na ho to badge khaali rahega aur
  // bindFeed metadata se bhar dega — "0:00" kabhi nahi.
  const media = mediaInner
    ? `<div class="post-media-wrap" data-post-media-wrap="${esc(post.id)}">
        ${mediaInner}
        <span class="like-heart-pop" aria-hidden="true">${icon("heart")}</span>
      </div>`
    : "";
  // Caption: naam bold (<b>) + ek saaf space + text. Pehle naam
  // button me tha (bold CSS <b> par tha, lagta hi nahi tha) aur
  // pre-wrap ki wajah se newline/indent ka ajeeb gap aata tha.
  const caption = post.text
    ? `<div class="post-caption"><button type="button" class="post-caption-author" data-author="${esc(post.authorId)}"><b>${authorName}</b></button> <span class="post-caption-text">${richTextHTML(post.text, post.mentions)}</span></div>`
    : "";
  const actions = `
    <div class="post-actions">
      <button type="button" data-post-like="${esc(post.id)}"
        class="post-action${liked ? " liked" : ""}" aria-pressed="${liked}"
        aria-label="${esc(t("Pasand"))}" title="${esc(t("Pasand"))}">
        ${icon("heart")}${showCounts
          ? `<span class="post-count" data-like-count>${(post.likes || []).length || ""}</span>` : ""}</button>
      <button type="button" data-post-comments="${esc(post.id)}"
        class="post-action" aria-expanded="false"
        aria-label="${esc(t("Comment"))}" title="${esc(t("Comment"))}">
        ${icon("comment")}${showCounts
          ? `<span class="post-count" data-comment-count>${post.commentCount || ""}</span>` : ""}</button>
      <button type="button" data-post-share="${esc(post.id)}"
        class="post-action"
        aria-label="${esc(t("Share"))}" title="${esc(t("Share"))}">${icon("share")}</button>
      <button type="button" data-post-save="${esc(post.id)}"
        class="post-action post-save-btn${saved ? " liked saved" : ""}"
        aria-pressed="${saved}"
        aria-label="${esc(t("Save"))}" title="${esc(t("Save"))}">${icon("bookmark")}</button>
    </div>`;
  return `
  <article class="post feed-post" id="post-${esc(post.id)}" data-post="${esc(post.id)}">
    <div class="post-head">
      <button type="button" class="post-author-btn" data-author="${esc(post.authorId)}" aria-label="${esc(author?.name || t("Dost"))}">${avatarHTML(author, "sm")}</button>
      <div class="grow post-head-meta">
        <button type="button" class="post-author-name" data-author="${esc(post.authorId)}"><b>${authorName}</b></button>
        <div class="muted small">@${esc(author?.username || "")} · ${esc(fmtAgo(post.createdAt))}
          · <span class="vis-tag">${isPublicPost(post) ? `${icon("globe")} ${t("Public")}` : `${icon("lock")} ${t("Sirf dost")}`}</span></div>
      </div>
      <button type="button" class="icon-btn post-menu-btn" data-post-menu="${esc(post.id)}" aria-label="${esc(t("Post options"))}">${icon("dots")}</button>
    </div>
    ${(post.adminPinned || isFeaturedActive(post)) ? `<div class="post-pin-tag">${icon("pin")} ${post.adminPinned ? t("Admin ne pin ki hai") : t("Featured post")}</div>` : ""}
    ${media}
    ${media ? actions + caption : caption + actions}
    ${commentPreviewHTML(post, mine)}
    <div data-comments-holder="${esc(post.id)}" class="hidden"></div>
  </article>`;
}

// showLoadMore sirf Home feed par true (profile par feedHTML
// dobara use hota hai — wahan "aur posts" button nahi aana
// chahiye). Pagination ka data main.js rakhta hai: state.posts
// ek page (20) hai, state.feedHasMore batata hai aur bachi hain
// ya nahi, state.loadMoreFeed agli page ke listeners lagata hai.
export function feedHTML(showLoadMore = false) {
  if (!state.loaded.posts && !state.posts.length) {
    return `<div class="empty">${t("Load ho raha hai…")}</div>`;
  }
  if (!state.posts.length) {
    return `<div class="empty"><b>${t("Feed khaali hai.")}</b><br>${t("Pehli post aap karo, ya doston ko YARI par bulao taaki unki posts yahan dikhein.")}<br><button class="btn btn-ghost btn-sm" data-qa="friends" style="margin-top:12px">${t("Dost dhundho")}</button></div>`;
  }
  // Blocked/ex-friend ki friends-only post client par bhi saaf.
  const sorted = state.posts.filter(audienceStillValid).sort((a, b) =>
    ((b.adminPinned ? 2 : isFeaturedActive(b) ? 1 : 0)
      - (a.adminPinned ? 2 : isFeaturedActive(a) ? 1 : 0)));
  if (!sorted.length) {
    return `<div class="empty"><b>${t("Feed khaali hai.")}</b></div>`
      + (showLoadMore && state.feedHasMore
        ? `<button class="btn btn-ghost btn-block" data-feed-more style="margin-top:14px">${t("Aur posts dikhao")}</button>` : "");
  }
  return sorted.map(postHTML).join("")
    + (showLoadMore && state.feedHasMore
      ? `<button class="btn btn-ghost btn-block" data-feed-more style="margin-top:14px">${t("Aur posts dikhao")}</button>`
      : "");
}

const commentUnsubs = new Map();

// Comment listener band karo. Feed dobara render hone par purana
// DOM (aur uska holder) hat jata hai, lekin listener map me reh
// jata tha — comments dobara kholne par naya listener purane ke
// upar chadh jata tha aur dono chalte rehte the (leak + faltu
// reads). Isliye: naya listener lagane se pehle purana band, aur
// feed dobara bind hone par saare purane band.
function closeCommentListener(postId) {
  const unsub = commentUnsubs.get(postId);
  if (!unsub) return;
  commentUnsubs.delete(postId);
  try { unsub(); } catch (_) { /* pehle se band */ }
}
function closeAllCommentListeners() {
  [...commentUnsubs.keys()].forEach(closeCommentListener);
}

// Notification/search se post par jao: feed page me ho to
// scroll+highlight, na ho (purani post, pagination ke peeche)
// to server se laakar feed me jod kar dikhao. Sach me na mile /
// permission na ho tabhi "available nahi" batao.
export function openPostFromNotification(postId, openComments = false) {
  state.navigate("home");
  const show = () => {
    const el = document.getElementById(`post-${postId}`);
    if (!el) return false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("post-flash");
    setTimeout(() => el.classList.remove("post-flash"), 1600);
    if (openComments) {
      const holder = el.querySelector(`[data-comments-holder="${CSS.escape(postId)}"]`);
      if (holder?.classList.contains("hidden")) {
        el.querySelector(`[data-post-comments="${CSS.escape(postId)}"]`)?.click();
      }
    }
    return true;
  };
  setTimeout(async () => {
    if (show()) return;
    try {
      const snap = await getDoc(doc(db, "posts", postId));
      if (!snap.exists()) throw new Error("missing");
      const post = { id: snap.id, ...snap.data() };
      if (post.authorId) state.ensureUsers?.([post.authorId])?.catch?.(() => {});
      if (!state.posts.some((p) => p.id === postId)) {
        state.posts = [post, ...state.posts];
      }
      state.refresh();
      setTimeout(() => { if (!show()) toast(t("Ye post ab available nahi hai."), true); }, 120);
    } catch (_) {
      toast(t("Ye post ab available nahi hai."), true);
    }
  }, 120);
}

// Post delete = comments bhi saaf (v2.3.0 #22). Firestore
// subcollection parent ke saath khud delete nahi hoti — pehle
// comments orphan reh jate the (database me kachra, count bhi
// jhootha). Tarika: saare comments batch me (400-400), aakhri
// batch me post khud. v2.3.0 rules post-author ko apni post ke
// saare comments delete karne dete hain, isliye batch aam taur
// par chalega; commentCount yahan nahi ghataate kyunki post khud
// ja raha hai. Batch phir bhi fail ho (purane rules) to ek-ek
// karke jitne delete hon utne karo, phir post delete karo.
export async function deletePostWithComments(postId) {
  const commentRefs = [];
  for (;;) {
    const snap = await getDocs(query(
      collection(db, "posts", postId, "comments"), limit(400)));
    commentRefs.push(...snap.docs.map((d) => d.ref));
    if (snap.docs.length < 400) break;
    // 400 se zyada comments: pehle ye batch saaf karo, phir aage.
    try {
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      commentRefs.length = 0;
    } catch (_) { break; } // neeche wala ek-ek raasta sambhalega
  }
  try {
    const batch = writeBatch(db);
    commentRefs.forEach((ref) => batch.delete(ref));
    batch.delete(doc(db, "posts", postId));
    await batch.commit();
  } catch (_) {
    // Batch fail (aksar dusre ke comment par permission): jitne
    // comments delete ho sakein karo, phir post har haal me.
    await Promise.allSettled(commentRefs.map((ref) => deleteDoc(ref)));
    await deleteDoc(doc(db, "posts", postId));
  }
  closeCommentListener(postId);
  invalidatePostCounts();
}

// Apni post ka three-dot menu: download permission badlo ya post
// delete karo. Permission badalne par is post par bhi lagti hai aur
// nayi posts ka default (Settings) bhi ban jati hai — sheet me saaf
// likha hai.
function openPostMenu(post) {
  const mine = post.authorId === state.user.uid;
  const verified = state.profile?.verified === true;
  const saved = (state.profile?.savedPosts || []).includes(post.id);
  const { root, close } = openModal(`
    <div class="modal-title">${icon("dots")} ${t("Post options")}</div>
    ${canDownloadPost(post) ? `<a class="setting-row" href="${esc(originalDownloadUrl(post.mediaUrl, post.fileName))}" target="_blank" rel="noopener" download>${icon("download")}
      <span class="grow"><b>${t("Original download karo")}</b>${post.fileSize ? `<br><span class="muted small">${esc(fmtSize(post.fileSize))}</span>` : ""}</span></a>` : ""}
    <button class="setting-row" data-pm-save>${icon("bookmark")}
      <span class="grow"><b>${saved ? t("Save hataya") : t("Post save karo")}</b></span></button>
    <button class="setting-row" data-pm-saved-list>${icon("bookmark")}
      <span class="grow"><b>${t("Save ki hui posts dekho")}</b></span></button>
    ${mine ? `
    <button class="setting-row" data-pm-edit>${icon("edit")}
      <span class="grow"><b>${t("Post edit karo")}</b></span></button>
    <button class="setting-row" data-pm-vis>${icon("eye")}
      <span class="grow"><b>${t("Post kaun dekh sakta hai?")}</b><br>
      <span class="muted small">${esc(t("Abhi: {name}", { name: isPublicPost(post) ? t("Public") : t("Sirf dost") }))}</span></span></button>
    <button class="setting-row" data-pm-download>${icon("download")}
      <span class="grow"><b>${t("Post kaun download kar sakta hai?")}</b><br>
      <span class="muted small">${esc(t("Abhi: {name}", { name: postDownloadLabel(postDownloadOf(post)) }))}</span></span></button>
    <button class="setting-row" data-pm-counts>${icon("eye")}
      <span class="grow"><b>${t("Like/comment count sabko dikhe?")}</b><br>
      <span class="muted small">${esc(t("Abhi: {name}", { name: post.hideCounts ? t("Chhupao") : t("Public") }))}</span></span></button>
    ${verified ? `<button class="setting-row" data-pm-feature>${icon("star")}
      <span class="grow"><b>${isFeaturedActive(post) ? t("Featured hataya") : t("Featured post banao")}</b><br>
      <span class="muted small">${esc(t("Blue tick feature — {count} din feed me upar dikhegi. Ek samay par ek hi featured post hogi.", { count: FEATURED_DAYS }))}</span></span></button>
    <button class="setting-row" data-pm-pin-profile>${icon("pin")}
      <span class="grow"><b>${state.profile?.pinnedPostId === post.id ? t("Profile pin hataya") : t("Profile par pin karo")}</b></span></button>` : ""}
    <button class="setting-row" data-pm-delete style="color:var(--danger)">${icon("trash")}
      <span class="grow"><b>${t("Post delete karo")}</b></span></button>` : `
    <button class="setting-row" data-pm-report style="color:var(--danger)">${icon("flag")}
      <span class="grow"><b>${t("Post report karo")}</b></span></button>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  const on = (sel, fn) => { const el = $(sel, root); if (el) el.onclick = fn; };
  on("[data-pm-save]", async () => { close(); await toggleSavePost(post); });
  on("[data-pm-saved-list]", () => { close(); openSavedPosts(); });
  on("[data-pm-report]", () => { close(); openReportModal({
    targetType: "post", targetId: post.id, targetAuthorId: post.authorId,
    preview: post.text || `${post.mediaType} post` }); });
  on("[data-pm-counts]", async () => {
    try {
      const next = !post.hideCounts;
      await updateDoc(doc(db, "posts", post.id), { hideCounts: next });
      post.hideCounts = next; close(); toast(t("Setting save ho gayi.")); state.refresh();
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("[data-pm-feature]", async () => {
    try {
      if (post.featured && isFeaturedActive(post)) {
        await updateDoc(doc(db, "posts", post.id), { featured: false });
        post.featured = false;
      } else {
        // Limit: ek samay par ek hi featured post. Purani featured
        // posts pehle hatao, phir isey featured karo (7 din ke liye).
        try {
          const snap = await getDocs(query(collection(db, "posts"),
            where("authorId", "==", state.user.uid),
            where("featured", "==", true), limit(20)));
          await Promise.all(snap.docs
            .filter((d) => d.id !== post.id)
            .map((d) => updateDoc(d.ref, { featured: false })
              .catch(() => {})));
          state.posts.forEach((p) => {
            if (p.authorId === state.user.uid && p.id !== post.id) p.featured = false;
          });
        } catch (_) { /* query fail ho to bhi featured lag jaye */ }
        const featuredAt = Timestamp.now();
        try {
          await updateDoc(doc(db, "posts", post.id),
            { featured: true, featuredAt });
          post.featuredAt = featuredAt;
        } catch (err) {
          if (err?.code !== "permission-denied") throw err;
          await updateDoc(doc(db, "posts", post.id), { featured: true });
        }
        post.featured = true;
        toast(t("Post featured ho gayi — {count} din feed me upar dikhegi.", { count: FEATURED_DAYS }));
        close(); state.refresh();
        return;
      }
      close(); toast(t("Setting save ho gayi.")); state.refresh();
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("[data-pm-pin-profile]", async () => {
    try {
      const next = state.profile?.pinnedPostId === post.id ? "" : post.id;
      await updateDoc(doc(db, "users", state.user.uid), { pinnedPostId: next });
      if (state.profile) state.profile.pinnedPostId = next;
      close(); toast(t("Setting save ho gayi.")); state.refresh();
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("[data-pm-download]", () => { close(); openPostDownloadSheet(post); });
  on("[data-pm-edit]", () => { close(); openPostEditSheet(post); });
  on("[data-pm-vis]", () => { close(); openPostVisibilitySheet(post); });
  on("[data-pm-delete]", async () => {
    if (!(await confirmModal(t("Post delete karo?"), t("Ye post doston ko bhi nahi dikhegi."), t("Delete karo")))) return;
    try {
      await deletePostWithComments(post.id);
      close(); toast(t("Post delete ho gayi.")); state.refresh();
    } catch (err) { toast(friendlyError(err), true); }
  });
}

export const SAVED_POSTS_LIMIT = 200;
export async function toggleSavePost(post) {
  const cur = state.profile?.savedPosts || [];
  const adding = !cur.includes(post.id);
  const next = adding
    ? [post.id, ...cur].slice(0, SAVED_POSTS_LIMIT)
    : cur.filter((id) => id !== post.id);
  try {
    const saved = await savePrivateState(state.user.uid, { savedPosts: next });
    if (!saved) throw new Error(t("Save nahi ho paya. Internet check karke dobara try karo."));
    if (state.profile) state.profile.savedPosts = next;
    // 200 cap ki sachai: list bhari ho to sabse purani saved post
    // hat-ti hai — chup-chaap nahi, bata kar.
    if (adding && cur.length >= SAVED_POSTS_LIMIT) {
      toast(t("Post save ho gayi. Save list {count} tak hi rehti hai, isliye sabse purani saved post hat gayi.", { count: SAVED_POSTS_LIMIT }));
    } else {
      toast(adding ? t("Post save ho gayi.") : t("Save hat gaya."));
    }
    state.refresh();
  } catch (err) { toast(friendlyError(err), true); }
}

// Save ki hui posts ki list — pehle save karne ke baad dekhne ka
// koi raasta hi nahi tha (dead-end). Yahan se post khulti hai aur
// save hataya bhi ja sakta hai. Delete/permission wali post
// "available nahi" dikhegi aur list se saaf ho sakegi.
export function openSavedPosts() {
  const ids = [...(state.profile?.savedPosts || [])];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("bookmark")} ${esc(t("Save ki hui posts ({count})", { count: ids.length }))}</div>
    <p class="muted small" style="line-height:1.55;margin-bottom:12px">
      ${esc(t("Zyada se zyada {count} posts save rehti hain — usse zyada save karne par sabse purani hat jati hai.", { count: SAVED_POSTS_LIMIT }))}</p>
    <div data-saved-list>
      ${ids.length ? `<div class="empty">${t("Load ho raha hai…")}</div>`
        : `<div class="empty"><b>${t("Abhi koi post save nahi hai.")}</b><br>${t("Feed me kisi post par bookmark wala button dabao, wo yahan dikhegi.")}</div>`}
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  if (!ids.length) return;
  const listEl = $("[data-saved-list]", root);
  (async () => {
    const posts = [];
    for (const id of ids.slice(0, 50)) {
      const known = findKnownPost(id);
      if (known) { posts.push(known); continue; }
      try {
        const snap = await getDoc(doc(db, "posts", id));
        if (snap.exists()) {
          const post = normalizePost({ id: snap.id, ...snap.data() });
          extraPostsById.set(post.id, post);
          posts.push(post);
        } else posts.push({ id, missing: true });
      } catch (_) { posts.push({ id, missing: true }); }
    }
    if (!listEl.isConnected) return;
    listEl.innerHTML = `<div class="list">${posts.map((post) => {
      if (post.missing) {
        return `<div class="list-row saved-post-row">
          <span class="grow muted">${t("Ye post ab available nahi hai.")}</span>
          <button class="btn btn-ghost btn-sm" data-saved-remove="${esc(post.id)}">${t("Hatao")}</button></div>`;
      }
      const author = state.users.get(post.authorId);
      const thumb = postPhotos(post)[0]
        ? `<img class="avatar sm saved-post-thumb" src="${esc(previewUrl(postPhotos(post)[0].mediaUrl, 160))}" alt="" loading="lazy" />`
        : avatarHTML(author, "sm");
      return `<div class="list-row saved-post-row">
        <button type="button" class="grow saved-post-open" data-saved-open="${esc(post.id)}"
          style="display:flex;gap:10px;align-items:center;text-align:left;background:none;border:0;color:inherit;min-width:0">
          ${thumb}
          <span class="grow" style="min-width:0"><b>${nameHTML(author)}</b><br>
          <span class="muted small ellipsis" style="display:block">${esc(post.text || (post.mediaType === "video" ? t("Video") : t("Photo")))}</span></span>
        </button>
        <button class="btn btn-ghost btn-sm" data-saved-remove="${esc(post.id)}">${t("Hatao")}</button>
      </div>`;
    }).join("")}</div>`
      + (ids.length > 50
        ? `<p class="muted small" style="margin-top:10px">${esc(t("Abhi taaza 50 dikh rahe hain — kul {count} save hain.", { count: ids.length }))}</p>` : "");
    $$("[data-saved-open]", listEl).forEach((b) => b.onclick = () => {
      close();
      openPostFromNotification(b.dataset.savedOpen);
    });
    $$("[data-saved-remove]", listEl).forEach((b) => b.onclick = async () => {
      b.disabled = true;
      await toggleSavePost({ id: b.dataset.savedRemove });
      close();
      openSavedPosts();
    });
  })().catch(() => {
    if (listEl.isConnected) {
      listEl.innerHTML = `<div class="form-error">${t("Load nahi ho paya. Internet check karke dobara try karo.")}</div>`;
    }
  });
}

function openPostEditSheet(post) {
  const { root, close } = openModal(`
    <div class="modal-title">${icon("edit")} ${t("Post edit karo")}</div>
    <div class="field"><label>${t("Post ka text")}</label>
      <textarea class="input" data-post-edit-text maxlength="1000">${esc(post.text || "")}</textarea></div>
    <div data-post-edit-error></div>
    <button class="btn btn-primary btn-block" data-post-edit-save>${t("Save karo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  bindMentionInput($("[data-post-edit-text]", root), {
    allowedUids: () => post.visibility === "public" ? null : audience(),
  });
  $("[data-post-edit-save]", root).onclick = async (e) => {
    const text = $("[data-post-edit-text]", root).value.trim();
    if (!text && !post.mediaUrl) {
      $("[data-post-edit-error]", root).innerHTML =
        `<div class="form-error">${t("Text khaali nahi ho sakta — post delete karna hai to Post options se karo.")}</div>`;
      return;
    }
    e.target.disabled = true;
    try {
      const mentions = resolveMentions(text,
        post.visibility === "public" ? null : audience());
      const before = new Set(post.mentions || []);
      await updateDoc(doc(db, "posts", post.id), { text, edited: true, mentions, editedAt: serverTimestamp() });
      await notifyMentions(
        mentions.filter((uid) => !before.has(uid)),
        "post", [post.id], text);
      post.text = text;
      post.mentions = mentions;
      close();
      toast(t("Post edit ho gayi."));
      state.refresh();
    } catch (err) {
      $("[data-post-edit-error]", root).innerHTML =
        `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}

function openPostVisibilitySheet(post) {
  const current = isPublicPost(post) ? "public" : "friends";
  const options = [
    { id: "friends", icon: "lock", label: t("Sirf dost"), desc: t("Post sirf aapke doston ko dikhegi.") },
    { id: "public", icon: "globe", label: t("Public"), desc: t("Ye post YARI ke sab logged-in users ko dikhegi.") },
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("eye")} ${t("Post kaun dekh sakta hai?")}</div>
    ${options.map((o) => `
      <button class="setting-row" data-post-vis-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-post-vis-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.postVisPick;
    b.disabled = true;
    try {
      // Hamesha taazi audience bhejo: friend list badli ho (naya
      // dost juda / purana hata) to purani audience wali post naye
      // dost ko dikhti hi nahi thi. Wahi visibility dobara chunne
      // par bhi audience refresh ho jati hai. Rules author ko
      // audience update karne dete hain, dusre ko nahi.
      const nextAudience = audience();
      await updateDoc(doc(db, "posts", post.id),
        { visibility: value, audience: nextAudience });
      post.visibility = value;
      post.audience = nextAudience;
      close();
      toast(t("Setting save ho gayi."));
      state.refresh();
    } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

function openPostDownloadSheet(post) {
  const current = postDownloadOf(post);
  const options = [
    { id: "friends", icon: "users", label: t("Sirf dost"), desc: t("Sirf aapke dost is post ki photo original download kar sakte hain.") },
    { id: "public", icon: "globe", label: t("Koi bhi"), desc: t("Post dekhne wala koi bhi original download kar sakta hai.") },
    { id: "none", icon: "block", label: t("Koi bhi nahi"), desc: t("App me kisi ko is post ka download button nahi dikhega. Aap khud hamesha download kar sakte ho.") },
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("download")} ${t("Post kaun download kar sakta hai?")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Ye choice is post par bhi lagegi aur nayi posts ka default bhi ban jayegi.")}
    </p>
    ${options.map((o) => `
      <button class="setting-row" data-post-dl-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-post-dl-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.postDlPick;
    if (value === current) { close(); return; }
    try {
      await updateDoc(doc(db, "posts", post.id), { download: value });
      post.download = value;
      await updateSettings(state.user?.uid, { privacy: { postDownload: value } });
      close();
      state.refresh();
      toast(t("Setting save ho gayi."));
    } catch (err) { toast(friendlyError(err), true); }
  });
}

export function bindFeed(root) {
  // Naya feed DOM bind ho raha hai — purane DOM ke comment
  // listeners ab kisi kaam ke nahi, band karo.
  closeAllCommentListeners();
  const moreBtn = $("[data-feed-more]", root);
  if (moreBtn) moreBtn.onclick = () => {
    moreBtn.disabled = true;
    moreBtn.textContent = t("Load ho raha hai…");
    Promise.resolve(state.loadMoreFeed?.()).catch((err) => {
      toast(friendlyError(err), true);
      moreBtn.disabled = false;
      moreBtn.textContent = t("Aur posts dikhao");
    });
  };
  $$("[data-author]", root).forEach((b) => b.onclick = () => openUserProfile(b.dataset.author));
  // Media tap: ek tap = photo badi dekho (purana kaam), double
  // tap = dil pop + like (pehle se liked ho to unlike NAHI,
  // Instagram jaisa). Ek tap ko 300ms rokna padta hai warna
  // double-tap par viewer khul jata. Video par controls chalte
  // rahein, isliye wahan sirf dblclick par dil/like hai.
  $$("[data-post-media-wrap]", root).forEach((wrap) => {
    const postId = wrap.dataset.postMediaWrap;
    const popHeart = () => {
      const heart = wrap.querySelector(".like-heart-pop");
      if (!heart) return;
      heart.classList.remove("show");
      void heart.offsetWidth; // animation dobara chalane ke liye
      heart.classList.add("show");
      setTimeout(() => heart.classList.remove("show"), 750);
    };
    const doubleTapLike = () => {
      const post = findKnownPost(postId);
      if (!post) return;
      popHeart();
      if (!(post.likes || []).includes(state.user.uid)) {
        root.querySelector(
          `[data-post-like="${CSS.escape(postId)}"]`)?.click();
      }
    };
    let tapTimer = null;
    wrap.addEventListener("click", (e) => {
      const post = findKnownPost(postId);
      const photos = post ? postPhotos(post) : [];
      if (!post || !photos.length) return;
      const index = Number(e.target.closest("[data-post-photo-index]")
        ?.dataset.postPhotoIndex || 0);
      const photo = photos[index] || photos[0];
      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = null;
        doubleTapLike();
        return;
      }
      tapTimer = setTimeout(() => {
        tapTimer = null;
        openMediaViewer(photo.mediaUrl, "photo",
          t("{name} ki post", { name: userName(post.authorId) }),
          photo.fileName, { allowDownload: canDownloadPost(post) });
      }, 300);
    });
    wrap.addEventListener("dblclick", () => doubleTapLike());
  });
  // Comment preview ka pehla comment (cache me na ho to fetch).
  $$("[data-comment-preview]", root).forEach((el) =>
    loadCommentPreview(el.dataset.commentPreview, root));
  $$("[data-post-like]", root).forEach((b) => b.onclick = async () => {
    if (b.disabled) return;
    const post = findKnownPost(b.dataset.postLike);
    if (!post) return;
    const liked = (post.likes || []).includes(state.user.uid);
    // v3.0.5: dil turant badlo (server ka intezaar nahi), galti
    // ho to wapas purana kar do. Snapshot par poora feed dobara
    // nahi banta (main.js sirf like/count patch karta hai), isliye
    // post blink nahi karti aur khule comments bhi band nahi hote.
    const paintLike = (nowLiked) => {
      post.likes = nowLiked
        ? [...new Set([...(post.likes || []), state.user.uid])]
        : (post.likes || []).filter((uid) => uid !== state.user.uid);
      b.classList.toggle("liked", nowLiked);
      b.setAttribute("aria-pressed", String(nowLiked));
      const likeCount = b.querySelector("[data-like-count]");
      if (likeCount) {
        likeCount.textContent =
          post.likes.length ? String(post.likes.length) : "";
      }
    };
    paintLike(!liked);
    b.disabled = true;
    try {
      await updateDoc(doc(db, "posts", post.id), {
        likes: liked ? arrayRemove(state.user.uid) : arrayUnion(state.user.uid),
      });
      if (!liked) {
        try {
          await notify(post.authorId, "like", "Post pasand aayi",
            `${state.profile.name} ko aapki post pasand aayi.`, post.id);
        } catch (_) {}
      }
    } catch (err) { paintLike(liked); toast(friendlyError(err), true); }
    finally { b.disabled = false; }
  });
  $$("[data-post-menu]", root).forEach((b) => b.onclick = () => {
    const post = findKnownPost(b.dataset.postMenu);
    if (post) openPostMenu(post);
  });
  $$("[data-post-share]", root).forEach((b) => b.onclick = () => {
    const post = findKnownPost(b.dataset.postShare);
    if (post) openSharePost(post);
  });
  $$("[data-post-comments]", root).forEach((b) => b.onclick = () => toggleComments(b.dataset.postComments, root));
  $$("[data-post-save]", root).forEach((b) => b.onclick = () => {
    const post = findKnownPost(b.dataset.postSave);
    if (post) toggleSavePost(post);
  });
}

function openSharePost(post) {
  const url = `${location.origin}${location.pathname}?post=${encodeURIComponent(post.id)}`;
  const publicPost = isPublicPost(post);
  // Friends-only post ka caption/photo bahar share text me nahi
  // jayega. Link khulne par bhi rules permission check karenge.
  const shareText = publicPost
    ? (post.text || t("YARI par ye post dekho."))
    : t("YARI par ye post dekho.");
  const canReceive = (uid) => !blockedIds().has(uid)
    && (publicPost || uid === post.authorId
      || (post.audience || []).includes(uid));
  const friendProfiles = [...state.friends]
    .filter(canReceive)
    .map((uid) => state.users.get(uid)).filter(Boolean);
  const enc = encodeURIComponent;
  const platforms = [
    ["WhatsApp", `https://wa.me/?text=${enc(`${shareText}\n${url}`)}`],
    ["Telegram", `https://t.me/share/url?url=${enc(url)}&text=${enc(shareText)}`],
    ["Facebook", `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`],
    ["X", `https://twitter.com/intent/tweet?text=${enc(shareText)}&url=${enc(url)}`],
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("share")} ${t("Share")}</div>
    <div class="share-actions">
      <button type="button" class="btn btn-primary btn-block" data-share-native>${icon("share")} ${t("Dusre apps me share karo")}</button>
      <button type="button" class="btn btn-ghost btn-block" data-share-copy>${icon("link")} ${t("Link copy karo")}</button>
      <div class="share-platforms">
        ${platforms.map(([name, href]) =>
          `<a class="btn btn-ghost btn-sm" href="${esc(href)}" target="_blank" rel="noopener">${esc(name)}</a>`).join("")}
      </div>
      <input class="input" data-share-link readonly value="${esc(url)}" aria-label="${esc(t("Link copy karo"))}" />
    </div>
    ${publicPost ? "" : `<p class="muted small" style="line-height:1.55;margin:12px 0">${t("Ye sirf-doston wali post hai. Link sirf wahi khol payega jise ye post dikhti hai.")}</p>`}
    <div class="section-title" style="margin-top:16px">${t("Kis dost ko bhejun?")}</div>
    ${friendProfiles.length ? `
    <input class="input" data-share-search type="search" placeholder="${esc(t("Dost search karo…"))}" style="margin-bottom:10px" />
    <div class="list">
      ${friendProfiles.map((p) => `
        <button class="list-row" data-share-to="${esc(p.uid)}">
          ${avatarHTML(p, "sm")}
          <span class="grow"><b>${nameHTML(p)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
          <span class="muted">${t("Bhejo")}</span>
        </button>`).join("")}
    </div>` : `<p class="muted small">${publicPost
      ? t("Share karne ke liye pehle dost banao.")
      : t("Ye sirf-doston wali post hai — ye sirf unhi doston ko share ho sakti hai jinhe ye post dikhti hai.")}</p>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Cancel")}</button>`);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast(t("Post link copy ho gaya."));
    } catch (_) {
      const input = $("[data-share-link]", root);
      input?.focus();
      input?.select();
      toast(t("Copy nahi hua — link upar se khud copy kar lo."), true);
    }
  };
  $("[data-share-copy]", root).onclick = copyLink;
  $("[data-share-link]", root).onclick = (e) => e.currentTarget.select();
  $("[data-share-native]", root).onclick = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: "YARI", text: shareText, url });
        close();
        return;
      } catch (err) {
        if (err?.name === "AbortError") return;
      }
    }
    await copyLink();
  };
  const search = $("[data-share-search]", root);
  if (search) search.oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$("[data-share-to]", root).forEach((b) => {
      b.classList.toggle("hidden", !!q && !b.textContent.toLowerCase().includes(q));
    });
  };
  $$("[data-share-to]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      const convId = await ensureDM(b.dataset.shareTo);
      const conv = state.conversations.find((c) => c.id === convId) ||
        { id: convId, type: "dm", members: [state.user.uid, b.dataset.shareTo], mutedBy: [] };
      const label = `Post share ki (${userName(post.authorId)}): ${post.text || ""}\n${url}`.trim();
      const photos = postPhotos(post);
      if (photos.length) {
        for (let i = 0; i < photos.length; i++) {
          await sendMessage(conv, {
            text: i === 0 ? label : "", type: "photo",
            mediaUrl: photos[i].mediaUrl,
            mediaPublicId: photos[i].mediaPublicId || "",
            fileName: photos[i].fileName || "",
            fileSize: photos[i].fileSize || 0,
          });
        }
      } else {
        // Purani video/text post: video forward nahi hoga, sirf link.
        await sendMessage(conv, { text: label });
      }
      toast(t("Post dost ko bhej di."));
      close();
    } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

// Comment delete = uske replies bhi, aur commentCount race-safe
// (v2.3.0 #22). Pehle: sirf parent delete hota tha (replies
// orphan, count me bache rehte) aur count purani local value se
// absolute likha jata tha — do log ek saath delete/comment karein
// to ginti galat ho jati thi. Ab:
//  - Replies pehle, phir parent (server se taaza list, sirf
//    screen wali nahi — nayi reply bhi saaf hogi).
//  - Har delete ek batch me: comment delete + post par
//    commentCount increment(-1) + lastCommentActionId wahi
//    comment (v2.3.0 rules count sirf isi batch me ghatne dete
//    hain; increment(-N) ek saath rules rok dete).
//  - Post-author apni post ke dusro ke comment/reply bhi delete
//    kar sakta hai (rules). Comment-author dusre ke reply ko
//    nahi hata sakta — wo reply orphan reh jayegi lekin count
//    sirf utna ghatega jitna asal delete hua, jhooth nahi.
//  - Purani post par commentCount field na ho ya ginti 0 par
//    atki ho to count wala batch fail hoga; tab comment akela
//    delete karo (delete ki ijazat rules dete hain) — count
//    purana reh sakta hai, lekin comment atka nahi rahega.
export async function deleteCommentWithReplies(postId, commentId, known = []) {
  let replies = known.filter((c) => c.parentId === commentId);
  try {
    const snap = await getDocs(query(
      collection(db, "posts", postId, "comments"),
      where("parentId", "==", commentId), limit(200)));
    const byId = new Map(replies.map((c) => [c.id, c]));
    snap.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
    replies = [...byId.values()];
  } catch (_) { /* screen wali list se kaam chalao */ }
  const targets = [...replies.map((c) => c.id), commentId];
  let deleted = 0;
  let parentError = null;
  for (const id of targets) {
    const commentRef = doc(db, "posts", postId, "comments", id);
    try {
      const batch = writeBatch(db);
      batch.delete(commentRef);
      batch.update(doc(db, "posts", postId), {
        commentCount: increment(-1), lastCommentActionId: id,
      });
      await batch.commit();
      deleted += 1;
    } catch (err) {
      // Count wala hissa fail hua ho sakta hai (purani post) —
      // comment akela delete karke dekho. Wo bhi fail ho to asal
      // wajah wahi hai (permission), use hi aage batao.
      try {
        await deleteDoc(commentRef);
        deleted += 1;
      } catch (err2) {
        if (id === commentId) parentError = err2;
        // Reply delete na ho paya (dusre ka hai) — aage badho.
      }
    }
  }
  if (parentError) throw parentError;
  return deleted;
}

function toggleComments(postId, root) {
  const holder = root.querySelector(`[data-comments-holder="${CSS.escape(postId)}"]`);
  if (!holder) return;
  const toggleBtn = root.querySelector(
    `[data-post-comments="${CSS.escape(postId)}"]`);
  if (!holder.classList.contains("hidden")) {
    holder.classList.add("hidden");
    toggleBtn?.setAttribute("aria-expanded", "false");
    closeCommentListener(postId);
    return;
  }
  toggleBtn?.setAttribute("aria-expanded", "true");
  // Khula hua hissa screen par lao (neeche chhupa na rahe);
  // input par khud focus nahi — keyboard uchhal kar layout
  // bigad deta tha.
  requestAnimationFrame(() => holder.scrollIntoView(
    { behavior: "smooth", block: "nearest" }));
  // Isi post ka purana listener (purane DOM wala) bacha ho to
  // pehle band karo, warna do listener ek saath chalenge.
  closeCommentListener(postId);
  holder.classList.remove("hidden");
  holder.innerHTML = `
    <div class="comments" data-comments-list><div class="muted small">${t("Comments load ho rahe hain…")}</div></div>
    <form class="comment-form" data-comment-form>
      ${avatarHTML(state.profile, "sm")}
      <textarea class="input grow auto-grow" data-comment-input rows="1" maxlength="500" placeholder="${esc(t("Comment likho…"))}" aria-label="${esc(t("Comment likho…"))}"></textarea>
      <button class="btn btn-primary btn-sm" type="submit">${t("Bhejo")}</button>
    </form>`;
  const commentInput = holder.querySelector("[data-comment-input]");
  bindMentionInput(commentInput, {
    allowedUids: () => {
      const post = findKnownPost(postId);
      return post?.visibility === "public" ? null : audience();
    },
  });
  bindAutoGrow(commentInput, 150);
  // Enter = bhejo, Shift+Enter = nayi line (box khud bada hoga).
  commentInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      holder.querySelector("[data-comment-form]")?.requestSubmit();
    }
  });
  const listEl = holder.querySelector("[data-comments-list]");
  const q = query(collection(db, "posts", postId, "comments"), orderBy("createdAt", "asc"), limitToLast(200));
  let latestComments = [];
  // Latest 200 se purane comments "Purane comments dikhao" se
  // page-page karke aayenge (pehle wo pahunch se bahar the).
  let olderComments = [];
  let olderLoading = false;
  let olderExhausted = false;
  const allComments = () => {
    const byId = new Map();
    [...olderComments, ...latestComments].forEach((c) => byId.set(c.id, c));
    return [...byId.values()]
      .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
  };
  const paintComments = (rawComments) => {
    const comments = allComments();
    if (!listEl.isConnected) return;
    // Top-level comments aur unke replies alag karo.
    const tops = comments.filter((c) => !c.parentId);
    const repliesOf = (id) => comments.filter((c) => c.parentId === id);
    // Preview cache bhi yahi se taaza — pehla comment delete ho
    // jaye to feed par purana preview atka na rahe.
    commentPreviewCache.set(postId, tops[0]
      ? { authorId: tops[0].authorId, text: tops[0].text || "" } : null);
    // Post-author apni post ke har comment ko hata sakta hai
    // (v2.3.0 rules) — button use bhi dikhe, sirf comment wale
    // ko nahi.
    const postAuthorId = findKnownPost(postId)?.authorId;
    const commentRow = (c, isReply = false) => {
      const author = state.users.get(c.authorId);
      const canDelete = c.authorId === state.user.uid
        || postAuthorId === state.user.uid;
      return `
      <div class="comment${isReply ? " comment-reply" : ""}">
        ${avatarHTML(author, "sm")}
        <div class="bubble-c grow">
          <b>${c.authorId === state.user.uid ? esc(t("Aap")) + verifiedBadge(state.profile) : nameHTML(author)}</b>
          <span class="muted small"> · ${esc(fmtAgo(c.createdAt))}</span>
          <div>${richTextHTML(c.text, c.mentions)}</div>
          <div class="comment-acts">
            ${!isReply ? `<button class="muted small comment-act" data-reply-to="${esc(c.id)}"><b>${t("Reply")}</b></button>` : ""}
            ${canDelete ? `<button class="muted small comment-act" data-comment-delete="${esc(c.id)}"><b>${t("Delete")}</b></button>` : ""}
          </div>
        </div>
      </div>`;
    };
    const mayHaveOlder = !olderExhausted
      && (latestComments.length >= 200
        || (findKnownPost(postId)?.commentCount || 0) > comments.length);
    listEl.innerHTML = (mayHaveOlder
        ? `<button type="button" class="btn btn-ghost btn-sm btn-block comments-older-btn" data-comments-older ${olderLoading ? "disabled" : ""} style="margin-bottom:10px">${olderLoading ? t("Load ho raha hai…") : t("Purane comments dikhao")}</button>`
        : "")
      + (tops.length
        ? tops.map((c) => commentRow(c) + repliesOf(c.id).map((r) => commentRow(r, true)).join("")).join("")
        : `<div class="muted small">${t("Abhi koi comment nahi. Pehla comment aap karo!")}</div>`);
    const olderBtn = listEl.querySelector("[data-comments-older]");
    if (olderBtn) olderBtn.onclick = async () => {
      const oldest = comments[0];
      if (!oldest?.createdAt || olderLoading) return;
      olderLoading = true;
      paintComments(latestComments);
      try {
        const snap = await getDocs(query(
          collection(db, "posts", postId, "comments"),
          orderBy("createdAt", "asc"),
          endBefore(oldest.createdAt), limitToLast(200)));
        const fetched = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (fetched.length < 200) olderExhausted = true;
        const byId = new Map(olderComments.map((c) => [c.id, c]));
        fetched.forEach((c) => byId.set(c.id, c));
        olderComments = [...byId.values()];
      } catch (err) {
        toast(friendlyError(err), true);
      } finally {
        olderLoading = false;
        if (listEl.isConnected) paintComments(latestComments);
      }
    };

    $$("[data-comment-delete]", listEl).forEach((b) => b.onclick = async () => {
      if (b.disabled) return;
      b.disabled = true;
      try {
        await deleteCommentWithReplies(postId, b.dataset.commentDelete, comments);
      } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    });
    $$("[data-reply-to]", listEl).forEach((b) => b.onclick = () => {
      const input = holder.querySelector("[data-comment-input]");
      input.dataset.parentId = b.dataset.replyTo;
      const parent = comments.find((c) => c.id === b.dataset.replyTo);
      input.placeholder = t("{name} ko reply…", { name: userName(parent?.authorId) });
      input.focus();
    });
  };
  const unsub = onSnapshot(q, (snap) => {
    // Holder DOM se hat gaya (feed re-render / dusra tab) to
    // listener khud band kar do — detached DOM par likhna aur
    // reads kharch karna dono band.
    if (!listEl.isConnected) { closeCommentListener(postId); return; }
    latestComments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    paintComments(latestComments);
    // Comment karne wale dost na bhi hon (public post) to naam/
    // photo on-demand lao, aane par yahi list dobara banao —
    // poora view re-render karne se khule comments band ho jate.
    const missing = [...new Set(latestComments.map((c) => c.authorId))]
      .filter((uid) => uid && !state.users.has(uid));
    if (missing.length && state.ensureUsers) {
      const snapshotAt = latestComments;
      state.ensureUsers(missing, { rerender: false }).then(() => {
        if (listEl.isConnected && latestComments === snapshotAt) {
          paintComments(latestComments);
        }
      }).catch(() => {});
    }
  }, (err) => {
    if (!listEl.isConnected) { closeCommentListener(postId); return; }
    // Pehle se load comments error par gayab na hon (offline
    // jhatke par poori list mit jati thi) — wahi dikhte rahein,
    // band karke dobara kholne par listener phir lagega.
    if (latestComments.length) return;
    listEl.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
  });
  commentUnsubs.set(postId, unsub);

  holder.querySelector("[data-comment-form]").onsubmit = async (e) => {
    e.preventDefault();
    const input = holder.querySelector("[data-comment-input]");
    const text = input.value.trim();
    if (!text) return;
    const parentId = input.dataset.parentId || null;
    const submitBtn = holder.querySelector("[data-comment-form] button[type=submit]");
    if (submitBtn?.disabled) return;
    if (submitBtn) submitBtn.disabled = true;
    try {
      // Comment + count + rate-limit ek hi batch me (v2.3.0
      // rules: commentCount +1 sirf usi batch me jisme asal
      // comment bana ho, lastCommentActionId wahi comment, aur
      // rlCommentAt 3 second wala cooldown).
      const knownPost = findKnownPost(postId);
      const mentions = resolveMentions(text,
        knownPost?.visibility === "public" ? null : audience());
      const commentRef = doc(collection(db, "posts", postId, "comments"));
      const batch = writeBatch(db);
      batch.set(commentRef, {
        authorId: state.user.uid, text, parentId, mentions,
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, "posts", postId), {
        commentCount: increment(1), lastCommentActionId: commentRef.id,
      });
      batch.set(privateStateRef(state.user.uid),
        { rlCommentAt: serverTimestamp() }, { merge: true });
      try {
        await batch.commit();
      } catch (err) {
        if (err?.code !== "permission-denied") throw err;
        // Purani post par commentCount field hi na ho to count
        // wala hissa rules rok dete hain aur comment bhi ruk
        // jata. Tab comment + rate-limit akela bhejo (rules use
        // dete hain); count purana reh sakta hai. Block/cooldown
        // wali permission-denied par ye bhi fail hoga aur asal
        // error hi dikhega.
        const retry = writeBatch(db);
        retry.set(commentRef, {
          authorId: state.user.uid, text, parentId, mentions,
          createdAt: serverTimestamp(),
        });
        retry.set(privateStateRef(state.user.uid),
          { rlCommentAt: serverTimestamp() }, { merge: true });
        await retry.commit();
      }
      input.value = "";
      fitAutoGrow(input, 150);
      delete input.dataset.parentId;
      input.placeholder = t("Comment likho…");
      let authorId = findKnownPost(postId)?.authorId;
      if (!authorId) {
        try {
          authorId = (await getDoc(doc(db, "posts", postId))).data()?.authorId;
        } catch (_) {}
      }
      // Notification sahi bande ko: reply hai to jis comment par
      // reply kiya uske author ko, warna post author ko. Dono ek
      // hi bande hon to ek hi notification (notify khud ko bhi
      // nahi bhejta).
      const parentAuthorId = parentId
        ? allComments().find((c) => c.id === parentId)?.authorId : null;
      const notifyTo = parentAuthorId || authorId;
      if (notifyTo) {
        try {
          await notify(notifyTo, "comment", "Post par comment",
            `${state.profile.name}: ${text.slice(0, 80)}`, postId);
        } catch (_) {}
      }
      await notifyMentions(
        mentions.filter((uid) => uid !== notifyTo),
        "comment", [postId, commentRef.id], text);
    } catch (err) { toast(friendlyError(err), true); }
    finally { if (submitBtn) submitBtn.disabled = false; }
  };
}

// ---------- Home ----------

export function renderHome(el) {
  const me = state.user.uid;
  const onlineFriends = [...state.friends]
    .map((uid) => state.users.get(uid))
    .filter((p) => p && isOnline(p));
  // Block kiye user ki DM home ki haal-ki-chats aur unread ginti
  // me bhi nahi aayegi (chat list/badge jaisa hi filter).
  const visibleConvs = state.conversations.filter((c) => !isBlockedDM(c));
  const recent = [...visibleConvs]
    .sort((a, b) => toMillis(b.lastMessageAt) - toMillis(a.lastMessageAt))
    .slice(0, 3);
  const unreadTotal = visibleConvs.reduce(
    (sum, c) => sum + (c.unread?.[me] || 0), 0);
  const hour = new Date().getHours();
  const greet = hour < 5 ? t("Namaste") : hour < 12 ? t("Suprabhat") : hour < 17 ? t("Namaste") : t("Shubh sandhya");

  el.innerHTML = `
    <div class="greeting">${greet}, ${esc(state.profile.name.split(" ")[0])}</div>
    <p class="muted" style="margin-bottom:14px">
      ${esc(unreadTotal ? t("{count} naye message aapka intezaar kar rahe hain.", { count: unreadTotal }) : t("Doston ke saath judne ka sahi time hai."))}
    </p>
    ${storiesRowHTML()}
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
              ? groupAvatarHTML(c)
              : avatarHTML(state.users.get(c.members.find((m) => m !== me)))}
            <span class="grow">
              <span class="list-name ellipsis" style="display:block">${convTitleHTML(c)}</span>
              <span class="list-sub ellipsis" style="display:block">${esc(localizedLastMessage(c) || t("Chat shuru karo"))}</span>
            </span>
            ${(c.unread?.[me] || 0) ? `<span class="unread-pill">${c.unread[me]}</span>` : `<span class="time-label">${esc(fmtTime(c.lastMessageAt))}</span>`}
          </button>`).join("")}
      </div>` : ""}
    <div class="section-title">${t("Feed")}</div>
    ${feedComposerHTML()}
    ${feedHTML(true)}
  `;

  bindStories(el);
  bindFeedComposer(el);
  bindFeed(el);
  $$("[data-qa]", el).forEach((b) => b.onclick = () => {
    state.navigate(b.dataset.qa);
  });
  $$("[data-open-chat]", el).forEach((b) => b.onclick = () => state.openChat(b.dataset.openChat));
  $$("[data-online-friend]", el).forEach((b) => b.onclick = async () => {
    try { state.openChat(await ensureDM(b.dataset.onlineFriend)); }
    catch (err) { toast(friendlyError(err), true); }
  });
}
