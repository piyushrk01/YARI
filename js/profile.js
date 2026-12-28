// YARI — meri profile, edit profile, settings (language, theme,
// privacy, notifications, chat pasand, password, blocked list,
// shortcut/install, about).
//
// Saari settings js/settings.js se jaati hain: updateSettings()
// device + account dono me save karta hai aur language/theme turant
// laga deta hai, isliye logout/login ke baad bhi pasand waisi hi
// rehti hai. Yahan direct updateDoc se theme/privacy nahi likhte.

import {
  auth, db, doc, updateDoc, EmailAuthProvider, reauthenticateWithCredential,
  updatePassword,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, toast, openModal, friendlyError,
  icon, toMillis, fmtAgo, confirmModal,
} from "./core.js";
import {
  listDevices, activeDevices, removeDevice, getDeviceId, MAX_DEVICES,
} from "./devices.js";
import { uploadMedia, validateFile, previewUrl } from "./media.js";
import { THEMES, currentTheme } from "./themes.js";
import { t, LANGUAGES, languageLocale } from "./i18n.js";
import { getSettings, updateSettings } from "./settings.js";
import { logout, usernameToEmail } from "./auth.js";
import {
  localUsageText, handleDownloadMyData, clearDeviceData, offlineCacheOn,
} from "./local-data.js";
import { unblockUser } from "./friends.js";
import { feedHTML, bindFeed } from "./social.js";

export { currentTheme };

// Theme badlo: settings ke through (device + account, turant apply).
export function setTheme(theme) {
  return updateSettings(state.user?.uid, { theme });
}

