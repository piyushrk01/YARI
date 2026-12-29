// YARI — meri profile (sirf profile, cards nahi), edit profile,
// aur Settings page (gear icon se; language, theme,
// privacy, notifications, chat pasand, password, blocked list,
// shortcut/install, about).
//
// Saari settings js/settings.js se jaati hain: updateSettings()
// device + account dono me save karta hai aur language/theme turant
// laga deta hai, isliye logout/login ke baad bhi pasand waisi hi
// rehti hai. Yahan direct updateDoc se theme/privacy nahi likhte.

import {
  auth, db, doc, getDoc, setDoc, updateDoc, serverTimestamp,
  EmailAuthProvider, reauthenticateWithCredential,
  updatePassword, GoogleAuthProvider, linkWithCredential,
  arrayUnion, arrayRemove, deleteField,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, toast, openModal, friendlyError,
  icon, toMillis, fmtAgo, confirmModal, localCoverUrl, localPhotoUrl,
  setLocalImageOverride, isOnline, fetchPostsByAuthor, nameHTML,
} from "./core.js";
import {
  listDevices, activeDevices, removeDevice, getDeviceId, MAX_DEVICES,
  MAX_DEVICES_VERIFIED,
} from "./devices.js";
import { previewUrl, isMediaConfigured } from "./media.js";
import {
  openWallpaperPicker, openFontPicker, wallpaperName, fontName, fontSizeLabel,
  pickGalleryPhoto, localImageDelete, loadLocalProfileImages,
} from "./appearance.js";
import {
  THEMES, currentTheme, applyGlassAlpha, normalizeGlassAlpha,
  GLASS_ALPHA_MIN, GLASS_ALPHA_MAX,
} from "./themes.js";
import { APP_VERSION, BUILD_DATE } from "./version.js";
import { t, LANGUAGES, languageLocale, loadLanguage, isLanguageLoaded } from "./i18n.js";
import {
  getSettings, updateSettings, onSettingsSyncFailed,
  flushSettingsSync, settingsSyncFailed,
  normalizeStoryVisibility, normalizeStoryDownload, normalizePostDownload,
  normalizeMentionPolicy,
  normalizeRetentionDays, RETENTION_DAYS,
} from "./settings.js";
import { logout, usernameToEmail, validateStrongPassword, strengthMeterHTML, bindStrengthMeter, markPasswordStrong, addEmailToProfile, changeEmail, isValidEmail, emailVerificationState, sendVerificationEmail, renderAccountSecuritySection, buildSearchGrams } from "./auth.js";
import {
  localUsageText, handleDownloadMyData, clearDeviceData, offlineCacheOn,
} from "./local-data.js";
import { unblockUser } from "./friends.js";
import {
  feedHTML, bindFeed, storyVisibilityLabel, storyDownloadLabel, postDownloadLabel,
  postCountFromServer, openSavedPosts,
} from "./social.js";
import { mentionPolicyLabel } from "./mentions.js";
import { isAppInstalled, promptInstallOrHelp } from "./install.js";
import { openVerificationModal } from "./verification.js";
import { syncSnowfall } from "./snowfall.js";
import {
  systemNotifPermission, requestSystemNotifPermission,
} from "./notifications.js";
import {
  SOCIAL_PLATFORMS, MAX_SOCIAL_LINKS, normalizeSocialLinks,
  cleanSocialUrl, detectPlatformFromUrl, platformIdFromName,
  socialLinksHTML, socialIconHTML,
} from "./social-links.js";
// Setting account me sync na ho to turant batao. Ye event asal
// write fail hone par aata hai — pehle UI turant flag padhta tha
// aur warning kabhi dikhti hi nahi thi (race).
onSettingsSyncFailed(() => {
  toast(t("Setting is device par save hai, lekin account me sync nahi hui. Internet check karo — login par khud sync ho jayegi."), true);
});

// #42 Device limit ki sahi sankhya: aam user 3, blue tick 5,
// admin unlimited. Pehle har jagah 3 likha tha — verified user
// ko bhi galat sankhya dikhti thi.
const maxDevicesForMe = () => state.isAdmin ? null
  : state.profile?.verified === true ? MAX_DEVICES_VERIFIED : MAX_DEVICES;

// Theme badlo: settings ke through (device + account, turant apply).
function setTheme(theme) {
  return updateSettings(state.user?.uid, { theme });
}

// ---- Private profile details (about/bio/cover/social links) ----
// Ye cheezein pehle public profile doc me thi — profile Private
// ho tab bhi koi bhi signed-in user raw doc padh kar dekh sakta
// tha (UI me chhupa tha, data me nahi). Ab asal copy private
// state ke settings.profileDetails me rehti hai (rules private
// state me naye top-level field nahi dete, settings map ke andar
// hi jagah hai). Public profile par ye public doc me bhi rehti
// hain taaki sabko dikhein; Private karte hi public doc se
// scrub ho jati hain.
// Details ki dusri copy users/{uid}/details/profile doc me bhi
// sync hoti hai (v2.2.0) — rules use dost/admin ko padhne dete
// hain, isliye Private profile par bhi dost ko about/bio/cover/
// social links dikh sakte hain, lekin anjaan signed-in user ko
// nahi. Stash hi asal copy hai; details doc uska mirror hai aur
// har save par poora (full setDoc) dobara likha jata hai.
export function ownProfileDetails(p = state.profile) {
  const stash = getSettings().profileDetails;
  const base = {
    about: p?.about || "", bio: p?.bio || "",
    coverURL: p?.coverURL || "", coverPublicId: p?.coverPublicId || "",
    socialLinks: normalizeSocialLinks(p?.socialLinks),
    pronouns: p?.pronouns || "",
  };
  if (!stash || typeof stash !== "object") return base;
  return {
    about: stash.about ?? base.about,
    bio: stash.bio ?? base.bio,
    coverURL: stash.coverURL ?? base.coverURL,
    coverPublicId: stash.coverPublicId ?? base.coverPublicId,
    socialLinks: Array.isArray(stash.socialLinks)
      ? normalizeSocialLinks(stash.socialLinks) : base.socialLinks,
    pronouns: stash.pronouns ?? base.pronouns,
  };
}

const detailsDocRef = (uid) => doc(db, "users", uid, "details", "profile");

async function saveProfileDetails(partial) {
  const uid = state.user.uid;
  const details = {
    ...ownProfileDetails(), ...partial, updatedAt: Date.now(),
  };
  await updateSettings(uid, { profileDetails: details });
  // Private copy account me pakki ho tabhi public doc scrub karo,
  // warna sync fail par bio/cover hamesha ke liye ud jayega.
  await flushSettingsSync();
  if (settingsSyncFailed) {
    throw new Error(t("Setting is device par save hai, lekin account me sync nahi hui. Internet check karo — login par khud sync ho jayegi."));
  }
  // Details doc mirror: stash pakka hone ke baad, public scrub
  // se pehle. Ye fail ho to error upar jayega aur public doc
  // waisa hi rahega — aadha save nahi hoga.
  await setDoc(detailsDocRef(uid), {
    about: details.about, bio: details.bio,
    coverURL: details.coverURL, coverPublicId: details.coverPublicId,
    socialLinks: details.socialLinks,
    pronouns: details.pronouns ?? state.profile?.pronouns ?? "",
    updatedAt: serverTimestamp(),
  });
  const isPublic = getSettings().privacy?.profileVisibility === "public";
  // Pronouns/social links bhi details hi hain: Private par public
  // doc se scrub, Public par wahi dikhenge. Pehle pronouns har
  // haal me public doc me rehta tha.
  await updateDoc(doc(db, "users", uid), isPublic
    ? {
      about: details.about, bio: details.bio,
      coverURL: details.coverURL, coverPublicId: details.coverPublicId,
      socialLinks: details.socialLinks,
      pronouns: details.pronouns || "",
    }
    : {
      about: deleteField(), bio: deleteField(),
      coverURL: deleteField(), coverPublicId: deleteField(),
      socialLinks: deleteField(), pronouns: deleteField(),
    });
  return details;
}

// Purane account ki migration: public doc wale details private
// stash me le jao; Private ho to public doc scrub, Public ho aur
// public doc khaali ho (stash se) to wapas bhar do. Details doc
// (users/{uid}/details/profile) missing ya stash se purana ho to
// ek baar sync kar do. Ek session me ek baar; fail ho to agle
// render par phir koshish.
let detailsMigrationUid = "";
function migrateOwnProfileDetails() {
  const p = state.profile;
  if (!p?.uid || detailsMigrationUid === p.uid) return;
  const stash = getSettings().profileDetails;
  const hasPublic = !!(p.about || p.bio || p.coverURL || p.coverPublicId
    || p.pronouns || normalizeSocialLinks(p.socialLinks).length);
  if (!stash && !hasPublic) return; // settings abhi reconcile ho sakti hai
  detailsMigrationUid = p.uid;
  const isPublic = getSettings().privacy?.profileVisibility === "public";
  const work = (async () => {
    if (!stash) {
      await saveProfileDetails({
        about: p.about || "", bio: p.bio || "",
        coverURL: p.coverURL || "", coverPublicId: p.coverPublicId || "",
        socialLinks: normalizeSocialLinks(p.socialLinks),
        pronouns: p.pronouns || "",
      });
      return true;
    }
    // Details doc stash se milao — missing/stale ho to sync.
    // Read hi fail ho jaye (rules/network) to is session me
    // chhod do — har render par retry ka loop na bane; stash
    // asal copy hai, agla edit/session sync kar dega.
    let snap;
    try { snap = await getDoc(detailsDocRef(p.uid)); }
    catch (_) { return false; }
    const cur = snap.exists() ? snap.data() : null;
    const want = ownProfileDetails(p);
    const stale = !cur
      || (cur.about || "") !== want.about
      || (cur.bio || "") !== want.bio
      || (cur.coverURL || "") !== want.coverURL
      || (cur.coverPublicId || "") !== want.coverPublicId
      || (cur.pronouns || "") !== want.pronouns
      || JSON.stringify(normalizeSocialLinks(cur.socialLinks))
        !== JSON.stringify(want.socialLinks);
    if (stale || hasPublic !== isPublic) {
      await saveProfileDetails({});
      return true;
    }
    return false;
  })();
  work.then((changed) => { if (changed) state.refresh(); })
    .catch(() => { detailsMigrationUid = ""; });
}

