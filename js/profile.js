// YARI — meri profile, edit profile, settings (theme, privacy,
// password change, blocked list, shortcut/install, about).

import {
  auth, db, doc, updateDoc, EmailAuthProvider, reauthenticateWithCredential,
  updatePassword,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, fmtAgo, toast, openModal, friendlyError,
  icon, validateFile, uploadFile, prepareUpload, safeFileName,
} from "./core.js";
import { logout, usernameToEmail } from "./auth.js";
import {
  localUsageText, handleDownloadMyData, clearDeviceData, offlineCacheOn,
} from "./local-data.js";
import { unblockUser } from "./friends.js";
import { feedHTML, bindFeed } from "./social.js";

export function currentTheme() {
  return document.documentElement.dataset.theme || "dark";
}
export function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("yari-theme", theme); } catch (_) {}
}

export function renderProfile(el) {
  const p = state.profile;
  const myPosts = state.posts.filter((post) => post.authorId === state.user.uid);
  const blockedProfiles = (p.blocked || [])
    .map((uid) => state.users.get(uid)).filter(Boolean);
  const dark = currentTheme() === "dark";

  el.innerHTML = `
    <div class="profile-hero">
      <div class="cover" ${p.coverURL ? `style="background-image:url('${esc(p.coverURL)}')"` : ""}></div>
      <div class="profile-body">
        ${avatarHTML(p, "lg")}
        <div class="profile-name">${esc(p.name)}</div>
        <div class="muted">@${esc(p.username)}</div>
        ${p.bio ? `<p style="margin-top:10px;line-height:1.55">${esc(p.bio)}</p>` : ""}
        <div class="profile-stats">
          <div><b>${state.friends.size}</b><span>Dost</span></div>
          <div><b>${myPosts.length}</b><span>Posts</span></div>
          <div><b>${p.createdAt ? esc(fmtAgo(p.createdAt).replace(" pehle", "")) : "—"}</b><span>YARI par</span></div>
        </div>
        <button class="btn btn-primary btn-block" data-edit-profile style="margin-top:16px">${icon("edit")} Profile badlo</button>
      </div>
    </div>

    <div class="section-title">Settings</div>
    <div class="card">
      <div class="setting-row">${icon(dark ? "moon" : "sun")}
        <span class="grow"><b>Dark mode</b><br><span class="muted small">Aankhon ke liye aaramdayak gehra theme</span></span>
        <label class="switch"><input type="checkbox" data-theme-toggle ${dark ? "checked" : ""} /><span class="track"></span></label>
      </div>
      <div class="setting-row">${icon("eye")}
        <span class="grow"><b>Last seen dikhao</b><br><span class="muted small">Band karne par doston ko online/last seen nahi dikhega</span></span>
        <label class="switch"><input type="checkbox" data-privacy-lastseen ${p.privacy?.showLastSeen === false ? "" : "checked"} /><span class="track"></span></label>
      </div>
      <div class="setting-row">${icon("search")}
        <span class="grow"><b>Search me dikho</b><br><span class="muted small">Band karne par sirf exact username likhne par miloge</span></span>
        <label class="switch"><input type="checkbox" data-privacy-discoverable ${p.privacy?.discoverable === false ? "" : "checked"} /><span class="track"></span></label>
      </div>
      <button class="setting-row" data-change-password>${icon("lock")}
        <span class="grow"><b>Password badlo</b><br><span class="muted small">Kuch bhi naya password rakho, kam se kam 6 characters</span></span></button>
      <button class="setting-row" data-blocked-list>${icon("block")}
        <span class="grow"><b>Blocked users</b><br><span class="muted small">${blockedProfiles.length} user block hai</span></span></button>
      <button class="setting-row" data-install>${icon("phone")}
        <span class="grow"><b>Home screen par shortcut banao</b><br><span class="muted small">YARI ko app ki tarah phone par lagao</span></span></button>
      <button class="setting-row" data-about>${icon("info")}
        <span class="grow"><b>YARI ke baare me</b><br><span class="muted small">Features aur seemayein (limitations)</span></span></button>
      <button class="setting-row" data-logout style="color:#f87171">${icon("logout")}
        <span class="grow"><b>Logout</b></span></button>
    </div>

    <div class="section-title">Mera data is device par</div>
    <div class="card">
      <div class="setting-row">${icon("phone")}
        <span class="grow"><b>Data pehle is device par save hota hai</b><br>
        <span class="muted small">${offlineCacheOn
          ? "Chat, messages aur dekhi hui photos is phone/browser me save rehte hain — bina internet ke bhi purani chat padh sakte ho. Offline bheja message internet aate hi khud chala jayega."
          : "Is browser me offline cache ON nahi ho paya (shayad private/incognito mode hai). Online sab chalega, lekin bina internet purani chat nahi dikhegi."}</span><br>
        <span class="muted small" data-local-usage>Jagah naap rahe hain…</span></span>
      </div>
      <button class="setting-row" data-download-data>${icon("download")}
        <span class="grow"><b>Mera data download karo</b><br><span class="muted small">Apni profile, apne messages aur posts ki ek JSON file</span></span></button>
      <button class="setting-row" data-clear-device style="color:#f87171">${icon("trash")}
        <span class="grow"><b>Device se local data saaf karo</b><br><span class="muted small">Is device se cache/drafts hatenge aur logout ho jayega. Account aur chats server par rahengi, dobara login par wapas aa jayengi.</span></span></button>
    </div>

    <div class="section-title">Meri posts</div>
    ${myPosts.length ? "" : `<div class="empty">Abhi koi post nahi ki. Home tab se pehli post karo!</div>`}
    <div data-my-posts></div>
  `;

  const postsHolder = $("[data-my-posts]", el);
  if (myPosts.length) {
    const original = state.posts;
    state.posts = myPosts;
    postsHolder.innerHTML = feedHTML();
    bindFeed(postsHolder);
    state.posts = original;
  }

  $("[data-edit-profile]", el).onclick = openEditProfile;
  $("[data-theme-toggle]", el).onchange = (e) => {
    setTheme(e.target.checked ? "dark" : "light");
    state.refresh();
  };
  const savePrivacy = async (key, value) => {
    try {
      await updateDoc(doc(db, "users", state.user.uid), { [`privacy.${key}`]: value });
      toast("Setting save ho gayi.");
    } catch (err) { toast(friendlyError(err), true); state.refresh(); }
  };
  $("[data-privacy-lastseen]", el).onchange = (e) => savePrivacy("showLastSeen", e.target.checked);
  $("[data-privacy-discoverable]", el).onchange = (e) => savePrivacy("discoverable", e.target.checked);
  $("[data-change-password]", el).onclick = openChangePassword;
  $("[data-blocked-list]", el).onclick = () => openBlockedList(blockedProfiles);
  $("[data-install]", el).onclick = openInstallHelp;
  $("[data-about]", el).onclick = openAbout;
  $("[data-logout]", el).onclick = async () => {
    try { await logout(); toast("Logout ho gaya. Phir milenge!"); }
    catch (err) { toast(friendlyError(err), true); }
  };
  $("[data-download-data]", el).onclick = (e) => handleDownloadMyData(e.currentTarget);
  $("[data-clear-device]", el).onclick = async () => {
    try { await clearDeviceData(); }
    catch (err) { toast(friendlyError(err), true); }
  };
  // Device par kitni jagah use ho rahi hai — async naap kar bhar do.
  localUsageText().then((text) => {
    const usageEl = $("[data-local-usage]", el);
    if (usageEl?.isConnected) usageEl.textContent = text;
  }).catch(() => {});
}