export function openThemePicker() {
  const current = getSettings().theme || currentTheme();
  const { root, close } = openModal(`
    <div class="modal-title">${icon("palette")} ${t("Theme choose karo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${t("6 themes hain — 4 dark, 2 light. Jo choose karoge wo is device par aur aapke account me save ho jayega.")}
    </p>
    <div class="theme-grid">
      ${THEMES.map((theme) => `
        <button class="theme-card ${theme.id === current ? "on" : ""}" data-theme-pick="${theme.id}">
          <span class="theme-swatch" style="background:${theme.swatch[0]}">
            <i style="background:${theme.swatch[1]}"></i><i style="background:${theme.swatch[2]}"></i>
          </span>
          <b>${esc(theme.name)}</b>
          <span class="muted small">${esc(t(theme.hindi))} · ${theme.dark ? t("Dark") : t("Light")}</span>
          ${theme.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
        </button>`).join("")}
    </div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-theme-pick]", root).forEach((b) => b.onclick = async () => {
    await setTheme(b.dataset.themePick);
    close();
    state.refresh();
    toast(t("Theme badal gaya!"));
  });
}

// Har language ka chhota sample usi language me dikhta hai (jaise
// native naam) — ye jaan-bujh kar t() se nahi guzarta.
const LANGUAGE_SAMPLES = {
  en: "The app will use English",
  hi: "ऐप हिन्दी में चलेगा",
  hinglish: "App Hinglish me chalega",
};

export function openLanguagePicker() {
  const current = getSettings().language;
  const { root, close } = openModal(`
    <div class="modal-title">${icon("globe")} ${t("Language choose karo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Language aapke account me save rehti hai — logout ke baad bhi wahi language milegi. Dusre phone par login karne par bhi yahi language aayegi.")}
    </p>
    ${LANGUAGES.map((lang) => `
      <button class="setting-row" data-language-pick="${lang.id}" aria-pressed="${lang.id === current}">
        <span class="grow"><b>${esc(lang.native)}</b><br>
        <span class="muted small">${lang.native !== lang.label ? `${esc(lang.label)} · ` : ""}${esc(LANGUAGE_SAMPLES[lang.id] || "")}</span></span>
        ${lang.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-language-pick]", root).forEach((b) => b.onclick = async () => {
    const language = b.dataset.languagePick;
    if (language === current) { close(); return; }
    await updateSettings(state.user?.uid, { language });
    close();
    state.refresh();
    // Toast nayi language me: t() ab nayi language me anuvaad karega.
    toast(t("Language badal gayi!"));
  });
}

// Disappearing messages ka default timer. UNIT: ghante (hours) —
// settings.chat.disappearingDefault me 0 / 24 / 168 save hota hai.
// Chat ki apni setting conversations/{id}.disappearAfterSec seconds
// me hai; nayi chat banate waqt chat.js is default ko
// disappearAfterSec = ghante * 3600 karke lagaye.
function disappearOptions() {
  return [
    { hours: 0, label: t("Band (messages rahenge)") },
    { hours: 24, label: t("24 ghante baad gayab") },
    { hours: 168, label: t("7 din baad gayab") },
  ];
}

// Purana/seconds me save value (86400 / 604800) bhi sahi dikhe.
function disappearingHours(value) {
  let v = Number(value) || 0;
  if (v >= 3600) v = Math.round(v / 3600);
  return [0, 24, 168].includes(v) ? v : 0;
}

function openDisappearingPicker() {
  const current = disappearingHours(getSettings().chat.disappearingDefault);
  const { root, close } = openModal(`
    <div class="modal-title">${icon("timer")} ${t("Gayab hone wale messages")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Ye default nayi chats par lagega. Kisi ek chat ka timer uski chat info se alag badal sakte ho.")}
    </p>
    ${disappearOptions().map((o) => `
      <button class="setting-row" data-disappear-hours="${o.hours}" aria-pressed="${o.hours === current}">
        <span class="grow"><b>${esc(o.label)}</b></span>
        ${o.hours === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-disappear-hours]", root).forEach((b) => b.onclick = async () => {
    await updateSettings(state.user?.uid, {
      chat: { disappearingDefault: Number(b.dataset.disappearHours) },
    });
    close();
    state.refresh();
    toast(t("Setting save ho gayi."));
  });
}

// Settings ki switch wali row. data-setting="privacy.showLastSeen"
// jaisa path rehta hai; renderProfile ek hi handler se sab bandhta hai.
function switchRowHTML(iconName, title, desc, settingPath, checked) {
  return `
      <div class="setting-row">${icon(iconName)}
        <span class="grow"><b>${esc(title)}</b><br><span class="muted small">${esc(desc)}</span></span>
        <label class="switch"><input type="checkbox" data-setting="${settingPath}" ${checked ? "checked" : ""} aria-label="${esc(title)}" /><span class="track"></span></label>
      </div>`;
}

export function renderProfile(el) {
  const p = state.profile;
  const settings = getSettings();
  const myPosts = state.posts.filter((post) => post.authorId === state.user.uid);
  const blockedProfiles = (p.blocked || [])
    .map((uid) => state.users.get(uid)).filter(Boolean);
  const themeName = THEMES.find((theme) => theme.id === settings.theme)?.name || "Midnight";
  const langMeta = LANGUAGES.find((l) => l.id === settings.language) || LANGUAGES[0];
  const disappearLabel = disappearOptions()
    .find((o) => o.hours === disappearingHours(settings.chat.disappearingDefault))?.label || "";
  const joined = p.createdAt
    ? new Date(toMillis(p.createdAt)).toLocaleDateString(languageLocale(),
        { day: "numeric", month: "short", year: "2-digit" })
    : "—";

  el.innerHTML = `
    <div class="profile-hero">
      <div class="cover" ${p.coverURL ? `style="background-image:url('${esc(previewUrl(p.coverURL, 1080))}')"` : ""}></div>
      <div class="profile-body">
        ${avatarHTML(p, "lg")}
        <div class="profile-name">${esc(p.name)}</div>
        <div class="muted">@${esc(p.username)}</div>
        ${p.about ? `<p style="margin-top:10px;line-height:1.55"><b>${t("About:")}</b> ${esc(p.about)}</p>` : ""}
        ${p.bio ? `<p style="margin-top:6px;line-height:1.55">${esc(p.bio)}</p>` : ""}
        <div class="profile-stats">
          <div><b>${state.friends.size}</b><span>${t("Dost")}</span></div>
          <div><b>${myPosts.length}</b><span>${t("Posts")}</span></div>
          <div><b>${esc(joined)}</b><span>${t("YARI par")}</span></div>
        </div>
        <button class="btn btn-primary btn-block" data-edit-profile style="margin-top:16px">${icon("edit")} ${t("Profile badlo")}</button>
      </div>
    </div>

    <div class="section-title">${t("Language aur theme")}</div>
    <div class="card">
      <button class="setting-row" data-language-picker>${icon("globe")}
        <span class="grow"><b>${t("Language")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: langMeta.native }))} · ${t("English, हिन्दी ya Hinglish")}</span></span></button>
      <button class="setting-row" data-theme-picker>${icon("palette")}
        <span class="grow"><b>${t("Theme")}</b><br><span class="muted small">${esc(t("Abhi: {name} — 6 themes (4 dark, 2 light) me se choose karo", { name: themeName }))}</span></span></button>
    </div>

    <div class="section-title">${t("Privacy")}</div>
    <div class="card">
      ${switchRowHTML("eye", t("Last seen dikhao"),
        t("Band karne par doston ko online/last seen nahi dikhega"),
        "privacy.showLastSeen", settings.privacy.showLastSeen)}
      ${switchRowHTML("search", t("Search me dikho"),
        t("Band karne par sirf exact username likhne par miloge"),
        "privacy.discoverable", settings.privacy.discoverable)}
      <button class="setting-row" data-blocked-list>${icon("block")}
        <span class="grow"><b>${t("Blocked users")}</b><br><span class="muted small">${esc(t("{count} user block hai", { count: blockedProfiles.length }))}</span></span></button>
    </div>

    <div class="section-title">${t("Notifications")}</div>
    <div class="card">
      ${switchRowHTML("chat", t("Message notifications"),
        t("Naya message aane par app ke andar notification dikhao"),
        "notifications.messages", settings.notifications.messages)}
      ${switchRowHTML("bell", t("Social notifications"),
        t("Post par like/comment aur friend request par notification dikhao"),
        "notifications.social", settings.notifications.social)}
    </div>

    <div class="section-title">${t("Chat")}</div>
    <div class="card">
      ${switchRowHTML("send", t("Enter dabane par message bhejo"),
        t("Band ho to Enter se nayi line banegi, bhejne ke liye send button dabao"),
        "chat.enterToSend", settings.chat.enterToSend)}
      ${switchRowHTML("check", t("Read receipts dikhao"),
        t("Band karne par doston ko nahi dikhega ki aapne unka message padh liya hai"),
        "chat.readReceipts", settings.chat.readReceipts)}
      <button class="setting-row" data-disappearing-picker>${icon("timer")}
        <span class="grow"><b>${t("Gayab hone wale messages")}</b><br><span class="muted small">${esc(t("Nayi chats ke liye default: {value}", { value: disappearLabel }))}</span></span></button>
    </div>

    <div class="section-title">${t("Account")}</div>
    <div class="card">
      ${state.isAdmin ? `
      <button class="setting-row" data-admin-panel>${icon("shield")}
        <span class="grow"><b>${t("Admin Panel")}</b><br><span class="muted small">${t("Saare users, reports, announcement aur content control")}</span></span></button>` : ""}
      <div class="setting-row">${icon("mail")}
        <span class="grow"><b>${t("Email")}</b><br><span class="muted small">${p.email ? esc(p.email) : t("Email nahi joda")}</span></span></div>
      <button class="setting-row" data-my-devices>${icon("phone")}
        <span class="grow"><b>${t("Meri devices")}</b><br><span class="muted small">${state.isAdmin
          ? t("Admin account par device limit nahi hai")
          : t("Ek account zyada se zyada {count} devices par chal sakta hai", { count: MAX_DEVICES })}</span></span></button>
      <button class="setting-row" data-change-password>${icon("lock")}
        <span class="grow"><b>${t("Password badlo")}</b><br><span class="muted small">${t("Kuch bhi naya password rakho, kam se kam 6 characters")}</span></span></button>
      <button class="setting-row" data-install>${icon("phone")}
        <span class="grow"><b>${t("Home screen par shortcut banao")}</b><br><span class="muted small">${t("YARI ko app ki tarah phone par lagao")}</span></span></button>
      <button class="setting-row" data-about>${icon("info")}
        <span class="grow"><b>${t("YARI ke baare me")}</b><br><span class="muted small">${t("Features aur seemayein (limitations)")}</span></span></button>
      <button class="setting-row" data-logout style="color:var(--danger)">${icon("logout")}
        <span class="grow"><b>${t("Logout")}</b></span></button>
    </div>

    <div class="section-title">${t("Mera data is device par")}</div>
    <div class="card">
      <div class="setting-row">${icon("phone")}
        <span class="grow"><b>${t("Data pehle is device par save hota hai")}</b><br>
        <span class="muted small">${offlineCacheOn
          ? t("Chat, messages aur dekhi hui photos is phone/browser me save rehte hain — bina internet ke bhi purani chat padh sakte ho. Offline bheja message internet aate hi khud chala jayega.")
          : t("Is browser me offline cache ON nahi ho paya (shayad private/incognito mode hai). Online sab chalega, lekin bina internet purani chat nahi dikhegi.")}</span><br>
        <span class="muted small" data-local-usage>${t("Jagah naap rahe hain…")}</span></span>
      </div>
      <button class="setting-row" data-download-data>${icon("download")}
        <span class="grow"><b>${t("Mera data download karo")}</b><br><span class="muted small">${t("Apni profile, apne messages aur posts ki ek JSON file")}</span></span></button>
      <button class="setting-row" data-clear-device style="color:var(--danger)">${icon("trash")}
        <span class="grow"><b>${t("Device se local data saaf karo")}</b><br><span class="muted small">${t("Is device se cache/drafts hatenge aur logout ho jayega. Account aur chats server par rahengi, dobara login par wapas aa jayengi.")}</span></span></button>
    </div>

    <div class="section-title">${t("Meri posts")}</div>
    ${myPosts.length ? "" : `<div class="empty">${t("Abhi koi post nahi ki. Home tab se pehli post karo!")}<br><button class="btn btn-ghost btn-sm" data-goto-home style="margin-top:12px">${t("Home par jao")}</button></div>`}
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
  $("[data-language-picker]", el).onclick = openLanguagePicker;
  $("[data-theme-picker]", el).onclick = openThemePicker;
  $("[data-disappearing-picker]", el).onclick = openDisappearingPicker;
  const adminBtn = $("[data-admin-panel]", el);
  if (adminBtn) adminBtn.onclick = () => state.navigate("admin");
  // Saare switches ek hi raaste se: updateSettings device + account
  // me save karta hai. Toast nahi — switch ka badalna hi jawab hai,
  // aur refresh nahi karte taaki scroll ki jagah na khoye.
  $$("[data-setting]", el).forEach((input) => {
    input.onchange = async () => {
      const [group, key] = input.dataset.setting.split(".");
      await updateSettings(state.user.uid, { [group]: { [key]: input.checked } });
    };
  });
  $("[data-my-devices]", el).onclick = openMyDevices;
  $("[data-change-password]", el).onclick = openChangePassword;
  $("[data-blocked-list]", el).onclick = () => openBlockedList(blockedProfiles);
  $("[data-install]", el).onclick = openInstallHelp;
  $("[data-about]", el).onclick = openAbout;
  $("[data-logout]", el).onclick = async () => {
    try { await logout(); toast(t("Logout ho gaya. Phir milenge!")); }
    catch (err) { toast(friendlyError(err), true); }
  };
  $("[data-download-data]", el).onclick = (e) => handleDownloadMyData(e.currentTarget);
  $("[data-clear-device]", el).onclick = async () => {
    try { await clearDeviceData(); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const gotoHome = $("[data-goto-home]", el);
  if (gotoHome) gotoHome.onclick = () => state.navigate("home");
  // Device par kitni jagah use ho rahi hai — async naap kar bhar do.
  localUsageText().then((text) => {
    const usageEl = $("[data-local-usage]", el);
    if (usageEl?.isConnected) usageEl.textContent = text;
  }).catch(() => {});
}

function openEditProfile() {
  const p = state.profile;
  const { root, close } = openModal(`
    <div class="modal-title">${t("Profile badlo")}</div>
    <div class="field"><label>${t("Poora naam")}</label>
      <input class="input" data-p-name maxlength="60" value="${esc(p.name)}" /></div>
    <div class="field"><label>${t("Username")}</label>
      <input class="input" value="@${esc(p.username)}" disabled />
      <div class="hint">${t("Username badla nahi ja sakta — yahi aapki pehchan hai, aur har username sirf ek hi hota hai.")}</div></div>
    <div class="field"><label>${t("About / status")}</label>
      <input class="input" data-p-about maxlength="80" placeholder="${esc(t("Jaise: Busy hoon, baad me baat karte hain"))}" value="${esc(p.about || "")}" />
      <div class="hint">${t("Ye doston ko aapki profile aur chat info me dikhega.")}</div></div>
    <div class="field"><label>${t("Bio")}</label>
      <textarea class="input" data-p-bio maxlength="160" placeholder="${esc(t("Ek line apne baare me"))}">${esc(p.bio || "")}</textarea></div>
    <div class="field"><label>${t("Profile photo")}</label>
      <input class="input" type="file" accept="image/*" data-p-photo /></div>
    <div class="field"><label>${t("Cover photo")}</label>
      <input class="input" type="file" accept="image/*" data-p-cover /></div>
    <div data-p-error></div>
    <button class="btn btn-primary btn-block" data-p-save>${t("Save karo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $("[data-p-save]", root).onclick = async (e) => {
    const name = $("[data-p-name]", root).value.trim();
    const errBox = $("[data-p-error]", root);
    if (name.length < 2) { errBox.innerHTML = `<div class="form-error">${t("Naam kam se kam 2 characters ka rakho.")}</div>`; return; }
    e.target.disabled = true;
    e.target.textContent = t("Save ho raha hai…");
    try {
      const updates = { name, bio: $("[data-p-bio]", root).value.trim(), about: $("[data-p-about]", root).value.trim() };
      const photo = $("[data-p-photo]", root).files[0];
      const cover = $("[data-p-cover]", root).files[0];
      if (photo) {
        validateFile(photo, "photo");
        const up = await uploadMedia(photo, { kind: "photo", folder: "yari/profiles" });
        updates.photoURL = up.url;
        updates.photoPublicId = up.publicId;
      }
      if (cover) {
        validateFile(cover, "photo");
        const up = await uploadMedia(cover, { kind: "photo", folder: "yari/profiles" });
        updates.coverURL = up.url;
        updates.coverPublicId = up.publicId;
      }
      await updateDoc(doc(db, "users", state.user.uid), updates);
      toast(t("Profile update ho gayi."));
      close();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = t("Save karo");
    }
  };
}

function openChangePassword() {
  const { root, close } = openModal(`
    <div class="modal-title">${t("Password badlo")}</div>
    <div class="field"><label>${t("Abhi wala password")}</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-old autocomplete="current-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div></div>
    <div class="field"><label>${t("Naya password")}</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-new autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div>
      <div class="hint">${t("Kuch bhi rakho — letters, numbers, symbols. Kam se kam 6 characters (Firebase ki shart).")}</div></div>
    <div class="field"><label>${t("Naya password dobara")}</label>
      <div class="input-wrap">
        <input class="input" type="password" data-cp-new2 autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div></div>
    <div data-cp-error></div>
    <button class="btn btn-primary btn-block" data-cp-save>${t("Password badal do")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $$("[data-pw]", root).forEach((btn) => btn.onclick = () => {
    const input = btn.parentElement.querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? t("Chhupao") : t("Dikhao");
  });
  $("[data-cp-save]", root).onclick = async (e) => {
    const oldPw = $("[data-cp-old]", root).value;
    const newPw = $("[data-cp-new]", root).value;
    const newPw2 = $("[data-cp-new2]", root).value;
    const errBox = $("[data-cp-error]", root);
    if (newPw.length < 6) { errBox.innerHTML = `<div class="form-error">${t("Naya password kam se kam 6 characters ka rakho.")}</div>`; return; }
    if (newPw !== newPw2) { errBox.innerHTML = `<div class="form-error">${t("Dono naye password ek jaise nahi hain.")}</div>`; return; }
    e.target.disabled = true;
    try {
      const cred = EmailAuthProvider.credential(usernameToEmail(state.profile.username), oldPw);
      await reauthenticateWithCredential(auth.currentUser, cred);
      await updatePassword(auth.currentUser, newPw);
      toast(t("Password badal gaya. Agli baar naye password se login karna."));
      close();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}

function openBlockedList(blockedProfiles) {
  const { root } = openModal(`
    <div class="modal-title">${t("Blocked users ({count})", { count: blockedProfiles.length })}</div>
    ${blockedProfiles.length ? blockedProfiles.map((p) => `
      <div class="row" style="padding:9px 0;border-bottom:1px solid var(--border)">
        ${avatarHTML(p, "sm")}
        <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
        <button class="btn btn-ghost btn-sm" data-unblock="${esc(p.uid)}">${t("Unblock")}</button>
      </div>`).join("")
      : `<div class="empty">${t("Koi block nahi hai. Achhi baat hai!")}</div>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-unblock]", root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await unblockUser(b.dataset.unblock); b.textContent = t("Ho gaya"); }
    catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

export function openInstallHelp() {
  const canInstall = !!window.__yariInstallPrompt;
  const { root, close } = openModal(`
    <div class="modal-title">${icon("phone")} ${t("Home screen par shortcut")}</div>
    <p style="line-height:1.65;margin-bottom:12px">
      ${t("YARI ko phone par asli app ki tarah lagaya ja sakta hai — home screen par icon aa jayega, tap karte hi khul jayega, browser ki patti bhi nahi dikhegi.")}
    </p>
    ${canInstall ? `<button class="btn btn-primary btn-block" data-do-install>${t("Abhi install karo")}</button>
      <p class="muted small" style="margin:12px 0">${t("Ya khud bhi kar sakte ho:")}</p>` : ""}
    <ol class="setup-steps">
      <li>${t("Chrome me YARI ka link kholo.")}</li>
      <li>${t("Upar right corner me ⋮ (teen dot) menu dabao.")}</li>
      <li>${t("\"Add to Home screen\" ya \"Install app\" choose karo.")}</li>
      <li>${t("Naam YARI rehne do, Add / Install dabao.")}</li>
      <li>${t("Home screen par YARI ka icon aa jayega. Bas!")}</li>
    </ol>
    <p class="muted small" style="line-height:1.55">
      ${t("iPhone (Safari) par: Share button → \"Add to Home Screen\". Shortcut banne ke baad bhi login wahi rahega, dobara password nahi maangega (jab tak logout na karo).")}
    </p>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Samajh gaya")}</button>`);
  const btn = $("[data-do-install]", root);
  if (btn) btn.onclick = async () => {
    const prompt = window.__yariInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === "accepted") {
      toast(t("YARI install ho gaya! Home screen par dekho."));
      window.__yariInstallPrompt = null;
      close();
    }
  };
}

function openAbout() {
  openModal(`
    <div class="modal-title">${t("YARI ke baare me")}</div>
    <p style="line-height:1.65;margin-bottom:12px">
      ${t("YARI doston ke liye private social app hai — private chat, group chat, photo/video/file, doston ki feed aur 24 ghante ki stories. Ye Chrome me chalta hai, home screen par shortcut bana kar app ki tarah use kar sakte ho.")}
    </p>
    <div class="section-title" style="margin-top:6px">${t("Saaf-saaf seemayein")}</div>
    <ul class="setup-steps">
      <li>${t("Data pehle aapke apne device par save hota hai — chat aur dekhi hui photos phone me rehte hain, bina internet ke bhi padh sakte ho. Dost tak message pahunchane ke liye data Firebase se sync bhi hota hai. Profile me \"Mera data is device par\" section se data download ya device se saaf kar sakte ho.")}</li>
      <li>${t("Messages end-to-end encrypted nahi hain. Data Firebase (Google) par surakshit rules ke saath rehta hai, lekin app admin database dekh sakta hai.")}</li>
      <li>${t("Background push notification nahi hai — notification app ke andar dikhta hai.")}</li>
      <li>${t("Voice/video calling is version me nahi hai.")}</li>
      <li>${t("Har account ke liye email zaroori hai aur profile me save rehta hai. Password bhool jao to login screen ke Email tab se reset email bhej sakte ho.")}</li>
      <li>${t("Photo/video original quality me jata hai (koi compression nahi) aur saamne wale ko \"Original download karo\" ka link milta hai. Limit: photo 25 MB, video 100 MB, document 25 MB, voice 10 MB. Media Cloudinary par rehta hai — jiske paas link ho wo file khol sakta hai, isliye bahut private cheezein soch kar bhejo.")}</li>
      <li>${t("App admin ke paas poora control hai — wo users ko restrict kar sakta hai aur galat content hata sakta hai. Admin database bhi dekh sakta hai.")}</li>
    </ul>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:8px">${t("Band karo")}</button>`);
}

// Meri devices: list, is device ki pehchan, dusri device hatao
// (hatayi gayi device par message ke saath logout ho jayega).
async function openMyDevices() {
  const { root } = openModal(`
    <div class="modal-title">${icon("phone")} ${t("Meri devices")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:12px">${state.isAdmin
      ? t("Admin account par device limit nahi hai.")
      : t("Ek account zyada se zyada {count} devices par chal sakta hai. Koi device hataoge to wahan logout ho jayega aur slot free ho jayega.", { count: MAX_DEVICES })}</p>
    <div data-devices-list><div class="muted">${t("Load ho rahi hain…")}</div></div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${t("Band karo")}</button>`);
  const holder = $("[data-devices-list]", root);
  const draw = async () => {
    try {
      const devices = activeDevices(await listDevices(state.user.uid));
      const myId = getDeviceId();
      holder.innerHTML = devices.length ? devices.map((d) => `
        <div class="setting-row">${icon("phone")}
          <span class="grow"><b>${esc(d.label || t("Device"))}</b>${d.id === myId ? ` <span class="admin-tag">${t("Ye device")}</span>` : ""}<br>
          <span class="muted small">${t("Aakhri baar active: {time}", { time: fmtAgo(d.lastSeen) })}</span></span>
          ${d.id === myId ? "" : `<button class="btn btn-ghost btn-sm" data-remove-device="${esc(d.id)}">${t("Hatao")}</button>`}
        </div>`).join("")
        : `<div class="empty">${t("Koi device nahi mili.")}</div>`;
      holder.querySelectorAll("[data-remove-device]").forEach((b) => {
        b.onclick = async () => {
          if (!(await confirmModal(t("Device hatao?"),
            t("Us device par YARI se logout ho jayega."),
            t("Hatao")))) return;
          try {
            await removeDevice(state.user.uid, b.dataset.removeDevice);
            toast(t("Device hat gayi. Slot free ho gaya."));
            draw();
          } catch (err) { toast(friendlyError(err), true); }
        };
      });
    } catch (err) {
      holder.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
    }
  };
  draw();
}