// searchGrams self-heal: purane account me grams hain hi nahi, ya
// naam/username badalne ke baad purane pad gaye — khud ki profile
// load par ek baar theek kar do, warna search me khud nahi
// miloge. Signature yaad rakho taaki har render par write na ho,
// lekin naam/username badle to dobara heal ho jaye.
let gramsHealedSig = "";
function healOwnSearchGrams() {
  const p = state.profile;
  if (!p?.uid || !p.usernameLower) return;
  const want = buildSearchGrams(p.name, p.usernameLower);
  const sig = `${p.uid}|${want.join(",")}`;
  if (gramsHealedSig === sig) return;
  const have = Array.isArray(p.searchGrams) ? p.searchGrams : [];
  if (have.length === want.length
      && want.every((g) => have.includes(g))) {
    gramsHealedSig = sig;
    return;
  }
  gramsHealedSig = sig;
  updateDoc(doc(db, "users", p.uid), { searchGrams: want })
    .catch(() => { gramsHealedSig = ""; });
}

// Glass pardarshita slider (theme picker + Settings dono me).
// Sirf Glass theme par dikhta hai; dusre theme par hidden rehta
// hai aur value yaad rehti hai. Slider ghumte hi --glass-alpha
// badal jata hai (turant asar, re-render nahi); chhodne par
// updateSettings se device + account me save hota hai — har tick
// par Firestore write nahi.
const GLASS_PRESETS = [
  { value: 30, label: "Kam" },
  { value: 55, label: "Normal" },
  { value: 80, label: "Zyada" },
];

let glassSliderSeq = 0;
function glassSliderHTML() {
  const value = normalizeGlassAlpha(getSettings().appearance?.glassAlpha);
  const isGlass = getSettings().theme === "glass";
  const rangeId = `glass-range-${++glassSliderSeq}`;
  return `
    <div class="glass-slider" data-glass-slider ${isGlass ? "" : "hidden"}>
      <div class="glass-slider-head">
        <label for="${rangeId}">${t("Glass pardarshita")}</label>
        <span class="glass-slider-value" data-glass-value>${esc(t("{value}% pardarshi", { value }))}</span>
      </div>
      <p class="hint">${t("Slider ghumao — sheesha kitna saaf dikhe, turant badal jayega. Zyada pardarshita matlab peeche ke rang zyada dikhenge.")}</p>
      <input type="range" id="${rangeId}" min="${GLASS_ALPHA_MIN}" max="${GLASS_ALPHA_MAX}" step="1"
        value="${value}" data-glass-range />
      <div class="glass-slider-labels">
        <span>${t("Kam")} ${GLASS_ALPHA_MIN}%</span><span>${t("Zyada")} ${GLASS_ALPHA_MAX}%</span>
      </div>
      <div class="glass-slider-presets">
        ${GLASS_PRESETS.map((preset) => `
          <button type="button" class="chip-btn ${preset.value === value ? "on" : ""}"
            data-glass-preset="${preset.value}">${t(preset.label)}</button>`).join("")}
      </div>
    </div>`;
}

function bindGlassSlider(root) {
  const wrap = $("[data-glass-slider]", root);
  if (!wrap) return;
  const range = $("[data-glass-range]", wrap);
  const valueEl = $("[data-glass-value]", wrap);
  const show = (value) => {
    valueEl.textContent = t("{value}% pardarshi", { value });
    $$("[data-glass-preset]", wrap).forEach((b) =>
      b.classList.toggle("on", Number(b.dataset.glassPreset) === value));
  };
  const persist = async (value) => {
    // Sync fail ho to upar wala onSettingsSyncFailed toast dega.
    await updateSettings(state.user?.uid, { appearance: { glassAlpha: value } });
  };
  range.oninput = () => {
    const value = normalizeGlassAlpha(range.value);
    applyGlassAlpha(value); // turant asar, save chhodne par
    show(value);
  };
  range.onchange = () => persist(normalizeGlassAlpha(range.value));
  $$("[data-glass-preset]", wrap).forEach((b) => b.onclick = () => {
    const value = normalizeGlassAlpha(b.dataset.glassPreset);
    range.value = String(value);
    applyGlassAlpha(value);
    show(value);
    persist(value);
  });
}

function openThemePicker() {
  let current = getSettings().theme || currentTheme();
  let changed = false;
  // Picker khula rehta hai taaki theme try kar sako aur Glass
  // select karte hi pardarshita slider wahi dikh jaye. Band karne
  // par (button/backdrop/back) peeche ka page ek baar refresh.
  const { root } = openModal(`
    <div class="modal-title">${icon("palette")} ${t("Theme choose karo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${t("10 themes hain — 8 dark, 2 light. AMOLED Black pure kala hai (battery bachegi), Glass sheeshe jaisa hai aur Flow me rang behte rehte hain. Jo choose karoge wo is device par aur aapke account me save ho jayega.")}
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
    ${glassSliderHTML()}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`,
  { onClose: () => {
      if (changed) { state.refresh(); toast(t("Theme badal gaya!")); }
    } });
  bindGlassSlider(root);
  const syncPicker = () => {
    $$("[data-theme-pick]", root).forEach((b) => {
      const on = b.dataset.themePick === current;
      b.classList.toggle("on", on);
      const check = b.querySelector(".theme-check");
      if (on && !check) {
        b.insertAdjacentHTML("beforeend",
          `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>`);
      } else if (!on && check) check.remove();
    });
    const slider = $("[data-glass-slider]", root);
    if (slider) slider.hidden = current !== "glass";
  };
  $$("[data-theme-pick]", root).forEach((b) => b.onclick = async () => {
    const th = THEMES.find((x) => x.id === b.dataset.themePick);
    if (th?.verifiedOnly && state.profile?.verified !== true) {
      toast(t("Ye theme sirf blue tick walon ke liye hai."), true); return;
    }
    if (b.dataset.themePick === current) return;
    current = b.dataset.themePick;
    changed = true;
    await setTheme(current); // turant lagta hai, picker khula rehta hai
    syncPicker();
  });
}

// Har language ka chhota sample usi language me dikhta hai (jaise
// native naam) — ye jaan-bujh kar t() se nahi guzarta.
const LANGUAGE_SAMPLES = {
  en: "The app will use English",
  hi: "ऐप हिन्दी में चलेगा",
  hinglish: "App Hinglish me chalega",
  mai: "ऐप मैथिली में चलत",
  bho: "ऐप भोजपुरी में चली",
  ru: "Приложение будет на русском",
};

function openLanguagePicker() {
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
    // Dictionary pehle load karo, phir language lagao — warna
    // screen aadhi nayi language me, toast Hinglish me (mixing).
    $$("[data-language-pick]", root).forEach((x) => { x.disabled = true; });
    b.insertAdjacentHTML("beforeend",
      ` <span class="muted small" data-language-loading>${t("Load ho raha hai…")}</span>`);
    const loaded = await loadLanguage(language);
    if (!loaded || !isLanguageLoaded(language)) {
      $$("[data-language-pick]", root).forEach((x) => { x.disabled = false; });
      root.querySelector("[data-language-loading]")?.remove();
      toast(t("Language load nahi ho payi. Internet check karke dobara try karo."), true);
      return;
    }
    await updateSettings(state.user?.uid, { language });
    close();
    state.refresh();
    // Toast nayi language me: dictionary aa chuki hai.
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
    { hours: 24, label: t("24 ghante baad gayab") },
    { hours: 168, label: t("7 din baad gayab") },
  ];
}

// Purana/seconds me save value (86400 / 604800) bhi sahi dikhe.
function disappearingHours(value) {
  let v = Number(value) || 0;
  if (v >= 3600) v = Math.round(v / 3600);
  return v >= 168 ? 168 : 24;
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

// Chat retention ka default: nayi chat ke messages kitne din
// rahenge (1/3/7/15). "Kabhi delete nahi" option nahi hai.
const retentionDaysLabel = (d) => d === 1 ? t("24 ghante") : t("{count} din", { count: d });
function openRetentionDefaultPicker() {
  const current = normalizeRetentionDays(getSettings().chat.retentionDefaultDays);
  const { root, close } = openModal(`
    <div class="modal-title">${icon("timer")} ${t("Messages kitne din rahenge")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Ye default nayi chats par lagega. Kisi ek chat ka time uski chat info se alag badal sakte ho. Time pura hone par purane messages auto-delete ho jayenge — starred/pinned messages kabhi nahi hatenge, aur delete se pehle PDF download ki warning milegi.")}
    </p>
    ${RETENTION_DAYS.map((d) => `
      <button class="setting-row" data-retention-days="${d}" aria-pressed="${d === current}">
        <span class="grow"><b>${esc(retentionDaysLabel(d))}</b></span>
        ${d === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-retention-days]", root).forEach((b) => b.onclick = async () => {
    await updateSettings(state.user?.uid, {
      chat: { retentionDefaultDays: Number(b.dataset.retentionDays) },
    });
    close();
    state.refresh();
    toast(t("Setting save ho gayi."));
  });
}

// Settings ki switch wali row. data-setting="privacy.showLastSeen"
// jaisa path rehta hai; renderProfile ek hi handler se sab bandhta hai.
function switchRowHTML(iconName, title, desc, settingPath, checked, disabled = false) {
  const id = `setting-${settingPath.replaceAll(".", "-")}`;
  return `
      <div class="setting-row" ${disabled ? 'style="opacity:.45"' : ""}>${icon(iconName)}
        <span class="grow"><label class="setting-title-label" for="${id}"><b>${esc(title)}</b></label><br><span class="muted small">${esc(desc)}</span></span>
        <label class="switch"><input type="checkbox" id="${id}" data-setting="${settingPath}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""} /><span class="track"></span></label>
      </div>`;
}