function openEditProfile() {
  const p = state.profile;
  const { root, close } = openModal(`
    <div class="modal-title">Profile badlo</div>
    <div class="field"><label>Poora naam</label>
      <input class="input" data-p-name maxlength="60" value="${esc(p.name)}" /></div>
    <div class="field"><label>Username</label>
      <input class="input" value="@${esc(p.username)}" disabled />
      <div class="hint">Username badla nahi ja sakta — yahi aapki pehchan hai, aur har username sirf ek hi hota hai.</div></div>
    <div class="field"><label>Bio</label>
      <textarea class="input" data-p-bio maxlength="160" placeholder="Ek line apne baare me">${esc(p.bio || "")}</textarea></div>
    <div class="field"><label>Profile photo</label>
      <input class="input" type="file" accept="image/*" data-p-photo /></div>
    <div class="field"><label>Cover photo</label>
      <input class="input" type="file" accept="image/*" data-p-cover /></div>
    <div data-p-error></div>
    <button class="btn btn-primary btn-block" data-p-save>Save karo</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $("[data-p-save]", root).onclick = async (e) => {
    const name = $("[data-p-name]", root).value.trim();
    const errBox = $("[data-p-error]", root);
    if (name.length < 2) { errBox.innerHTML = `<div class="form-error">Naam kam se kam 2 characters ka rakho.</div>`; return; }
    e.target.disabled = true;
    e.target.textContent = "Save ho raha hai…";
    try {
      const updates = { name, bio: $("[data-p-bio]", root).value.trim() };
      const photo = $("[data-p-photo]", root).files[0];
      const cover = $("[data-p-cover]", root).files[0];
      if (photo) {
        validateFile(photo);
        const prepared = await prepareUpload(photo, { maxDim: 512 });
        updates.photoURL = await uploadFile(
          `users/${state.user.uid}/profile_${Date.now()}_${safeFileName(prepared.name)}`, prepared);
      }
      if (cover) {
        validateFile(cover);
        const prepared = await prepareUpload(cover, { maxDim: 1280 });
        updates.coverURL = await uploadFile(
          `users/${state.user.uid}/cover_${Date.now()}_${safeFileName(prepared.name)}`, prepared);
      }
      await updateDoc(doc(db, "users", state.user.uid), updates);
      toast("Profile update ho gayi.");
      close();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = "Save karo";
    }
  };
}

function openChangePassword() {
  const { root, close } = openModal(`
    <div class="modal-title">Password badlo</div>
    <div class="field"><label>Abhi wala password</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-old autocomplete="current-password" />
        <button type="button" class="pw-toggle" data-pw>Dikhao</button>
      </div></div>
    <div class="field"><label>Naya password</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-new autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>Dikhao</button>
      </div>
      <div class="hint">Kuch bhi rakho — letters, numbers, symbols. Kam se kam 6 characters (Firebase ki shart).</div></div>
    <div class="field"><label>Naya password dobara</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-new2 autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>Dikhao</button>
      </div></div>
    <div data-cp-error></div>
    <button class="btn btn-primary btn-block" data-cp-save>Password badal do</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $$("[data-pw]", root).forEach((btn) => btn.onclick = () => {
    const input = btn.parentElement.querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "Chhupao" : "Dikhao";
  });
  $("[data-cp-save]", root).onclick = async (e) => {
    const oldPw = $("[data-cp-old]", root).value;
    const newPw = $("[data-cp-new]", root).value;
    const newPw2 = $("[data-cp-new2]", root).value;
    const errBox = $("[data-cp-error]", root);
    if (newPw.length < 6) { errBox.innerHTML = `<div class="form-error">Naya password kam se kam 6 characters ka rakho.</div>`; return; }
    if (newPw !== newPw2) { errBox.innerHTML = `<div class="form-error">Dono naye password ek jaise nahi hain.</div>`; return; }
    e.target.disabled = true;
    try {
      const cred = EmailAuthProvider.credential(usernameToEmail(state.profile.username), oldPw);
      await reauthenticateWithCredential(auth.currentUser, cred);
      await updatePassword(auth.currentUser, newPw);
      toast("Password badal gaya. Agli baar naye password se login karna.");
      close();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}

function openBlockedList(blockedProfiles) {
  const { root } = openModal(`
    <div class="modal-title">Blocked users (${blockedProfiles.length})</div>
    ${blockedProfiles.length ? blockedProfiles.map((p) => `
      <div class="row" style="padding:9px 0;border-bottom:1px solid var(--border)">
        ${avatarHTML(p, "sm")}
        <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
        <button class="btn btn-ghost btn-sm" data-unblock="${esc(p.uid)}">Unblock</button>
      </div>`).join("")
      : `<div class="empty">Koi block nahi hai. Achhi baat hai!</div>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Band karo</button>`);
  $$("[data-unblock]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await unblockUser(b.dataset.unblock); b.textContent = "Ho gaya"; }
    catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

export function openInstallHelp() {
  const canInstall = !!window.__yariInstallPrompt;
  const { root, close } = openModal(`
    <div class="modal-title">${icon("phone")} Home screen par shortcut</div>
    <p style="line-height:1.65;margin-bottom:12px">
      YARI ko phone par asli app ki tarah lagaya ja sakta hai — home screen par icon
      aa jayega, tap karte hi khul jayega, browser ki patti bhi nahi dikhegi.
    </p>
    ${canInstall ? `<button class="btn btn-primary btn-block" data-do-install>Abhi install karo</button>
      <p class="muted small" style="margin:12px 0">Ya khud bhi kar sakte ho:</p>` : ""}
    <ol class="setup-steps">
      <li>Chrome me YARI ka link kholo.</li>
      <li>Upar right corner me <b>⋮ (teen dot)</b> menu dabao.</li>
      <li><b>"Add to Home screen"</b> ya <b>"Install app"</b> choose karo.</li>
      <li>Naam <b>YARI</b> rehne do, <b>Add / Install</b> dabao.</li>
      <li>Home screen par YARI ka icon aa jayega. Bas!</li>
    </ol>
    <p class="muted small" style="line-height:1.55">
      iPhone (Safari) par: Share button → "Add to Home Screen".
      Shortcut banne ke baad bhi login wahi rahega, dobara password nahi maangega
      (jab tak logout na karo).
    </p>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Samajh gaya</button>`);
  const btn = $("[data-do-install]", root);
  if (btn) btn.onclick = async () => {
    const prompt = window.__yariInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === "accepted") {
      toast("YARI install ho gaya! Home screen par dekho.");
      window.__yariInstallPrompt = null;
      close();
    }
  };
}

function openAbout() {
  openModal(`
    <div class="modal-title">YARI ke baare me</div>
    <p style="line-height:1.65;margin-bottom:12px">
      <b>YARI</b> doston ke liye private social app hai — private chat, group chat,
      photo/video/file, doston ki feed aur 24 ghante ki stories. Ye Chrome me chalta hai,
      home screen par shortcut bana kar app ki tarah use kar sakte ho.
    </p>
    <div class="section-title" style="margin-top:6px">Saaf-saaf seemayein</div>
    <ul class="setup-steps">
      <li><b>Data pehle aapke apne device par save hota hai</b> — chat aur dekhi
          hui photos phone me rehte hain, bina internet ke bhi padh sakte ho.
          Dost tak message pahunchane ke liye data Firebase se sync bhi hota hai.
          Profile → "Mera data is device par" me data download ya device se
          saaf kar sakte ho.</li>
      <li>Messages <b>end-to-end encrypted nahi</b> hain. Data Firebase (Google) par
          surakshit rules ke saath rehta hai, lekin app admin database dekh sakta hai.</li>
      <li>Background push notification nahi hai — notification app ke andar dikhta hai.</li>
      <li>Voice/video calling is version me nahi hai.</li>
      <li>Password bhool jao to email recovery nahi hai (login username se hota hai);
          admin ko Firebase Console se reset karna padega.</li>
      <li>Photo bhejne se pehle khud chhoti ho jati hai (15 MB tak ki photo chalegi). Video 20 MB aur file 10 MB tak bhej sakte ho — free storage hai, chhote video bhejo.</li>
    </ul>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:8px">Band karo</button>`);
}