// Profile Public ya Private — user ke haath me. Photo hamesha
// sabko dikhti hai; baaki (cover/about/posts) isi choice se chalta
// hai. Nayi posts ka default bhi yahi choice hota hai; purani
// posts apni purani visibility par rehti hain.
function openProfileVisibilityPicker() {
  const current = getSettings().privacy?.profileVisibility === "public"
    ? "public" : "private";
  const options = [
    { id: "public", icon: "globe", title: t("Public profile"),
      desc: t("Koi bhi logged-in user aapka cover, about aur public posts dekh sakta hai. Nayi post ka default bhi Public hoga.") },
    { id: "private", icon: "lock", title: t("Private profile"),
      desc: t("Cover, about, bio aur social links sirf aapko dikhenge. Posts sirf doston ko dikhengi. Baaki users ko sirf photo, naam aur username dikhega. Nayi post ka default Sirf dost hoga.") },
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("eye")} ${t("Profile kaun dekh sakta hai?")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Profile photo hamesha sabko dikhegi — dost ho ya na ho. Baaki cheezein aapki is choice se chalengi. Ye badalne se purani posts nahi badlengi, sirf nayi posts ka default badlega.")}
    </p>
    ${options.map((o) => `
      <button class="setting-row" data-vis-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.title)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-vis-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.visPick;
    if (value === current) { close(); return; }
    b.disabled = true;
    try {
      await updateSettings(state.user?.uid, { privacy: { profileVisibility: value } });
      // Private = details public doc se scrub; Public = stash se
      // public doc me wapas. Ye na ho to choice sirf UI ki reh jati.
      await saveProfileDetails({});
      close();
      state.refresh();
      toast(value === "public" ? t("Profile public ho gayi!") : t("Profile private ho gayi!"));
    } catch (err) {
      toast(friendlyError(err), true);
      b.disabled = false;
    }
  });
}

// Story privacy: kaun DEKH sakta hai / kaun DOWNLOAD kar sakta
// hai — dono me 3 options (sirf dost / koi bhi / koi bhi nahi ya
// sirf main). Choice device + account settings me save hoti hai
// aur nayi stories par lagti hai; kisi purani story ko badalna ho
// to story viewer ke three-dot menu se hota hai.
function openStoryPrivacyPicker(kind) {
  const isVis = kind === "visibility";
  const privacy = getSettings().privacy || {};
  const current = isVis
    ? normalizeStoryVisibility(privacy.storyVisibility)
    : normalizeStoryDownload(privacy.storyDownload);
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
  const { root, close } = openModal(`
    <div class="modal-title">${icon(isVis ? "eye" : "download")} ${isVis ? t("Story kaun dekh sakta hai?") : t("Story kaun download kar sakta hai?")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Ye choice nayi stories par lagegi. Kisi lagi hui story ko badalna ho to story kholkar three-dot menu se badlo.")}
    </p>
    ${options.map((o) => `
      <button class="setting-row" data-story-privacy-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-story-privacy-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.storyPrivacyPick;
    if (value === current) { close(); return; }
    await updateSettings(state.user?.uid, {
      privacy: isVis ? { storyVisibility: value } : { storyDownload: value },
    });
    close();
    state.refresh();
    toast(t("Setting save ho gayi."));
  });
}

// Post download privacy: post ki photo/video original download kaun
// kar sakta hai — 3 options. Choice device + account me save hoti
// hai aur nayi posts par lagti hai; lagi hui post ko uske three-dot
// menu se badalte hain.
function openPostDownloadPicker() {
  const current = normalizePostDownload(getSettings().privacy?.postDownload);
  const options = [
    { id: "friends", icon: "users", label: t("Sirf dost"), desc: t("Sirf aapke dost is post ki photo original download kar sakte hain.") },
    { id: "public", icon: "globe", label: t("Koi bhi"), desc: t("Post dekhne wala koi bhi original download kar sakta hai.") },
    { id: "none", icon: "block", label: t("Koi bhi nahi"), desc: t("App me kisi ko is post ka download button nahi dikhega. Aap khud hamesha download kar sakte ho.") },
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("download")} ${t("Post kaun download kar sakta hai?")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:8px">
      ${t("Ye choice nayi posts par lagegi. Kisi lagi hui post ko badalna ho to post ke three-dot menu se badlo.")}
    </p>
    ${options.map((o) => `
      <button class="setting-row" data-post-privacy-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-post-privacy-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.postPrivacyPick;
    if (value === current) { close(); return; }
    await updateSettings(state.user?.uid, { privacy: { postDownload: value } });
    close();
    state.refresh();
    toast(t("Setting save ho gayi."));
  });
}

// Mention privacy: mujhe @mention kaun kar sakta hai — sab log /
// sirf dost / koi nahi. Choice public mirror me jati hai, isliye
// dusro ko suggestions me hi nahi dikhega aur rules bhi rokega.
function openMentionPolicyPicker() {
  const current = normalizeMentionPolicy(getSettings().privacy?.mentionPolicy);
  const options = [
    { id: "everyone", icon: "globe", label: t("Sab log"), desc: t("Har logged-in user aapko @mention kar sakta hai.") },
    { id: "friends", icon: "users", label: t("Sirf dost"), desc: t("Sirf aapke dost aapko @mention kar sakte hain.") },
    { id: "none", icon: "block", label: t("Koi bhi nahi"), desc: t("Koi aapko @mention nahi kar sakta. Mention notification bhi nahi aayegi.") },
  ];
  const { root, close } = openModal(`
    <div class="modal-title">${icon("users")} ${t("Mujhe kaun mention kar sakta hai?")}</div>
    ${options.map((o) => `
      <button class="setting-row" data-mention-policy-pick="${o.id}" aria-pressed="${o.id === current}">
        ${icon(o.icon)}
        <span class="grow"><b>${esc(o.label)}</b><br><span class="muted small">${esc(o.desc)}</span></span>
        ${o.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  $$("[data-mention-policy-pick]", root).forEach((b) => b.onclick = async () => {
    const value = b.dataset.mentionPolicyPick;
    if (value === current) { close(); return; }
    b.disabled = true;
    try {
      await updateSettings(state.user?.uid, { privacy: { mentionPolicy: value } });
      close();
      state.refresh();
      toast(t("Setting save ho gayi."));
    } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
  });
}

let myPostsCache = { uid: "", at: 0, posts: [] };

export function renderProfile(el) {
  const p = state.profile;
  const settings = getSettings();
  const details = ownProfileDetails(p);
  migrateOwnProfileDetails();
  healOwnSearchGrams();
  const myPosts = state.posts.filter((post) => post.authorId === state.user.uid);

  el.innerHTML = `
    <div class="profile-hero">
      <div class="cover-wrap">
        <button type="button" class="cover${(details.coverURL || localCoverUrl(p.uid)) ? "" : " cover-placeholder"}" data-cover-change
          aria-label="${esc(t("Cover photo badlo"))}"
          ${(details.coverURL || localCoverUrl(p.uid)) ? `style="background-image:url('${esc(details.coverURL ? previewUrl(details.coverURL, 1600) : localCoverUrl(p.uid))}')"` : ""}>${(details.coverURL || localCoverUrl(p.uid)) ? "" : `<span class="cover-placeholder-initials" aria-hidden="true">${esc((p.name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase())}</span><span class="cover-placeholder-text">${t("Cover photo lagao")}</span>`}</button>
        <button type="button" class="cover-cam" data-cover-change
          aria-label="${esc(t("Cover photo badlo"))}">${icon("camera")}</button>
      </div>
      <div class="profile-body">
        <div class="profile-top">
          <button type="button" class="avatar-change" data-photo-change
            aria-label="${esc(t("Profile photo badlo"))}">
            ${avatarHTML(p, "lg")}
            <span class="avatar-cam">${icon("camera")}</span>
          </button>
          <div class="profile-stats">
            <button type="button" class="profile-stat" data-stat-friends
              aria-label="${esc(t("Dost"))}">
              <b>${state.friends.size}</b><span>${t("Dost")}</span>
            </button>
            <button type="button" class="profile-stat" data-stat-posts
              aria-label="${esc(t("Posts"))}">
              <b>${myPosts.length}</b><span>${t("Posts")}</span>
            </button>
          </div>
        </div>
        <div class="profile-name">${nameHTML(p)}</div>
        <div class="profile-username">@${esc(p.username)}${details.pronouns ? `<span class="profile-pronouns">${esc(details.pronouns)}</span>` : ""}</div>
        <div class="profile-chips">
          <span class="profile-chip">${settings.privacy?.profileVisibility === "public"
            ? `${icon("globe")} ${t("Public profile")}` : `${icon("lock")} ${t("Private profile")}`}</span>
          <span class="profile-chip online-chip" data-presence-chip="${esc(p.uid || "")}" ${isOnline(p) ? "" : "hidden"}><i></i>${t("online")}</span>
        </div>
        ${details.about ? `<div class="profile-about">${esc(details.about)}</div>` : ""}
        ${details.bio ? `<p class="profile-bio">${esc(details.bio)}</p>` : ""}
        ${socialLinksHTML({ ...p, socialLinks: details.socialLinks })}
        <div class="profile-actions">
          <button class="btn btn-primary grow" data-edit-profile>${icon("edit")} ${t("Profile badlo")}</button>
          <button class="btn btn-ghost grow" data-edit-bio>${t("Bio + social links")}</button>
        </div>
        <button class="btn btn-ghost btn-block" data-copy-username style="margin-top:10px">${icon("share")} ${t("Mera username copy karo")} (@${esc(p.username)})</button>
        <button class="btn btn-ghost btn-block" data-saved-posts style="margin-top:10px">${icon("bookmark")} ${t("Save ki hui posts dekho")}</button>
      </div>
    </div>

    <div class="section-title profile-posts-title" data-my-posts-title>${t("Meri posts")}</div>
    ${myPosts.length ? "" : `<div class="empty" data-my-posts-empty>${t("Abhi koi post nahi ki. Home tab se pehli post karo!")}<br><button class="btn btn-ghost btn-sm" data-goto-home style="margin-top:12px">${t("Home par jao")}</button></div>`}
    <div data-my-posts></div>
  `;

  const postsHolder = $("[data-my-posts]", el);
  // Profile ki posts alag map me rakho. Feed (state.posts) sirf
  // taaza 60 rakhta hai, isliye purani post wahan nahi milti aur
  // bindFeed ke Like/Menu/Share/media handlers click par post
  // dhundh kar khaali haath laut jate the (dead buttons).
  // Hal: click capture phase me (handler chalne se PEHLE) profile
  // posts ko state.posts me mila do, aur click khatm hote hi asal
  // feed wapas rakho. Handler post ko synchronously pakad leta
  // hai, isliye async kaam (like/share/menu modal) bhi chalega.
  // Feed me jo post pehle se hai uska taaza version hi rahega
  // (likes count purana na dikhe).
  let profilePosts = [];
  postsHolder.addEventListener("click", () => {
    if (!profilePosts.length) return;
    const feedPosts = state.posts;
    const byId = new Map(profilePosts.map((post) => [post.id, post]));
    for (const post of feedPosts) byId.set(post.id, post);
    const merged = [...byId.values()];
    state.posts = merged;
    setTimeout(() => {
      // Beech me snapshot ne state.posts badal diya ho to use
      // purane feed se overwrite mat karo.
      if (state.posts === merged) state.posts = feedPosts;
    }, 0);
  }, true);
  const paintPosts = (posts) => {
    if (!postsHolder?.isConnected) return;
    profilePosts = posts;
    const countEl = $("[data-stat-posts] b", el);
    // Server count aa chuka ho to list ki lambai (50 tak) use
    // overwrite na kare.
    if (countEl && !countEl.dataset.serverCount) {
      countEl.textContent = String(posts.length);
    }
    const emptyEl = $("[data-my-posts-empty]", el);
    if (emptyEl) emptyEl.style.display = posts.length ? "none" : "";
    if (!posts.length) { postsHolder.innerHTML = ""; return; }
    const original = state.posts;
    // Blue tick pinned post profile par sabse upar (v2.0.0).
    state.posts = [...posts].sort((a, b) =>
      (b.id === state.profile?.pinnedPostId ? 1 : 0)
      - (a.id === state.profile?.pinnedPostId ? 1 : 0));
    postsHolder.innerHTML = feedHTML();
    bindFeed(postsHolder);
    state.posts = original;
    // Like yahan khud sambhalo: purani post feed snapshot me nahi
    // hai, isliye like ke baad screen khud taaza nahi hogi aur
    // dusra tap (unlike) purane likes par faisla karega. Server
    // success ke baad local post + button dono turant badlo.
    $$("[data-post-like]", postsHolder).forEach((b) => {
      b.onclick = async () => {
        if (b.disabled) return;
        const post = profilePosts.find((p) => p.id === b.dataset.postLike);
        if (!post) return;
        const liked = (post.likes || []).includes(state.user.uid);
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
            likes: liked ? arrayRemove(state.user.uid)
              : arrayUnion(state.user.uid),
          });
        } catch (err) { paintLike(liked); toast(friendlyError(err), true); }
        finally { b.disabled = false; }
      };
    });
  };
  paintPosts(myPosts);
  // Kul post count server count query se (loaded list 50 tak hi
  // hai — uski lambai kul ginti nahi hai). Fail ho to list wali
  // ginti hi rahegi.
  postCountFromServer(state.user.uid).then((count) => {
    if (count === null || !el.isConnected) return;
    const countEl = $("[data-stat-posts] b", el);
    if (countEl) {
      countEl.dataset.serverCount = "1";
      countEl.textContent = String(count);
    }
  }).catch(() => {});
  // Feed sirf taaza 60 posts rakhta hai — apni saari posts server
  // se lao taaki purani post profile se gayab na lage aur count
  // sahi rahe. 60 second cache: baar-baar render par reads na badein.
  const nowMs = Date.now();
  if (myPostsCache.uid === state.user.uid && nowMs - myPostsCache.at < 60000) {
    paintPosts(myPostsCache.posts);
  } else {
    fetchPostsByAuthor(state.user.uid).then((posts) => {
      myPostsCache = { uid: state.user.uid, at: Date.now(), posts };
      paintPosts(posts);
    }).catch(() => { /* feed wali list hi dikhegi */ });
  }

  // Stats clickable: Dost -> friends list, Posts -> apni posts.
  $("[data-stat-friends]", el).onclick = () => state.navigate("friends");
  $("[data-stat-posts]", el).onclick = () => {
    $("[data-my-posts-title]", el)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("[data-edit-profile]", el).onclick = () => openEditProfile();
  $("[data-saved-posts]", el).onclick = () => openSavedPosts();
  $("[data-copy-username]", el).onclick = async () => {
    const text = `@${p.username}`;
    const shareText = t("YARI par mera username {username} hai — dost search karke request bhejo!", { username: text });
    if (navigator.share) {
      try { await navigator.share({ title: "YARI", text: shareText }); return; }
      catch (err) {
        if (err?.name === "AbortError") return; // user ne band kiya
        // Share fail — copy wala raasta try karo.
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(t("Username copy ho gaya."));
    } catch (_) {
      toast(t("Copy nahi hua — aapka username {username} hai.", { username: text }), true, { force: true });
    }
  };
  // Bio/social seedha kholo — dhundhna na pade.
  $("[data-edit-bio]", el).onclick = () => openEditProfile(true);
  // Cover / profile photo par tap = gallery se badlo (menu khulta hai).
  $$("[data-cover-change]", el).forEach((b) => b.onclick = () => openImageMenu("cover"));
  $("[data-photo-change]", el).onclick = () => openImageMenu("photo");
  const gotoHome = $("[data-goto-home]", el);
  if (gotoHome) gotoHome.onclick = () => state.navigate("home");
}


// Settings page: profile se saari settings yahan aa gayi hain —
// header ke gear icon se khulta hai. Profile tab sirf profile hai.

// Phone (system) notification ki haalat Settings me saaf shabdon me.
function phoneNotifStatusText() {
  const perm = systemNotifPermission();
  if (perm === "granted") {
    return t("On hai — app khula ya background me ho to naya message/request phone par dikhega. App poori band ho tab wala push abhi nahi hai.");
  }
  if (perm === "denied") {
    return t("Browser ne rok rakha hai — browser ki site settings me YARI ke liye notification allow karo.");
  }
  if (perm === "unsupported") {
    return t("Is browser me phone notification support nahi hai. App install karke try karo.");
  }
  return t("Tap karke on karo — naya message ya friend request phone par dikhega (app khula/background me ho tab).");
}

export function renderSettings(el) {
  const p = state.profile;
  const settings = getSettings();
  const blockedProfiles = (p.blocked || [])
    .map((uid) => state.users.get(uid) || { uid, name: t("Delete ho chuka user"), username: "" });
  const themeName = THEMES.find((theme) => theme.id === settings.theme)?.name || "Midnight";
  const langMeta = LANGUAGES.find((l) => l.id === settings.language) || LANGUAGES[0];
  const disappearLabel = disappearOptions()
    .find((o) => o.hours === disappearingHours(settings.chat.disappearingDefault))?.label || "";
  const joined = p.createdAt
    ? new Date(toMillis(p.createdAt)).toLocaleDateString(languageLocale(),
        { day: "numeric", month: "short", year: "numeric" })
    : "";

  migrateOwnProfileDetails();
  healOwnSearchGrams();
  const maxDevices = maxDevicesForMe();
  const authEmail = state.user?.email
    && !state.user.email.toLowerCase().endsWith("@yari.local")
    ? state.user.email : "";
  const emailVerified = !!(p.email && authEmail
    && authEmail.toLowerCase() === p.email.toLowerCase()
    && state.user?.emailVerified);
  el.innerHTML = `
    <div class="greeting">${t("Settings")}</div>
    <div class="search-box settings-search">${icon("search")}
      <label class="sr-only" for="settings-search">${t("Settings me dhundho")}</label>
      <input class="input" id="settings-search" type="search" data-settings-search
        autocomplete="off" placeholder="${esc(t("Settings me dhundho…"))}" />
    </div>
    <div class="settings-no-result" data-settings-no-result hidden>${t("Is naam ki koi setting nahi mili. Dusra shabd try karo.")}</div>
    <div class="section-title">${t("Language, theme aur look")}</div>
    <div class="settings-list">
      <button class="setting-row" data-language-picker>${icon("globe")}
        <span class="grow"><b>${t("Language")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: langMeta.native }))} · ${t("English, हिन्दी ya Hinglish")}</span></span></button>
      <button class="setting-row" data-theme-picker>${icon("palette")}
        <span class="grow"><b>${t("Theme")}</b><br><span class="muted small">${esc(t("Abhi: {name} — 10 themes (8 dark, 2 light) me se choose karo", { name: themeName }))}</span></span></button>
      ${settings.theme === "glass" ? glassSliderHTML() : ""}
      <button class="setting-row" data-wallpaper-picker>${icon("image")}
        <span class="grow"><b>${t("Chat wallpaper")}</b><br><span class="muted small">${esc(state.profile?.verified === true ? t("Abhi: {name} — 10 wallpaper ya apni gallery photo", { name: wallpaperName(settings.appearance?.wallpaper) }) : t("Abhi: {name} — gallery photo sirf blue tick walon ke liye", { name: wallpaperName(settings.appearance?.wallpaper) }))}</span></span></button>
      ${switchRowHTML("palette", t("Girti barf (snowfall)"),
        t("App ke upar halki barf dheere-dheere giregi. Kabhi bhi band kar sakte ho."),
        "appearance.snowfall", settings.appearance?.snowfall !== false,
        p.verified !== true)}
      <button class="setting-row" data-font-picker>${icon("palette")}
        <span class="grow"><b>${t("Font")}</b><br><span class="muted small">${esc(t("Abhi: {name} — 16 alag-alag font style", { name: fontName(settings.appearance?.font) }))} · ${esc(fontSizeLabel(settings.appearance?.fontSize))}</span></span></button>
    </div>

    <div class="section-title">${t("Privacy")}</div>
    <div class="settings-list">
      <button class="setting-row" data-profile-visibility>${icon(settings.privacy?.profileVisibility === "public" ? "globe" : "lock")}
        <span class="grow"><b>${t("Profile kaun dekh sakta hai?")}</b><br><span class="muted small">${settings.privacy?.profileVisibility === "public"
          ? t("Abhi: Public — sab cover, about aur public posts dekh sakte hain. Photo to hamesha sabko dikhti hai.")
          : t("Abhi: Private — cover, about aur bio sirf aapko, posts sirf doston ko dikhti hain. Photo hamesha sabko dikhti hai.")}</span></span></button>
      <button class="setting-row" data-story-visibility>${icon("eye")}
        <span class="grow"><b>${t("Story kaun dekh sakta hai?")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: storyVisibilityLabel(normalizeStoryVisibility(settings.privacy?.storyVisibility)) }))}</span></span></button>
      <button class="setting-row" data-story-download>${icon("download")}
        <span class="grow"><b>${t("Story kaun download kar sakta hai?")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: storyDownloadLabel(normalizeStoryDownload(settings.privacy?.storyDownload)) }))}</span></span></button>
      <button class="setting-row" data-post-download>${icon("download")}
        <span class="grow"><b>${t("Post kaun download kar sakta hai?")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: postDownloadLabel(normalizePostDownload(settings.privacy?.postDownload)) }))}</span></span></button>
      <button class="setting-row" data-mention-policy>${icon("users")}
        <span class="grow"><b>${t("Mujhe kaun mention kar sakta hai?")}</b><br><span class="muted small">${esc(t("Abhi: {name}", { name: mentionPolicyLabel(normalizeMentionPolicy(settings.privacy?.mentionPolicy)) }))}</span></span></button>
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
    <div class="settings-list">
      ${switchRowHTML("chat", t("Message notifications"),
        t("Naya message aane par app ke andar notification dikhao"),
        "notifications.messages", settings.notifications.messages)}
      ${switchRowHTML("users", t("Social notifications"),
        t("Post par like/comment aur friend request par notification dikhao"),
        "notifications.social", settings.notifications.social)}
      ${switchRowHTML("volume", t("Notification sound"),
        t("Nayi notification par halki si awaaz"),
        "notifications.sound", settings.notifications.sound)}
      ${switchRowHTML("phone", t("Notification vibration"),
        t("Nayi notification par phone halka vibrate kare"),
        "notifications.vibration", settings.notifications.vibration)}
      <button class="setting-row" data-phone-notifs>${icon("bell")}
        <span class="grow"><b>${t("Phone par notification")}</b><br><span class="muted small">${esc(phoneNotifStatusText())}</span></span></button>
    </div>

    <div class="section-title">${t("Chat")}</div>
    <div class="settings-list">
      ${switchRowHTML("send", t("Enter dabane par message bhejo"),
        t("Band ho to Enter se nayi line banegi, bhejne ke liye send button dabao"),
        "chat.enterToSend", settings.chat.enterToSend)}
      ${switchRowHTML("check", t("Read receipts dikhao"),
        t("Band karne par doston ko nahi dikhega ki aapne unka message padh liya hai"),
        "chat.readReceipts", settings.chat.readReceipts)}
      <button class="setting-row" data-disappearing-picker>${icon("timer")}
        <span class="grow"><b>${t("Gayab hone wale messages")}</b><br><span class="muted small">${esc(t("Nayi chats ke liye default: {value}", { value: disappearLabel }))}</span></span></button>
      <button class="setting-row" data-retention-picker>${icon("timer")}
        <span class="grow"><b>${t("Messages kitne din rahenge")}</b><br><span class="muted small">${esc(t("Nayi chats ke liye default: {value} — uske baad purane messages auto-delete", { value: retentionDaysLabel(normalizeRetentionDays(settings.chat.retentionDefaultDays)) }))}</span></span></button>
      ${switchRowHTML("download", t("Photo/video auto-download"),
        t("Aayi hui photo khud device me save ho jayegi. Browser kabhi-kabhi bina tap ke download rok deta hai, aur file gallery ki jagah Download folder me ja sakti hai."),
        "chat.autoDownload", settings.chat.autoDownload)}
      ${switchRowHTML("globe", t("Auto-download sirf Wi-Fi par"),
        t("Mobile data bachega — Wi-Fi na ho to auto-download nahi hoga"),
        "chat.autoDownloadWifiOnly", settings.chat.autoDownloadWifiOnly,
        !settings.chat.autoDownload)}
    </div>

    <div class="section-title">${t("Account")}</div>
    <div class="settings-list">
      <button class="setting-row" data-blue-tick>${icon("shield")}
        <span class="grow"><b>${t("Blue tick (verified badge)")}</b><br><span class="muted small">${p.verified === true
          ? t("Aapke naam ke saath blue tick laga hai")
          : t("Request bhejo — admin approve karega to naam ke saath neela tick lagega")}</span></span></button>
      <button class="setting-row" data-email-settings>${icon("mail")}
        <span class="grow"><b>${t("Email")}</b><br><span class="muted small">${p.email
          ? `${esc(p.email)}${emailVerified ? ` · ${t("Verify ho chuka hai")}` : ""} · ${t("Badalna / verify karna")}`
          : t("Email nahi joda — tap karke jodo")}</span></span></button>
      <button class="setting-row" data-my-devices>${icon("phone")}
        <span class="grow"><b>${t("Meri devices")}</b><br><span class="muted small">${maxDevices === null
          ? t("Admin account par device limit nahi hai")
          : t("Ek account zyada se zyada {count} devices par chal sakta hai", { count: maxDevices })}</span></span></button>
      <button class="setting-row" data-change-password>${icon("lock")}
        <span class="grow"><b>${t("Password badlo")}</b><br><span class="muted small">${t("Mazboot naya password rakho — kam se kam 8 characters, letter + number")}</span></span></button>
      ${isAppInstalled() ? "" : `<button class="setting-row" data-install>${icon("download")}
        <span class="grow"><b>${t("YARI app install karo")}</b><br><span class="muted small">${t("Ek tap me phone par app lag jayega — home screen se seedha khulega.")}</span></span></button>`}
      <button class="setting-row" data-about>${icon("info")}
        <span class="grow"><b>${t("YARI ke baare me")}</b><br><span class="muted small">${t("Features aur seemayein (limitations)")}</span></span></button>
      <button class="setting-row" data-check-update>${icon("refresh")}
        <span class="grow"><b>${t("App version")}</b><br><span class="muted small">YARI ${APP_VERSION} · ${BUILD_DATE}</span></span></button>
      <button class="setting-row" data-logout style="color:var(--danger)">${icon("logout")}
        <span class="grow"><b>${t("Logout")}</b></span></button>
      <div data-account-security></div>
    </div>

    <div class="section-title">${t("Mera data is device par")}</div>
    <div class="settings-list">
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

    ${joined ? `<div class="profile-joined">${esc(t("YARI par {time} se hai", { time: joined }))}</div>` : ""}
  `;

  // Account security (email verification + account delete)
  // auth.js ka tayyar section yahan lagao.
  const securityEl = $("[data-account-security]", el);
  if (securityEl) {
    renderAccountSecuritySection(securityEl, {
      onDeleted: () => state.refresh(),
    });
  }
  $("[data-check-update]", el)?.addEventListener("click", async () => {
    const { checkForUpdateNow } = await import("./update.js");
    const r = await checkForUpdateNow();
    if (r?.status === "latest") toast(t("App version"));
  });
  // #43 Settings search: likhte hi rows filter hon, khaali section
  // chhup jaye. Section ke naam se search karne par uski saari
  // settings dikhti hain.
  const searchInput = $("[data-settings-search]", el);
  searchInput.oninput = () => {
    const q = searchInput.value.trim().toLowerCase();
    let anyVisible = false;
    $$(".section-title", el).forEach((title) => {
      const list = title.nextElementSibling;
      if (!list?.classList.contains("settings-list")) return;
      const sectionMatch = !q || title.textContent.toLowerCase().includes(q);
      let sectionVisible = false;
      [...list.children].forEach((row) => {
        if (!row.classList.contains("setting-row")
            && !row.classList.contains("glass-slider")
            && !row.hasAttribute("data-account-security")) return;
        const match = sectionMatch
          || row.textContent.toLowerCase().includes(q);
        row.hidden = !match;
        if (match) sectionVisible = true;
      });
      title.hidden = !sectionVisible;
      list.hidden = !sectionVisible;
      if (sectionVisible) anyVisible = true;
    });
    $("[data-settings-no-result]", el).hidden = anyVisible;
  };
  $("[data-email-settings]", el).onclick = openEmailSettings;
  $("[data-language-picker]", el).onclick = openLanguagePicker;
  $("[data-theme-picker]", el).onclick = openThemePicker;
  bindGlassSlider(el); // Glass ho tabhi slider hai, warna no-op
  const appearanceDeps = {
    uid: state.user.uid, getSettings, updateSettings,
    refresh: () => state.refresh(),
  };
  $("[data-wallpaper-picker]", el).onclick = () => openWallpaperPicker(appearanceDeps);
  $("[data-font-picker]", el).onclick = () => openFontPicker(appearanceDeps);
  $("[data-disappearing-picker]", el).onclick = openDisappearingPicker;
  $("[data-retention-picker]", el).onclick = openRetentionDefaultPicker;
  $("[data-profile-visibility]", el).onclick = openProfileVisibilityPicker;
  $("[data-story-visibility]", el).onclick = () => openStoryPrivacyPicker("visibility");
  $("[data-story-download]", el).onclick = () => openStoryPrivacyPicker("download");
  $("[data-post-download]", el).onclick = () => openPostDownloadPicker();
  $("[data-mention-policy]", el).onclick = () => openMentionPolicyPicker();
  // Saare switches ek hi raaste se: updateSettings device + account
  // me save karta hai. Toast nahi — switch ka badalna hi jawab hai,
  // aur refresh nahi karte taaki scroll ki jagah na khoye.
  $$("[data-setting]", el).forEach((input) => {
    input.onchange = async () => {
      const [group, key] = input.dataset.setting.split(".");
      // Snowfall turant lage/hate — save background me hoga.
      if (input.dataset.setting === "appearance.snowfall") {
        syncSnowfall(input.checked && state.profile?.verified === true);
      }
      // Sync fail ho to onSettingsSyncFailed wala toast aayega.
      await updateSettings(state.user.uid, { [group]: { [key]: input.checked } });
      // Auto-download band ho to Wi-Fi wala switch bekaar hai —
      // use halka/disabled dikhao taaki dead na lage.
      if (input.dataset.setting === "chat.autoDownload") state.refresh();
    };
  });
  $("[data-blue-tick]", el).onclick = openVerificationModal;
  const phoneNotifBtn = $("[data-phone-notifs]", el);
  if (phoneNotifBtn) phoneNotifBtn.onclick = async () => {
    const perm = systemNotifPermission();
    if (perm === "granted") { toast(t("Phone notification pehle se on hai.")); return; }
    if (perm === "denied") {
      toast(t("Browser ne rok rakha hai — browser ki site settings me YARI ke liye notification allow karo."), true);
      return;
    }
    if (perm === "unsupported") {
      toast(t("Is browser me phone notification support nahi hai. App install karke try karo."), true);
      return;
    }
    const result = await requestSystemNotifPermission();
    if (result === "granted") toast(t("Phone notification on ho gayi."));
    else toast(t("Notification on nahi hui — permission nahi mili."), true);
    state.refresh();
  };
  $("[data-my-devices]", el).onclick = openMyDevices;
  $("[data-change-password]", el).onclick = openChangePassword;
  $("[data-blocked-list]", el).onclick = () => openBlockedList(blockedProfiles);
  const installBtn = $("[data-install]", el);
  if (installBtn) installBtn.onclick = () => promptInstallOrHelp(); // ek click = native install dialog
  $("[data-about]", el).onclick = openAbout;
  $("[data-logout]", el).onclick = async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    btn.disabled = true;
    const original = btn.innerHTML;
    btn.innerHTML = `${icon("logout")}<span class="grow"><b>${t("Logout ho raha hai…")}</b></span>`;
    try {
      // Settings sync baki ho to pehle use pura hone do (max 3
      // second) taaki aakhri setting account me pahunch jaye.
      await Promise.race([
        flushSettingsSync().catch(() => {}),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      await logout();
      toast(t("Logout ho gaya. Phir milenge!"));
    } catch (err) {
      toast(friendlyError(err), true);
      btn.disabled = false;
      btn.innerHTML = original;
    }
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

// Profile photo / cover gallery se lagao. Halki compression sirf
// yahin hoti hai: profile max ~800px, cover max ~1600px chauda,
// JPEG quality 0.85 — quality lagbhag waisi hi, file halki.
// Chat/post/story media original quality hi jata hai.
async function changeProfileImage(kind) {
  const isPhoto = kind === "photo";
  const picked = await pickGalleryPhoto({
    aspect: isPhoto ? 1 : 3, round: isPhoto,
    outW: isPhoto ? 800 : 1600,
    quality: 0.85, format: "image/jpeg",
    maxInputBytes: 25 * 1024 * 1024,
    localKey: `${isPhoto ? "profile-photo" : "profile-cover"}-${state.user.uid}`,
    folder: "yari/profiles",
    title: isPhoto ? t("Profile photo set karo") : t("Cover photo set karo"),
  });
  if (!picked) return false;
  if (!picked.local) {
    if (isPhoto) {
      await updateDoc(doc(db, "users", state.user.uid),
        { photoURL: picked.url, photoPublicId: picked.publicId || "" });
    } else {
      // Cover private details me hai — Private profile par public
      // doc me nahi jayega, Public par jayega.
      await saveProfileDetails({
        coverURL: picked.url, coverPublicId: picked.publicId || "",
      });
    }
  } else {
    await loadLocalProfileImages(state.user.uid);
  }
  toast(picked.local
    ? t("Photo lag gayi — sirf is device par save hai.")
    : isPhoto ? t("Photo lag gayi!") : t("Cover lag gaya!"));
  state.refresh();
  return true;
}

async function removeProfileImage(kind) {
  const isPhoto = kind === "photo";
  const p = state.profile;
  await localImageDelete(
    `${isPhoto ? "profile-photo" : "profile-cover"}-${state.user.uid}`).catch(() => {});
  if (isPhoto ? p.photoURL : ownProfileDetails(p).coverURL) {
    if (isPhoto) {
      await updateDoc(doc(db, "users", state.user.uid),
        { photoURL: "", photoPublicId: "" });
    } else {
      await saveProfileDetails({ coverURL: "", coverPublicId: "" });
    }
  }
  setLocalImageOverride(state.user.uid, {});
  await loadLocalProfileImages(state.user.uid);
  toast(isPhoto ? t("Photo hat gayi.") : t("Cover hat gaya."));
  state.refresh();
}

// Cover/photo par tap karne par chhota menu: gallery se lagao ya hatao.
function openImageMenu(kind) {
  const isPhoto = kind === "photo";
  const p = state.profile;
  const has = isPhoto
    ? !!(p.photoURL || localPhotoUrl(p.uid))
    : !!(ownProfileDetails(p).coverURL || localCoverUrl(p.uid));
  const { root, close } = openModal(`
    <div class="modal-title">${icon("camera")} ${isPhoto
      ? t("Profile photo badlo") : t("Cover photo badlo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${t("Gallery se apni photo lagao. Photo halki si compress hogi taaki jaldi load ho — quality lagbhag waisi hi rahegi.")}
      ${isMediaConfigured ? "" : t("Abhi media storage connect nahi hai, isliye photo sirf is device par save hogi.")}
    </p>
    <button class="btn btn-primary btn-block" data-img-gallery>${icon("image")}
      ${isPhoto ? t("Gallery se photo lagao") : t("Gallery se cover lagao")}</button>
    ${has ? `<button class="btn btn-ghost btn-block" data-img-remove
      style="margin-top:10px;color:var(--danger)">${isPhoto
        ? t("Photo hatao") : t("Cover hatao")}</button>` : ""}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $("[data-img-gallery]", root).onclick = async () => {
    try {
      if (await changeProfileImage(kind)) close();
      // Crop cancel/back hua to ye menu wapas kholo — modal ek hi
      // hai, crop khulte hi menu hat gaya tha; user atka na rahe.
      else openImageMenu(kind);
    } catch (err) { toast(friendlyError(err), true); openImageMenu(kind); }
  };
  const removeBtn = $("[data-img-remove]", root);
  if (removeBtn) removeBtn.onclick = async () => {
    try { await removeProfileImage(kind); close(); }
    catch (err) { toast(friendlyError(err), true); }
  };
}

function openEditProfile(focusBio = false, draft = null) {
  const p = { ...state.profile, ...ownProfileDetails() };
  // draft = photo badalne se pehle ke unsaved values (modal ek hi
  // hai, crop khulte hi edit modal hat jata hai — draft wapas
  // bharne se likha hua bio/naam/link udta nahi).
  const val = (key) => draft?.[key] ?? p[key] ?? "";
  const { root, close } = openModal(`
    <div class="modal-title">${t("Profile badlo")}</div>
    <div class="field"><label for="p-name">${t("Poora naam")}</label>
      <input class="input" id="p-name" data-p-name maxlength="60" value="${esc(val("name"))}" /><div class="hint" data-count-for="data-p-name"></div></div>
    <div class="field"><label for="p-username">${t("Username")}</label>
      <input class="input" id="p-username" value="@${esc(p.username)}" maxlength="21" disabled />
      <div class="hint">${t("Username badla nahi ja sakta — yahi aapki pehchan hai, aur har username sirf ek hi hota hai.")} ${t("Har username sirf ek hi banda le sakta hai. 3-20 characters, letters/numbers/./_")}</div></div>
    <div class="field"><label for="p-about">${t("About / status")}</label>
      <input class="input" id="p-about" data-p-about maxlength="80" placeholder="${esc(t("Jaise: Busy hoon, baad me baat karte hain"))}" value="${esc(val("about"))}" /><div class="hint" data-count-for="data-p-about"></div>
      <div class="hint">${t("Private profile par ye sirf aapko dikhega; public profile par sabko dikhega.")}</div></div>
    <div class="bio-card" data-bio-card>
      <div class="bio-card-title">${icon("globe")} ${t("Bio aur social links")}</div>
      <div class="field"><label for="p-bio">${t("Bio")}</label>
        <textarea class="input" id="p-bio" data-p-bio maxlength="160" placeholder="${esc(t("Ek line apne baare me"))}">${esc(val("bio"))}</textarea><div class="hint" data-count-for="data-p-bio"></div></div>
      <div class="field"><label for="p-pronouns">${t("Pronouns")}</label>
        <input class="input" id="p-pronouns" data-p-pronouns maxlength="30" placeholder="${esc(t("Jaise: he/him, she/her, they/them"))}" value="${esc(val("pronouns"))}" />
        <div class="hint">${t("Optional hai — profile par username ke saath dikhega.")}</div></div>
      <div class="bio-social-head">${t("Dusre social media links")}</div>
      <div class="hint" style="margin-bottom:10px">${esc(t("Zyada se zyada {count} links. Platform choose karo, niche link dalo — save karne par us platform ka icon khud lag jayega. Dost wahan bhi follow kar sakenge.", { count: MAX_SOCIAL_LINKS }))}</div>
      <div data-social-rows></div>
      <button type="button" class="btn btn-ghost btn-block social-add-btn" data-social-add>${t("+ Link jodo")}</button>
    </div>
    <div class="field"><span class="field-label">${t("Profile photo")}</span>
      <div class="profile-photo-actions">
        <button type="button" class="btn btn-ghost" data-p-photo-btn>${icon("image")} ${t("Gallery se photo lagao")}</button>
        ${(p.photoURL || localPhotoUrl(p.uid)) ? `<button type="button" class="btn btn-ghost" data-p-photo-remove style="color:var(--danger)">${t("Photo hatao")}</button>` : ""}
      </div>
      <div class="hint">${isMediaConfigured
        ? t("Photo crop karke account me save hogi — sab doston ko dikhegi.")
        : t("Abhi media storage connect nahi hai, isliye photo sirf is device par save hogi aur sirf aapko dikhegi.")}
        ${t("Photo halki si compress hogi taaki jaldi load ho — quality lagbhag waisi hi rahegi.")}</div></div>
    <div class="field"><span class="field-label">${t("Cover photo (profile ke peeche)")}</span>
      <div class="profile-photo-actions">
        <button type="button" class="btn btn-ghost" data-p-cover-btn>${icon("image")} ${t("Gallery se cover lagao")}</button>
        ${(p.coverURL || localCoverUrl(p.uid)) ? `<button type="button" class="btn btn-ghost" data-p-cover-remove style="color:var(--danger)">${t("Cover hatao")}</button>` : ""}
      </div>
      <div class="hint">${isMediaConfigured
        ? t("Cover photo account me save hogi — profile par sabko dikhegi.")
        : t("Abhi media storage connect nahi hai, isliye cover sirf is device par save hoga.")}
        ${t("Photo halki si compress hogi taaki jaldi load ho — quality lagbhag waisi hi rahegi.")}</div></div>
    <div data-p-error></div>
    <button class="btn btn-primary btn-block" data-p-save>${t("Save karo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  // Social links rows: platform choose + niche link. Icon link ke
  // domain se khud badalta hai (instagram.com -> Instagram).
  const socialRows = $("[data-social-rows]", root);
  let socialRowSeq = 0;
  const addSocialRow = (link = { platform: "instagram", url: "" }) => {
    if (socialRows.children.length >= MAX_SOCIAL_LINKS) return;
    const row = document.createElement("div");
    row.className = "social-edit-row";
    const n = ++socialRowSeq;
    row.innerHTML = `
      <div class="social-edit-head">
        <span data-social-icon>${socialIconHTML(link.platform)}</span>
        <label class="sr-only" for="social-platform-${n}">${t("Social media ka naam")}</label>
        <select class="input" id="social-platform-${n}" data-social-platform>
          ${SOCIAL_PLATFORMS.map((pl) => `<option value="${pl.id}"${pl.id === link.platform ? " selected" : ""}>${esc(pl.label)}</option>`).join("")}
        </select>
        <button type="button" class="social-remove" data-social-remove aria-label="${esc(t("Link hatao"))}">✕</button>
      </div>
      <label class="sr-only" for="social-url-${n}">${t("Link dalo — jaise instagram.com/username")}</label>
      <input class="input" id="social-url-${n}" data-social-url inputmode="url" autocomplete="off"
        placeholder="${esc(t("Link dalo — jaise instagram.com/username"))}" value="${esc(link.url)}" />`;
    const select = $("[data-social-platform]", row);
    const urlInput = $("[data-social-url]", row);
    const iconBox = $("[data-social-icon]", row);
    select.onchange = () => { iconBox.innerHTML = socialIconHTML(select.value); };
    urlInput.oninput = () => {
      const cleaned = cleanSocialUrl(urlInput.value);
      if (!cleaned.error) {
        const detected = detectPlatformFromUrl(cleaned.url);
        if (detected !== "website") {
          select.value = detected;
          iconBox.innerHTML = socialIconHTML(detected);
        }
      }
    };
    $("[data-social-remove]", row).onclick = () => { row.remove(); refreshAddBtn(); };
    socialRows.appendChild(row);
    refreshAddBtn();
  };
  const refreshAddBtn = () => {
    const btn = $("[data-social-add]", root);
    const full = socialRows.children.length >= MAX_SOCIAL_LINKS;
    btn.disabled = full;
    btn.textContent = full
      ? t("Links pure ho gaye ({count}/{count})", { count: MAX_SOCIAL_LINKS })
      : t("+ Link jodo");
  };
  // Character counter: maxlength par typing kyun ruki, saaf dikhe.
  $$("[data-count-for]", root).forEach((hint) => {
    const input = $(`[${hint.dataset.countFor}]`, root);
    if (!input) return;
    const show = () => {
      hint.textContent = `${input.value.length}/${input.maxLength}`;
    };
    input.addEventListener("input", show);
    show();
  });
  const savedLinks = draft?.socialLinks?.length ? draft.socialLinks : normalizeSocialLinks(p.socialLinks);
  if (savedLinks.length) savedLinks.forEach(addSocialRow);
  else addSocialRow(); // khaali row pehle se — feature bina dhundhe dikhe
  $("[data-social-add]", root).onclick = () => addSocialRow();
  if (focusBio) {
    // Profile ke "Bio + social links" button se aaye hain:
    // Bio card tak scroll karke highlight karo.
    requestAnimationFrame(() => {
      const card = $("[data-bio-card]", root);
      card?.scrollIntoView({ behavior: "smooth", block: "start" });
      card?.classList.add("bio-card-flash");
    });
  }

  const captureDraft = () => ({
    name: $("[data-p-name]", root).value,
    about: $("[data-p-about]", root).value,
    bio: $("[data-p-bio]", root).value,
    pronouns: $("[data-p-pronouns]", root).value,
    socialLinks: [...socialRows.children].map((row) => ({
      platform: $("[data-social-platform]", row).value,
      url: $("[data-social-url]", row).value,
    })).filter((l) => l.url.trim()),
  });
  const galleryPhoto = async (kind) => {
    const draftNow = captureDraft();
    try {
      await changeProfileImage(kind);
      openEditProfile(false, draftNow); // likha hua wapas, save baki hai
    } catch (err) { toast(friendlyError(err), true); openEditProfile(false, draftNow); }
  };
  $("[data-p-photo-btn]", root).onclick = () => galleryPhoto("photo");
  $("[data-p-cover-btn]", root).onclick = () => galleryPhoto("cover");
  const removePhoto = async (kind) => {
    const draftNow = captureDraft();
    try { await removeProfileImage(kind); openEditProfile(false, draftNow); }
    catch (err) { toast(friendlyError(err), true); }
  };
  const photoRemove = $("[data-p-photo-remove]", root);
  if (photoRemove) photoRemove.onclick = () => removePhoto("photo");
  const coverRemove = $("[data-p-cover-remove]", root);
  if (coverRemove) coverRemove.onclick = () => removePhoto("cover");
  $("[data-p-save]", root).onclick = async (e) => {
    const name = $("[data-p-name]", root).value.trim();
    const errBox = $("[data-p-error]", root);
    if (name.length < 2) { errBox.innerHTML = `<div class="form-error">${t("Naam kam se kam 2 characters ka rakho.")}</div>`; return; }
    // Social links validate karo — galat link par saaf error.
    const socialLinks = [];
    for (const row of socialRows.children) {
      const rawUrl = $("[data-social-url]", row).value.trim();
      if (!rawUrl) continue;
      const cleaned = cleanSocialUrl(rawUrl);
      if (cleaned.error) {
        errBox.innerHTML = `<div class="form-error">${esc(t(cleaned.error))}</div>`;
        $("[data-social-url]", row).focus();
        return;
      }
      const chosen = $("[data-social-platform]", row).value;
      const detected = detectPlatformFromUrl(cleaned.url);
      const platform = detected !== "website" ? detected
        : (platformIdFromName(chosen) || "website");
      if (!socialLinks.some((l) => l.url === cleaned.url)) {
        socialLinks.push({ platform, url: cleaned.url });
      }
    }
    e.target.disabled = true;
    e.target.textContent = t("Save ho raha hai…");
    try {
      const pronouns = $("[data-p-pronouns]", root).value.trim();
      await updateDoc(doc(db, "users", state.user.uid), {
        name,
        // Pronouns yahan public doc me NAHI — saveProfileDetails
        // profile Public/Private ke hisaab se tay karega.
        // Naam badla to searchGrams bhi naye naam se — warna
        // search purane naam par atki rahegi.
        searchGrams: buildSearchGrams(name,
          state.profile.usernameLower
            || (state.profile.username || "").toLowerCase()),
      });
      // About/bio/social links/pronouns private details me
      // (Private par public doc scrub, Public par public doc me
      // bhi; details doc mirror har haal me sync hota hai).
      await saveProfileDetails({
        bio: $("[data-p-bio]", root).value.trim(),
        about: $("[data-p-about]", root).value.trim(),
        socialLinks: socialLinks.slice(0, MAX_SOCIAL_LINKS),
        pronouns,
      });
      toast(t("Profile update ho gayi."));
      close();
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = t("Save karo");
    }
  };
}

// Email: jodna addEmailToProfile se, badalna changeEmail se,
// verify sendVerificationEmail se (sab auth.js me hain).
function openEmailSettings() {
  const p = state.profile;
  const authEmail = state.user?.email
    && !state.user.email.toLowerCase().endsWith("@yari.local")
    ? state.user.email : "";
  const verifyState = emailVerificationState(state.user);
  const verified = !!(p.email && verifyState.verified
    && verifyState.email.toLowerCase() === p.email.toLowerCase());
  const { root, close } = openModal(`
    <div class="modal-title">${icon("mail")} ${t("Email")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${p.email
        ? `${esc(t("Abhi wala email: {email}", { email: p.email }))}${verified ? ` · ${t("Verify ho chuka hai")}` : ""}`
        : t("Abhi koi email nahi joda hai. Email jodne se password bhoolne par reset link mil sakega.")}
    </p>
    <div class="field"><label for="email-new">${p.email ? t("Naya email") : t("Email")}</label>
      <input class="input" id="email-new" type="email" data-email-new
        autocomplete="email" autocapitalize="none" spellcheck="false"
        placeholder="you@example.com" value="${esc(p.email ? "" : authEmail)}" /></div>
    <div class="field"><label for="email-password">${t("Abhi wala password")}</label>
      <div class="input-wrap">
        <input class="input" id="email-password" type="password" data-email-password autocomplete="current-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div>
      <div class="hint">${t("Suraksha ke liye password se confirm hota hai ki account aapka hi hai.")}</div></div>
    <div data-email-error></div>
    ${p.email ? `
    <button class="btn btn-primary btn-block" data-email-change>${t("Email badal do")}</button>
    ${verifyState.applicable && !verified
      ? `<button class="btn btn-ghost btn-block" data-email-verify style="margin-top:10px">${t("Verification email bhejo")}</button>`
      : verified ? ""
      : `<div class="hint" style="margin-top:10px">${t("Is account ka login username se hai, isliye verification email nahi bheja ja sakta. Aapka email profile me save hai.")}</div>`}`
    : `<button class="btn btn-primary btn-block" data-email-add>${t("Email jod do")}</button>`}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $$("[data-pw]", root).forEach((btn) => btn.onclick = () => {
    const input = btn.parentElement.querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? t("Chhupao") : t("Dikhao");
  });
  const errBox = $("[data-email-error]", root);
  const fail = (msg) => {
    errBox.innerHTML = `<div class="form-error">${esc(msg)}</div>`;
  };
  const readForm = () => ({
    email: $("[data-email-new]", root).value.trim(),
    password: $("[data-email-password]", root).value,
  });
  const addBtn = $("[data-email-add]", root);
  if (addBtn) addBtn.onclick = async (e) => {
    const { email, password } = readForm();
    if (!isValidEmail(email)) { fail(t("Email sahi nahi lag raha. Dobara check karo.")); return; }
    e.target.disabled = true;
    try {
      const { warning } = await addEmailToProfile({ email, password });
      toast(warning || t("Email jud gaya!"));
      close();
      state.refresh();
    } catch (err) {
      fail(friendlyError(err));
      e.target.disabled = false;
    }
  };
  const changeBtn = $("[data-email-change]", root);
  if (changeBtn) changeBtn.onclick = async (e) => {
    const { email, password } = readForm();
    if (!isValidEmail(email)) { fail(t("Email sahi nahi lag raha. Dobara check karo.")); return; }
    if (email.toLowerCase() === (p.email || "").toLowerCase()) {
      fail(t("Ye wahi email hai jo pehle se laga hai. Naya email likho.")); return;
    }
    e.target.disabled = true;
    try {
      const result = await changeEmail({ email, password });
      // Sachai: username-login wale account me sirf profile wala
      // email badalta hai, login email/verification link nahi
      // jata — toast bhi wahi bole.
      toast(result?.warning
        || (verifyState.applicable
          ? t("Email badal gaya! Naye email par verification link gaya hoga — use khol kar verify kar lo.")
          : t("Profile wala email badal gaya. Login ab bhi username se hi hoga — is account par verification email nahi jata.")));
      close();
      state.refresh();
    } catch (err) {
      fail(friendlyError(err));
      e.target.disabled = false;
    }
  };
  const verifyBtn = $("[data-email-verify]", root);
  if (verifyBtn) verifyBtn.onclick = async (e) => {
    e.target.disabled = true;
    try {
      const result = await sendVerificationEmail();
      toast(result?.alreadyVerified
        ? t("Verify ho chuka hai")
        : t("Verification email bhej diya. Inbox aur spam folder check karo."));
      close();
    } catch (err) {
      fail(friendlyError(err));
      e.target.disabled = false;
    }
  };
}

export function openChangePassword() {
  // Reauth provider ke hisaab se — pehle sirf synthetic
  // (username@yari.local) credential try hota tha, isliye email
  // aur Google users ke liye password change hamesha fail tha.
  //  - Username account: synthetic email + purana password.
  //  - Email account: asli email + purana password.
  //  - Dono jude hon to dono credential ek-ek karke try hote hain
  //    (purana password jis login ka ho, wahi chal jayega).
  //  - Google-only account: purana password hai hi nahi — Google
  //    popup se reauth karke naya password link karte hain, phir
  //    email + password se bhi login chalega.
  //  - Inke alawa koi provider ho to saaf message, dead form nahi.
  const user = auth.currentUser;
  const providers = user?.providerData || [];
  const passwordEmails = providers
    .filter((pr) => pr.providerId === "password" && pr.email)
    .map((pr) => pr.email);
  const syntheticEmail = passwordEmails
    .find((email) => email.toLowerCase().endsWith("@yari.local"));
  // Asli email wala password credential (reauth ke liye) aur
  // dikhane wala email alag rakho — profile email hone ka matlab
  // ye nahi ki email+password login juda bhi hai.
  const realPasswordEmail = passwordEmails
    .find((email) => !email.toLowerCase().endsWith("@yari.local")) || "";
  const realEmail = realPasswordEmail
    || (user?.email && !user.email.toLowerCase().endsWith("@yari.local")
      ? user.email : "")
    || state.profile?.email || "";
  const hasPassword = passwordEmails.length > 0;
  const hasGoogle = providers.some((pr) => pr.providerId === "google.com");
  const mode = !user ? "none"
    : hasPassword ? "password"
    : hasGoogle && user.email ? "google" : "unsupported";
  const intro = mode === "google"
    ? `<p class="muted" style="line-height:1.55;margin-bottom:14px">${
        esc(t("Ye Google account hai — abhi iska koi password nahi hai. Naya password set karne par pehle Google popup se confirm hoga, phir {email} + naye password se bhi login kar sakoge.",
          { email: user.email || realEmail }))}</p>`
    : mode === "unsupported"
      ? `<div class="form-error">${
          esc(t("Is account ka password yahan se badalna mumkin nahi hai — ye account {provider} se bana hai. Usi tareeke se login karo, ya admin se kaho.",
            { provider: providers[0]?.providerId || "Google" }))}</div>`
      : mode === "none"
        ? `<div class="form-error">${esc(t("Pehle login karo."))}</div>`
        : "";
  const oldField = mode === "password" ? `
    <div class="field"><label for="cp-old">${t("Abhi wala password")}</label>
      <div class="input-wrap">
        <input class="input" id="cp-old" type="password" data-cp-old autocomplete="current-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div>
      <div class="hint">${esc(syntheticEmail && !realPasswordEmail
        ? t("Ye username wale login ka password hai.")
        : syntheticEmail
          ? t("Username ya {email} — jis login ka password yaad ho, wahi likho.", { email: realPasswordEmail })
          : t("Ye {email} wale login ka password hai.", { email: realPasswordEmail || realEmail }))}</div></div>` : "";
  const newFields = (mode === "password" || mode === "google") ? `
    <div class="field"><label for="cp-new">${t("Naya password")}</label>
      <div class="input-wrap">
        <input class="input" id="cp-new" type="password" data-cp-new autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div>
      <div class="hint">${t("Kam se kam 8 characters, letter aur number dono. Aam password nahi chalega.")}</div>${strengthMeterHTML()}</div>
    <div class="field"><label for="cp-new2">${t("Naya password dobara")}</label>
      <div class="input-wrap">
        <input class="input" id="cp-new2" type="password" data-cp-new2 autocomplete="new-password" />
        <button type="button" class="pw-toggle" data-pw>${t("Dikhao")}</button>
      </div></div>
    <div data-cp-error></div>
    <button class="btn btn-primary btn-block" data-cp-save>${
      mode === "google"
        ? t("Google se confirm karo aur password set karo")
        : t("Password badal do")}</button>` : "";
  const { root, close } = openModal(`
    <div class="modal-title">${t("Password badlo")}</div>
    ${intro}${oldField}${newFields}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  $$("[data-pw]", root).forEach((btn) => btn.onclick = () => {
    const input = btn.parentElement.querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? t("Chhupao") : t("Dikhao");
  });
  bindStrengthMeter(root, "[data-cp-new]");
  const saveBtn = $("[data-cp-save]", root);
  if (!saveBtn) return;
  saveBtn.onclick = async (e) => {
    const newPw = $("[data-cp-new]", root).value;
    const newPw2 = $("[data-cp-new2]", root).value;
    const errBox = $("[data-cp-error]", root);
    const fail = (msg) => {
      errBox.innerHTML = `<div class="form-error">${esc(msg)}</div>`;
    };
    const pwError = validateStrongPassword(newPw,
      [state.profile?.name, state.profile?.username,
       (realEmail || "").split("@")[0]]);
    if (pwError) { fail(pwError); return; }
    if (newPw !== newPw2) { fail(t("Dono naye password ek jaise nahi hain.")); return; }
    e.target.disabled = true;
    try {
      if (mode === "google") {
        if (!user.email) {
          fail(t("Is account ka password yahan se badalna mumkin nahi hai — ye account {provider} se bana hai. Usi tareeke se login karo, ya admin se kaho.",
            { provider: "Google" }));
          e.target.disabled = false;
          return;
        }
        // reauthenticateWithPopup firebase-init.js se export nahi
        // hota; wahi CDN module (ek hi URL = ek hi instance)
        // seedha import karo.
        const { reauthenticateWithPopup } = await import(
          "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js");
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ login_hint: user.email });
        await reauthenticateWithPopup(user, provider);
        if (auth.currentUser?.uid !== user.uid) {
          throw Object.assign(new Error("user-mismatch"),
            { code: "auth/user-mismatch" });
        }
        try {
          await linkWithCredential(user,
            EmailAuthProvider.credential(user.email, newPw));
        } catch (err) {
          // Password provider pehle se jud gaya ho to seedha badlo
          // (Google reauth abhi-abhi hua hai, recent-login ok hai).
          if (err?.code !== "auth/provider-already-linked") throw err;
          await updatePassword(user, newPw);
        }
        await markPasswordStrong(user.uid);
        toast(t("Password set ho gaya. Ab Google se bhi aur email + password se bhi login kar sakte ho."));
        close();
        state.refresh();
        return;
      }
      const oldPw = $("[data-cp-old]", root).value;
      if (!oldPw) { fail(t("Password likho.")); e.target.disabled = false; return; }
      // Candidate emails sirf wahi jo asal me password provider
      // se jude hain: synthetic (username) pehle, phir asli email.
      // Profile email ko credential mat banao — email-login juda
      // na ho to wo try hamesha fail hoga.
      const candidates = [...new Set(
        [syntheticEmail, realPasswordEmail].filter(Boolean))];
      if (!candidates.length && state.profile?.username) {
        candidates.push(usernameToEmail(state.profile.username));
      }
      let reauthed = false;
      let lastErr = null;
      for (const email of candidates) {
        try {
          await reauthenticateWithCredential(user,
            EmailAuthProvider.credential(email, oldPw));
          reauthed = true;
          break;
        } catch (err) {
          lastErr = err;
          // Galat password par dusra candidate try karo; network/
          // rate-limit jaisi galti par ruk jao (faltu try nahi).
          if (!["auth/invalid-credential", "auth/wrong-password",
            "auth/user-not-found", "auth/invalid-login-credentials"]
            .includes(err?.code)) break;
        }
      }
      if (!reauthed) throw lastErr || new Error(t("Password likho."));
      await updatePassword(user, newPw);
      await markPasswordStrong(user.uid);
      toast(t("Password badal gaya. Agli baar naye password se login karna."));
      close();
      state.refresh();
    } catch (err) {
      fail(friendlyError(err));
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

function openAbout() {
  openModal(`
    <div class="modal-title">${t("YARI ke baare me")}</div>
    <p style="line-height:1.65;margin-bottom:12px">
      ${t("YARI doston ke liye social app hai — private chat, group chat, photo/file, feed aur 24 ghante ki stories (story me chhota video bhi). Profile photo sabko dikhti hai; profile Public ya Private rakhna aapke haath me hai, aur har post bhi Public ya sirf doston ke liye ho sakti hai. Ye Chrome me chalta hai, home screen par shortcut bana kar app ki tarah use kar sakte ho.")}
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
    <p class="muted" style="line-height:1.55;margin-bottom:12px">${maxDevicesForMe() === null
      ? t("Admin account par device limit nahi hai.")
      : t("Ek account zyada se zyada {count} devices par chal sakta hai. Koi device hataoge to wahan logout ho jayega aur slot free ho jayega.", { count: maxDevicesForMe() })}</p>
    <div data-devices-list><div class="muted">${t("Load ho rahi hain…")}</div></div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${t("Band karo")}</button>`);
  const holder = $("[data-devices-list]", root);
  const draw = async () => {
    try {
      const devices = activeDevices(await listDevices(state.user.uid));
      const myId = getDeviceId();
      holder.innerHTML = (devices.length
        ? `<div class="hint" style="margin-bottom:8px">${esc(t("Abhi {count} device active hai", { count: devices.length }))}</div>` : "")
        + (devices.length ? devices.map((d) => `
        <div class="setting-row">${icon("phone")}
          <span class="grow"><b>${esc(d.label || t("Device"))}</b>${d.id === myId ? ` <span class="admin-tag">${t("Ye device")}</span>` : ""}<br>
          <span class="muted small">${t("Aakhri baar active: {time}", { time: fmtAgo(d.lastSeen) })}</span></span>
          ${d.id === myId ? "" : `<button class="btn btn-ghost btn-sm" data-remove-device="${esc(d.id)}">${t("Hatao")}</button>`}
        </div>`).join("")
        : `<div class="empty">${t("Koi device nahi mili.")}</div>`);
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
