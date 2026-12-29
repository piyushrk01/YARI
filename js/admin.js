// YARI — Admin Panel (sirf app owner ke liye).
//
// Admin kaun hai, ye Firestore ke admins/{uid} document se tay hota
// hai. Pehla admin Firebase Console se banta hai (README me steps
// hain): owner pehle app me apna account banaye, phir Console me
// admins collection me uske uid naam ka document banaya jaye.
// Rules (firestore.rules) admin ko sab kuch padhne/badlane/delete
// karne dete hain; bina admin doc ke ye panel dikhta hi nahi aur
// rules bhi rok dete hain — sirf UI chhupana suraksha nahi hai.

import {
  db, auth, collection, collectionGroup, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc, query,
  where, limit, orderBy, limitToLast, serverTimestamp, getCountFromServer,
  deleteField, writeBatch, runTransaction, sendPasswordResetEmail, EmailAuthProvider,
  reauthenticateWithCredential, reauthenticateWithPopup, GoogleAuthProvider,
  onAuthStateChanged,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, fmtAgo, fmtTime, fmtSize, toast, openModal,
  confirmModal, friendlyError, icon, userName, toMillis, nameHTML,
  verifiedBadge,
} from "./core.js";
import { t } from "./i18n.js";
import { APP_VERSION } from "./version.js";
import { listDevices, activeDevices, clearAllDevices } from "./devices.js";
import { sweepExpiredStories, isStoryExpired } from "./social.js";
import { originalDownloadUrl } from "./media.js";
import { buildSearchGrams, isReservedUsername } from "./auth.js";
import { queueImportantEmail, sendPendingEmails, emailSenderConfigured } from "./email.js";

// Sirf important account events par professional YARI email.
// Routine actions (like/message/announcement/pin) email nahi bhejte.
async function emailUser(uid, type, detail = "", dedupeKey = "") {
  try {
    const p = state.users.get(uid) || {};
    let email = p.email || "";
    if (!email) {
      const snap = await getDoc(doc(db, "users", uid, "private", "state"));
      email = snap.exists() ? (snap.data().email || "") : "";
    }
    const r = await queueImportantEmail({ uid, email, name: p.name,
      username: p.username, type, detail, dedupeKey });
    if (r.status === "sent") toast(t("YARI ki taraf se email bhej diya gaya."));
    else if (r.status === "pending_setup" || r.status === "queued")
      toast(t("Email queue ho gaya hai. Sender setup complete hote hi bhej diya jayega."));
    else if (r.status === "failed")
      toast(t("Email abhi nahi gaya. Powers tab se dobara bhej sakte ho."), true);
    return r;
  } catch (_) {
    toast(t("Email queue nahi ho paya. Powers tab se dobara try karo."), true);
    return { status: "failed" };
  }
}

// Admin sab kuch download kar sakta hai — lekin SIRF is panel se.
// Normal UI (feed/story/chat) me admin ko koi khaas button nahi
// milta, taaki kisi ko pata na chale admin kaun hai. Panel me
// post/story/message media par original download link hamesha hai,
// user ki download permission kuch bhi ho.
const adminDownloadLink = (item) => item.mediaUrl
  ? `<div style="margin-top:6px"><a href="${esc(originalDownloadUrl(item.mediaUrl, item.fileName))}" target="_blank" rel="noopener" download class="btn btn-ghost btn-sm">${icon("download")} ${t("Original download karo")}</a></div>`
  : "";

// Purane announcements me createdBy (admin ka uid) save hota tha —
// announcement har user padhta hai, matlab admin ki pehchan leak
// hoti thi. Admin login par ek baar scrub karo: field hi delete.
// Naye announcements me createdBy likha hi nahi jata (rules bhi
// sirf text + createdAt allow karte hain).
// Admin audit log (v2.0.0): har bada action adminAudit me likha
// jata hai — sirf admin padh sakta hai (rules). Galti se kuch ho
// jaye to pata chale kab/kya hua.
export async function logAdmin(action, target = "") {
  try {
    await addDoc(collection(db, "adminAudit"), {
      action: String(action).slice(0, 80),
      target: String(target).slice(0, 120),
      at: serverTimestamp(),
    });
  } catch (_) { /* log fail ho to asal kaam na ruke */ }
}

// Admin Panel extra lock (v2.0.0, session wala v2.1.0): panel
// pehli baar khulne par dobara password/Google confirm — phone
// kisi aur ke haath lag jaye to bhi panel na khule. Ek baar
// confirm ho jaye to app khula rehte dobara kabhi nahi maangta;
// app band karke dobara kholo (ya logout/account badlo) to lock
// phir lag jata hai, kyunki ye nishan sirf memory me rehta hai,
// device par save nahi hota. Powers tab se haath se bhi lock
// kar sakte ho.
let adminUnlockedUid = null;
let adminUnlockedAt = 0;
let adminLastActivity = 0;
const ADMIN_IDLE_MS = 10 * 60 * 1000; // 10 minute chup = panel lock
let adminLockWatchOn = false;

export function lockAdminPanel() {
  adminUnlockedUid = null;
  adminUnlockedAt = 0;
  // Panel ka cache bhi saaf — dusra account login kare to
  // pehle admin ka data screen par na bache.
  cache = { reports: null, announcements: null, convs: null, posts: null,
    stories: null, stats: null, storage: null, verify: null };
  adminEmailsLoaded = false;
  userSearch = "";
  tab = "users";
}

function adminSessionFresh() {
  return !!auth.currentUser
    && adminUnlockedUid === auth.currentUser.uid
    && Date.now() - adminLastActivity < ADMIN_IDLE_MS;
}

// v3.0.7: phone par panel fail ho to sirf "Something went
// wrong" se asal wajah kabhi pata nahi chalti thi. Ab har
// admin error ke saath stage + code dikhta hai (import /
// reauth / render / data / listener), aur data fail hone par
// bhi panel ka shell khula rehta hai — poori screen generic
// error par nahi atkti.
export function adminErrorCode(err, stage) {
  return `${stage}: ${err?.code || err?.name || "unknown"}`;
}
function adminErrorHTML(err, stage) {
  return `<div class="form-error">${esc(friendlyError(err))}`
    + `<br><small>${esc(adminErrorCode(err, stage))}</small></div>`;
}
// Panel render hi fail ho jaye to fallback shell: heading,
// version, asal error code, retry + refresh. Retry par poora
// renderAdmin dobara chalta hai (unlock ho chuka ho to seedha
// panel, warna lock screen).
export function renderAdminFallback(el, err, stage = "render") {
  const target = el?.isConnected ? el
    : (document.getElementById("view") || el);
  if (!target) return;
  target.innerHTML = `
    <div class="greeting">${icon("shield")} ${t("Admin Panel")}</div>
    ${adminErrorHTML(err, stage)}
    <button type="button" class="btn btn-primary btn-block" data-admin-fallback-retry style="min-height:52px;margin-top:12px">${t("Dobara try karo")}</button>
    <button type="button" class="btn btn-ghost btn-block" data-admin-fallback-refresh style="min-height:52px;margin-top:10px">${t("Refresh karo")}</button>
    <p class="muted" style="text-align:center;font-size:12px;margin-top:14px">YARI v${esc(APP_VERSION)}</p>`;
  const retry = $("[data-admin-fallback-retry]", target);
  if (retry) retry.onclick = () => {
    try { renderAdmin(target); }
    catch (e) { renderAdminFallback(target, e, "render"); }
  };
  const refresh = $("[data-admin-fallback-refresh]", target);
  if (refresh) refresh.onclick = () => location.reload();
}

// Logout/account badalte hi lock; idle rehne par bhi lock aur
// panel khula ho to lock screen wapas.
function watchAdminLock() {
  if (adminLockWatchOn) return;
  adminLockWatchOn = true;
  onAuthStateChanged(auth, (user) => {
    if (!user || user.uid !== adminUnlockedUid) lockAdminPanel();
  });
  const bump = () => { adminLastActivity = Date.now(); };
  ["pointerdown", "keydown"].forEach((ev) =>
    document.addEventListener(ev, bump, { passive: true }));
  setInterval(() => {
    if (!adminUnlockedUid || adminSessionFresh()) return;
    lockAdminPanel();
    const view = document.getElementById("view");
    if (view && state.view === "admin" && state.isAdmin) renderAdmin(view);
  }, 30 * 1000);
}

async function ensureAdminUnlock(el) {
  watchAdminLock();
  if (adminSessionFresh()) return true;
  if (adminUnlockedUid) lockAdminPanel(); // idle timeout ho gaya
  const user = auth.currentUser;
  if (!user) return false;
  const providers = user.providerData || [];
  const providerIds = providers.map((x) => x.providerId);
  const hasPassword = providerIds.includes("password") || !providerIds.length;
  const hasGoogle = providerIds.includes("google.com");
  // Username account ka password credential synthetic
  // username@yari.local par hota hai, jabki user.email asli
  // linked email ho sakta hai. Sirf user.email se re-auth karne
  // par sahi password bhi fail ho jata tha aur panel khulta hi
  // nahi tha. Isliye providerData ke saare password email —
  // synthetic pehle, phir asli — ek-ek karke try hote hain.
  const passwordEmails = providers
    .filter((x) => x.providerId === "password" && x.email)
    .map((x) => x.email);
  const synthetic = passwordEmails
    .find((e) => e.toLowerCase().endsWith("@yari.local"));
  const real = passwordEmails
    .find((e) => !e.toLowerCase().endsWith("@yari.local"));
  // providerData me kabhi sirf asli email dikhta hai (link ke
  // baad synthetic gayab) — username se bana synthetic bhi try
  // karo, warna sahi password par bhi panel nahi khulta tha.
  const usernameSynthetic = state.profile?.username
    ? `${String(state.profile.username).trim().toLowerCase()}@yari.local`
    : null;
  const emailCandidates = () => {
    const fresh = (auth.currentUser?.providerData || [])
      .filter((x) => x.providerId === "password" && x.email)
      .map((x) => x.email);
    return [...new Set([...fresh, synthetic, usernameSynthetic,
      real, auth.currentUser?.email, user.email].filter(Boolean))];
  };
  // Mobile (v3.0.4): form rakha hai taaki phone keyboard ka
  // Go/Enter aur password-manager autofill dono kaam karein.
  // Error button se UPAR hai — pehle error button ke neeche tha
  // aur phone par keyboard/bottom-nav use dhak deta tha, isliye
  // user ko lagta tha "kuch hua hi nahi". Version bhi dikhta hai
  // taaki purana cached client turant pehchana jaye.
  el.innerHTML = `
    <div class="greeting">${icon("shield")} ${t("Admin Panel lock")}</div>
    <p class="muted" style="line-height:1.6">${t("Suraksha ke liye dobara confirm karo ki aap hi admin ho. Ek baar confirm karne par app band hone tak dobara nahi maangega.")}</p>
    <div data-admin-lock-error role="alert" aria-live="assertive"></div>
    ${hasPassword ? `<form data-admin-form autocomplete="on">
      <div class="field"><label for="admin-pass">${t("Password")}</label>
      <input class="input" id="admin-pass" name="password" type="password" data-admin-pass autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" /></div>
      <button type="submit" class="btn btn-primary btn-block" data-admin-unlock style="min-height:52px">${t("Panel kholo")}</button></form>` : ""}
    ${hasGoogle ? `<button type="button" class="btn ${hasPassword ? "btn-ghost" : "btn-primary"} btn-block" data-admin-google style="margin-top:10px;min-height:52px">${t("Google se confirm karo")}</button>` : ""}
    <p class="muted" style="text-align:center;font-size:12px;margin-top:14px">YARI v${esc(APP_VERSION)}</p>`;
  const liveEl = () => (el.isConnected ? el
    : (document.getElementById("view") || el));
  const err = (m, code) => {
    const box = $("[data-admin-lock-error]", liveEl());
    if (!box) return;
    box.innerHTML = `<div class="form-error" style="margin-bottom:12px">${esc(m)}${code ? `<br><small>${esc(code)}</small>` : ""}</div>`;
    box.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const done = () => {
    adminUnlockedUid = (auth.currentUser || user).uid;
    adminUnlockedAt = Date.now();
    adminLastActivity = Date.now();
    // v3.0.7: password sahi hone ke baad panel render fail ho
    // to pehle wo galti reauth wale catch me jaakar "password
    // galat / something went wrong" ban jati thi aur baaki
    // email candidates bhi try hote the. Ab unlock pakka,
    // render fail par fallback panel asal code ke saath.
    const target = el.isConnected ? el
      : (document.getElementById("view") || el);
    try { renderAdmin(target); }
    catch (e) { renderAdminFallback(target, e, "render"); }
  };
  let unlocking = false;
  const unlockWithPassword = async () => {
    if (unlocking) return;
    const input = $("[data-admin-pass]", liveEl());
    const password = input?.value || "";
    if (!password) { err(friendlyError({ code: "auth/missing-password" })); input?.focus(); return; }
    unlocking = true;
    const btn = $("[data-admin-unlock]", liveEl());
    if (btn) { btn.disabled = true; btn.textContent = t("Check ho raha hai…"); }
    let lastErr = null;
    try {
      try { await user.reload(); } catch (_) { /* providerData taaza */ }
      // reload ke baad auth.currentUser hi taaza object hai; purana
      // `user` reference stale hokar sahi password par bhi
      // user-mismatch deta tha — hamesha currentUser use karo.
      const freshUser = auth.currentUser || user;
      // Phone keyboard kabhi aakhir me space jod deta hai: pehle
      // jaisa likha waisa, fail ho to trim karke ek baar aur.
      const variants = [...new Set([password, password.trim()])].filter(Boolean);
      outer: for (const pw of variants) {
        for (const email of emailCandidates()) {
          try {
            await reauthenticateWithCredential(freshUser,
              EmailAuthProvider.credential(email, pw));
            done();
            return;
          } catch (e) {
            lastErr = e;
            if (!["auth/invalid-credential", "auth/wrong-password",
                  "auth/user-mismatch", "auth/invalid-login-credentials"]
                  .includes(e?.code)) break outer;
          }
        }
      }
      err(friendlyError(lastErr), adminErrorCode(lastErr, "reauth"));
    } finally {
      unlocking = false;
      const b2 = $("[data-admin-unlock]", liveEl());
      if (b2) { b2.disabled = false; b2.textContent = t("Panel kholo"); }
    }
  };
  const form = $("[data-admin-form]", el);
  if (form) form.addEventListener("submit", (e) => {
    e.preventDefault(); unlockWithPassword();
  });
  const passInput = $("[data-admin-pass]", el);
  // Phone par autofocus keyboard khol kar button/error dhak deta
  // tha — sirf mouse wale device par autofocus karo.
  if (passInput && window.matchMedia?.("(pointer:fine)").matches) {
    setTimeout(() => passInput.focus(), 60);
  }
  const gbtn = $("[data-admin-google]", el);
  if (gbtn) gbtn.onclick = async () => {
    gbtn.disabled = true;
    try {
      const provider = new GoogleAuthProvider();
      if (user.email) provider.setCustomParameters({ login_hint: user.email });
      await reauthenticateWithPopup(auth.currentUser || user, provider);
      done();
    } catch (e) { err(friendlyError(e), adminErrorCode(e, "reauth-google")); gbtn.disabled = false; }
  };
  return false;
}

let announcementsScrubbed = false;
export async function scrubAnnouncementAuthors() {
  if (announcementsScrubbed) return;
  announcementsScrubbed = true;
  try {
    const snap = await getDocs(query(collection(db, "announcements"), limit(500)));
    const dirty = snap.docs.filter((d) => d.data().createdBy !== undefined);
    if (!dirty.length) return;
    const batch = writeBatch(db);
    dirty.forEach((d) => batch.update(d.ref, { createdBy: deleteField() }));
    await batch.commit();
    cache.announcements = null;
  } catch (_) { /* agle login par phir koshish hogi */ }
}

let tab = "users";
// Tabs wali slide-strip ki scroll position yaad rakho: tab click
// par poora panel re-render hota hai, bina iske strip wapas shuru
// par aa jati thi aur selected tab (jaise Storage) dikhta hi nahi
// tha. Selected tab hamesha view me rahega.
let tabsScrollLeft = 0;
let userSearch = "";
let cache = { reports: null, announcements: null, convs: null, posts: null, stories: null, stats: null, storage: null, verify: null };
// Email ab public profile me nahi hai (v1.6.1) — admin private
// state se padhta hai. Ek baar load karke memory me merge kar do
// (search/list/delete wahi use karte hain). Sirf admin ke device par.
let adminEmailsLoaded = false;
let adminEmailsLoading = false;
async function loadAdminEmails(body) {
  if (adminEmailsLoaded || adminEmailsLoading) return;
  adminEmailsLoading = true;
  try {
    const users = [...state.users.values()].slice(0, 500);
    for (let i = 0; i < users.length; i += 20) {
      await Promise.all(users.slice(i, i + 20).map(async (p) => {
        if (p.email) return; // purana profile, migration baki hai
        try {
          const snap = await getDoc(doc(db, "users", p.uid, "private", "state"));
          const d = snap.exists() ? snap.data() : null;
          if (d?.email) { p.email = d.email; p.emailLower = d.emailLower || d.email.toLowerCase(); }
        } catch (_) { /* us user ka email nahi dikhega */ }
      }));
    }
    adminEmailsLoaded = true;
    if (body?.isConnected && tab === "users") renderUsers(body);
  } finally { adminEmailsLoading = false; }
}

export function renderAdmin(el) {
  if (!state.isAdmin) {
    el.innerHTML = `<div class="empty"><b>${t("Ye page sirf admin ke liye hai.")}</b></div>`;
    return;
  }
  watchAdminLock();
  if (!adminSessionFresh()) { ensureAdminUnlock(el); return; }
  adminLastActivity = Date.now();
  const tabs = [
    ["users", t("Users")], ["powers", t("Powers")], ["reports", t("Reports")], ["announce", t("Announcement")],
    ["chats", t("Saari chats")], ["posts", t("Posts")], ["stories", t("Stories")],
    ["verify", t("Blue tick")], ["storage", t("Storage")],
  ];
  el.innerHTML = `
    <div class="greeting">${icon("shield")} ${t("Admin Panel")}</div>
    <p class="muted" style="margin-bottom:14px">
      ${t("Poora control aapke paas hai — users ko restrict karo, galat content hatao, sabko announcement bhejo. Dhyaan se use karo, delete wapas nahi aata.")}
    </p>
    <div data-admin-stats><div class="card muted">${t("Ginti load ho rahi hai…")}</div></div>
    <div class="admin-tabs">
      ${tabs.map(([id, label]) =>
        `<button class="chip-btn ${tab === id ? "on" : ""}" data-admin-tab="${id}">${label}</button>`).join("")}
    </div>
    <div class="row" style="justify-content:flex-end;margin-bottom:10px">
      <button class="btn btn-ghost btn-sm" data-admin-refresh>${icon("refresh")} ${t("Taaza karo")}</button>
    </div>
    <div data-admin-body><div class="empty">${t("Load ho raha hai…")}</div></div>`;
  $("[data-admin-refresh]", el).onclick = () => {
    // Panel ka cache poora saaf — nayi report/post/user turant dikhe.
    cache = { reports: null, announcements: null, convs: null, posts: null,
      stories: null, stats: null, storage: null, verify: null };
    adminEmailsLoaded = false;
    renderAdmin(el);
    toast(t("Admin data taaza ho gaya."));
  };

  const tabsEl = $(".admin-tabs", el);
  if (tabsEl) {
    tabsEl.scrollLeft = tabsScrollLeft;
    // Selected tab strip ke bahar ho to use view me lao (page
    // scroll nahi hilega, sirf strip ghumegi).
    const onBtn = tabsEl.querySelector(".chip-btn.on");
    if (onBtn) {
      const left = onBtn.getBoundingClientRect().left
        - tabsEl.getBoundingClientRect().left + tabsEl.scrollLeft;
      if (left < tabsEl.scrollLeft
          || left + onBtn.offsetWidth > tabsEl.scrollLeft + tabsEl.clientWidth) {
        tabsEl.scrollLeft = Math.max(0, left - 12);
      }
      tabsScrollLeft = tabsEl.scrollLeft;
    }
    tabsEl.onscroll = () => { tabsScrollLeft = tabsEl.scrollLeft; };
  }
  const switchTab = (id) => {
    if (tabsEl) tabsScrollLeft = tabsEl.scrollLeft;
    tab = id;
    renderAdmin(el);
  };
  $$("[data-admin-tab]", el).forEach((b) => b.onclick = () =>
    switchTab(b.dataset.adminTab));
  el._adminSwitchTab = switchTab;
  loadStats(el);
  const body = $("[data-admin-body]", el);
  // v3.0.7: tab ka data/render fail ho (sync throw ya async
  // rejection) to pehle unhandled rejection se sirf generic
  // toast aata tha. Ab panel shell + tabs khule rehte hain,
  // body me asal stage/code + retry dikhta hai.
  const showTabError = (err) => {
    if (!body?.isConnected) return;
    body.innerHTML = `${adminErrorHTML(err, `data-${tab}`)}
      <button type="button" class="btn btn-ghost btn-block" data-admin-tab-retry style="margin-top:10px">${t("Dobara try karo")}</button>`;
    const r = $("[data-admin-tab-retry]", body);
    if (r) r.onclick = () => renderAdmin(el);
  };
  try {
    const p = ({ users: renderUsers, powers: renderPowers, reports: renderReports, announce: renderAnnounce,
       chats: renderAllChats, posts: renderAllPosts, stories: renderAllStories,
       verify: renderVerify, storage: renderStorage,
    }[tab] || renderUsers)(body);
    if (p?.catch) p.catch(showTabError);
  } catch (err) { showTabError(err); }
}

async function loadStats(el) {
  const holder = $("[data-admin-stats]", el);
  try {
    if (!cache.stats) {
      const count = async (name) =>
        (await getCountFromServer(collection(db, name))).data().count;
      const [users, posts, stories, convs, reports] = await Promise.all([
        count("users"), count("posts"), count("stories"),
        count("conversations"),
        getCountFromServer(query(collection(db, "reports"),
          where("status", "==", "open"))).then((s) => s.data().count),
      ]);
      cache.stats = { users, posts, stories, convs, reports };
    }
    const st = cache.stats;
    if (!holder?.isConnected) return;
    const statBtn = (id, count, label, extra = "") => `
      <button type="button" class="stat-card ${extra} ${tab === id ? "on" : ""}"
        data-admin-stat="${id}" aria-label="${esc(label)}">
        <b>${count}</b><span>${label}</span></button>`;
    holder.innerHTML = `<div class="stat-grid">
      ${statBtn("users", st.users, t("Users"))}
      ${statBtn("chats", st.convs, t("Chats/Groups"))}
      ${statBtn("posts", st.posts, t("Posts"))}
      ${statBtn("stories", st.stories, t("Stories"))}
      ${statBtn("reports", st.reports, t("Khuli reports"), st.reports ? "alert" : "")}
    </div>`;
    $$("[data-admin-stat]", holder).forEach((b) => b.onclick = () =>
      (el._adminSwitchTab || ((id) => { tab = id; renderAdmin(el); }))(b.dataset.adminStat));
  } catch (err) {
    if (holder?.isConnected) {
      holder.innerHTML = `<div class="card muted">${esc(t("Ginti load nahi hui: {error}", { error: friendlyError(err) }))}<br><small>${esc(adminErrorCode(err, "data-stats"))}</small></div>`;
    }
  }
}

const bust = (...keys) => { keys.forEach((k) => { cache[k] = null; }); cache.stats = null; };

// ---------- Users ----------

function renderUsers(body) {
  loadAdminEmails(body);
  const q = userSearch.trim().toLowerCase();
  const users = [...state.users.values()]
    .filter((p) => !q || (p.name || "").toLowerCase().includes(q)
      || (p.usernameLower || (p.username || "").toLowerCase()).includes(q)
      || (p.emailLower || (p.email || "").toLowerCase()).includes(q))
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  body.innerHTML = `
    <div class="search-box">${icon("search")}
      <input class="input" data-admin-user-search type="search" inputmode="search" autocomplete="off"
        aria-label="${esc(t("User search karo"))}"
        placeholder="${esc(t("Naam, username ya email search karo…"))}" value="${esc(userSearch)}" /></div>
    <div class="muted small" style="margin-bottom:10px">${t("Kul {count} users (500 tak dikhte hain)", { count: state.users.size })}</div>
    <div class="list">
      ${users.slice(0, 500).map((p) => `
      <div class="list-row-wrap">
        <button class="list-row grow" data-admin-user="${esc(p.uid)}">
          ${avatarHTML(p)}
          <span class="grow">
            <span class="list-name ellipsis" style="display:block">${nameHTML(p)}
              ${p.uid === state.user.uid ? `<span class="admin-tag">${t("Aap (admin)")}</span>` : ""}
              ${p.banned ? `<span class="banned-tag">${t("Restricted")}</span>` : ""}</span>
            <span class="list-sub ellipsis" style="display:block">@${esc(p.username)}${p.createdAt ? ` · ${esc(t("{time} se hai", { time: fmtAgo(p.createdAt) }))}` : ""}${p.about ? ` · ${esc(p.about)}` : ""}</span>
            <span class="list-sub ellipsis" style="display:block">${p.email ? esc(p.email) : t("Email nahi joda")}</span>
          </span>
        </button>
      </div>`).join("") || `<div class="empty">${t("Koi user nahi mila.")}</div>`}
    </div>`;
  const search = $("[data-admin-user-search]", body);
  search.oninput = () => {
    userSearch = search.value;
    const pos = search.selectionStart;
    renderUsers(body);
    const again = $("[data-admin-user-search]", body);
    again.focus();
    try { again.setSelectionRange(pos, pos); } catch (_) {}
  };
  $$("[data-admin-user]", body).forEach((b) =>
    b.onclick = () => openAdminUser(b.dataset.adminUser));
}

function openAdminUser(uid) {
  const p = state.users.get(uid);
  if (!p) { toast(t("User nahi mila."), true); return; }
  const isMe = uid === state.user.uid;
  const { root, close } = openModal(`
    <div style="text-align:center">
      <div style="display:flex;justify-content:center">${avatarHTML(p, "lg")}</div>
      <div class="profile-name">${nameHTML(p)}</div>
      <div class="muted">@${esc(p.username)}${p.banned ? ` · <span class="banned-tag">${t("Restricted")}</span>` : ""}</div>
      ${p.about ? `<p style="margin-top:8px"><b>${t("About:")}</b> ${esc(p.about)}</p>` : ""}
      ${p.bio ? `<p style="margin-top:4px">${esc(p.bio)}</p>` : ""}
      <div data-admin-user-details></div>
      <div class="muted small" style="margin:10px 0">${t("Email:")} ${p.email ? esc(p.email) : t("Email nahi joda")}<br>${t("UID:")} <span class="mono">${esc(uid)}</span></div>
    </div>
    ${isMe ? `<div class="form-ok">${t("Ye aap khud ho (admin). Khud ko restrict/delete nahi kar sakte.")}</div>` : `
    <button class="setting-row" data-a="ban">${icon("block")}
      <span class="grow"><b>${p.banned ? t("Restriction hatao (unban)") : t("User ko restrict karo (ban)")}</b><br>
      <span class="muted small">${p.banned
        ? t("User phir se message/post kar payega.")
        : t("User login to kar payega lekin message, post, story kuch nahi bhej payega. Use 'account restricted' screen dikhegi.")}</span></span></button>
    <button class="setting-row" data-a="posts">${icon("image")}
      <span class="grow"><b>${t("Is user ki posts dekho / hatao")}</b></span></button>
    <button class="setting-row" data-a="message">${icon("chat")}
      <span class="grow"><b>${t("Admin ki taraf se message bhejo")}</b><br>
      <span class="muted small">${t("User ko notification me jayega, aapka naam nahi dikhega.")}</span></span></button>
    <button class="setting-row" data-a="freeze">${icon("lock")}
      <span class="grow"><b>${p.frozen ? t("Freeze hatao") : t("Account freeze karo (read-only)")}</b><br>
      <span class="muted small">${t("User dekh payega lekin kuch bhej/post nahi payega.")}</span></span></button>
    <button class="setting-row" data-a="reset-pass">${icon("mail")}
      <span class="grow"><b>${t("Password reset email bhejo")}</b></span></button>
    <button class="setting-row" data-a="custom-email">${icon("mail")}
      <span class="grow"><b>${t("YARI ki taraf se email likho")}</b><br>
      <span class="muted small">${t("Professional email jayega; bhejnewale ka naam sirf YARI dikhega.")}</span></span></button>
    <button class="setting-row" data-a="username">${icon("edit")}
      <span class="grow"><b>${t("Username badlo")}</b></span></button>
    <button class="setting-row" data-a="export">${icon("download")}
      <span class="grow"><b>${t("Is user ka data export karo")}</b></span></button>
    <button class="setting-row" data-a="delete" style="color:var(--danger)">${icon("trash")}
      <span class="grow"><b>${t("User profile delete karo")}</b><br>
      <span class="muted small">${t("Profile aur username hat jayega. Login account Firebase Console se alag se delete karna hoga.")}</span></span></button>`}
    <div class="setting-row">${icon("phone")}
      <span class="grow"><b>${t("Devices")}</b><br>
      <span class="muted small" data-admin-device-count>${t("Load ho rahi hain…")}</span></span>
      <button class="btn btn-ghost btn-sm" data-a="clear-devices">${t("Devices reset karo")}</button></div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${t("Band karo")}</button>`);

  // Details doc (Private profile par public doc me about/bio/
  // cover/social links nahi hote — asal copy yahi hai). Load
  // karke upar wale khaali hisse me bhar do; public doc se jo
  // pehle se dikh raha hai wo dobara mat dikhao.
  getDoc(doc(db, "users", uid, "details", "profile")).then((snap) => {
    const holder = root.querySelector("[data-admin-user-details]");
    if (!holder?.isConnected || !snap.exists()) return;
    const d = snap.data();
    const links = Array.isArray(d.socialLinks) ? d.socialLinks : [];
    holder.innerHTML = `
      ${d.about && d.about !== p.about ? `<p style="margin-top:8px"><b>${t("About:")}</b> ${esc(d.about)}</p>` : ""}
      ${d.bio && d.bio !== p.bio ? `<p style="margin-top:4px"><b>${t("Bio")}:</b> ${esc(d.bio)}</p>` : ""}
      ${d.pronouns ? `<p style="margin-top:4px"><b>${t("Pronouns")}:</b> ${esc(d.pronouns)}</p>` : ""}
      ${d.coverURL ? `<p style="margin-top:4px"><a href="${esc(originalDownloadUrl(d.coverURL))}" target="_blank" rel="noopener" download>${t("Cover photo (profile ke peeche)")}</a></p>` : ""}
      ${links.length ? `<p style="margin-top:4px"><b>${t("Dusre social media links")}:</b><br>${links.map((l) =>
        `<a href="${esc(l.url || "")}" target="_blank" rel="noopener">${esc(l.platform || "")}: ${esc(l.url || "")}</a>`).join("<br>")}</p>` : ""}`;
  }).catch(() => { /* details na mile to baaki panel chalega */ });

  const deviceCountEl = root.querySelector("[data-admin-device-count]");
  const refreshDeviceCount = async () => {
    try {
      const devices = activeDevices(await listDevices(uid));
      deviceCountEl.textContent = t("{count} device(s) active hain", { count: devices.length });
    } catch (err) {
      deviceCountEl.textContent = friendlyError(err);
    }
  };
  refreshDeviceCount();
  root.querySelector('[data-a="clear-devices"]').onclick = async () => {
    if (!(await confirmModal(t("Devices reset karo?"),
      t("{name} (@{username}) ki saari devices logout ho jayengi. Wo dobara login kar sakega.", { name: p.name, username: p.username }),
      t("Reset karo")))) return;
    try {
      await clearAllDevices(uid);
      toast(t("Devices reset ho gayi."));
      refreshDeviceCount();
    } catch (err) { toast(friendlyError(err), true); }
  };
  const banBtn = root.querySelector('[data-a="ban"]');
  if (banBtn) banBtn.onclick = async () => {
    const banning = !p.banned;
    if (banning && !(await confirmModal(t("User ko restrict karo?"),
      t("{name} (@{username}) ab message, post ya story nahi bhej payega.", { name: p.name, username: p.username }), t("Restrict karo")))) return;
    try {
      await updateDoc(doc(db, "users", uid), { banned: banning });
      await logAdmin(banning ? "ban" : "unban", p.username || uid);
      toast(banning ? t("User restrict ho gaya.") : t("Restriction hat gayi."));
      await emailUser(uid, banning ? "account_restricted" : "restriction_removed",
        "", `${banning ? "restricted" : "unrestricted"}:${uid}:${Date.now()}`);
      close();
    } catch (err) { toast(friendlyError(err), true); }
  };
  const act = (id, fn) => { const b = root.querySelector(`[data-a="${id}"]`); if (b) b.onclick = fn; };
  act("message", async () => {
    const { root: r2, close: c2 } = openModal(`
      <div class="modal-title">${icon("chat")} ${t("Admin ki taraf se message bhejo")}</div>
      <div class="field"><textarea class="input" data-admin-msg maxlength="300" rows="3"></textarea></div>
      <button class="btn btn-primary btn-block" data-admin-msg-send>${t("Bhejo")}</button>
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
    $("[data-admin-msg-send]", r2).onclick = async (e) => {
      const text = $("[data-admin-msg]", r2).value.trim();
      if (!text) return;
      e.target.disabled = true;
      try {
        // actorId me admin ka asal uid NAHI — notification
        // paane wala use padh sakta hai, pehchan leak hoti thi.
        // "yari-admin" nishan hai; rules ko type=admin par yahi
        // allow karna hoga (actorId == auth.uid wali shart is
        // type par nahi lagni chahiye).
        await addDoc(collection(db, "notifications"), {
          to: uid, actorId: "admin", type: "admin",
          title: "YARI", body: text, refId: "", read: false, createdAt: serverTimestamp(),
        });
        await logAdmin("message-user", p.username || uid);
        toast(t("Message bhej diya."));
        c2();
      } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
    };
  });
  act("freeze", async () => {
    try {
      await updateDoc(doc(db, "users", uid), { frozen: !p.frozen });
      await logAdmin(p.frozen ? "unfreeze" : "freeze", p.username || uid);
      toast(t("Setting save ho gayi."));
      await emailUser(uid, p.frozen ? "restriction_removed" : "account_frozen",
        "", `${p.frozen ? "unfrozen" : "frozen"}:${uid}:${Date.now()}`);
      close();
    } catch (err) { toast(friendlyError(err), true); }
  });
  act("custom-email", async () => {
    if (!p.email) { toast(t("Is user ka email nahi hai."), true); return; }
    const { root: r2, close: c2 } = openModal(`
      <div class="modal-title">${icon("mail")} ${t("YARI ki taraf se email likho")}</div>
      <p class="muted small" style="line-height:1.55">${t("Sirf zaroori baat par email bhejo. Bhejnewale ka naam sirf YARI dikhega.")}</p>
      <div class="field"><label>${t("Subject")}</label>
        <input class="input" data-email-subject maxlength="140" placeholder="${esc(t("Email ka subject"))}" /></div>
      <div class="field"><label>${t("Message")}</label>
        <textarea class="input" data-email-body maxlength="3000" rows="7" placeholder="${esc(t("Apna message yahan likho…"))}"></textarea></div>
      <button class="btn btn-primary btn-block" data-email-send>${t("Email bhejo")}</button>
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
    $("[data-email-send]", r2).onclick = async (e) => {
      const subject = $("[data-email-subject]", r2).value.trim();
      const body = $("[data-email-body]", r2).value.trim();
      if (!subject || !body) { toast(t("Subject aur message dono likho."), true); return; }
      e.target.disabled = true;
      try {
        const r = await queueImportantEmail({ uid, email: p.email, name: p.name,
          username: p.username, type: "custom", subject, body,
          dedupeKey: `custom:${uid}:${Date.now()}` });
        await logAdmin("custom-email", p.username || uid);
        toast(r.status === "sent" ? t("YARI ki taraf se email bhej diya gaya.")
          : t("Email queue ho gaya hai. Sender setup complete hote hi bhej diya jayega."));
        c2();
      } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
    };
  });
  act("reset-pass", async () => {
    if (!p.email) { toast(t("Is user ka email nahi hai."), true); return; }
    try {
      await sendPasswordResetEmail(auth, p.email, {
        url: `${location.origin}${location.pathname}`, handleCodeInApp: false,
      });
      await logAdmin("password-reset", p.username || uid);
      toast(t("Password reset email bhej diya."));
    } catch (err) { toast(friendlyError(err), true); }
  });
  act("username", async () => {
    const { root: r2, close: c2 } = openModal(`
      <div class="modal-title">${icon("edit")} ${t("Username badlo")}</div>
      <p class="muted" style="line-height:1.55;margin-bottom:12px">${esc(t("Dhyaan do: username wala login purane username se hi chalega, kyunki login ka internal email purane username se bana hai — naya username sirf profile aur search me dikhega, usse login nahi hoga. Email/Google login par koi asar nahi. Purana username band (reserve) hi rahega, koi aur use nahi le payega."))}</p>
      <div class="field"><label>${t("Naya username")}</label>
        <input class="input" data-new-username maxlength="20" value="${esc(p.username || "")}" /></div>
      <button class="btn btn-primary btn-block" data-username-save>${t("Save karo")}</button>
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
    $("[data-username-save]", r2).onclick = async (e) => {
      const next = $("[data-new-username]", r2).value.trim();
      const lower = next.toLowerCase();
      if (!/^[a-z0-9_.]{3,20}$/i.test(next)) {
        toast(t("Username 3-20 characters ka ho, sirf letters, numbers, dot (.) ya underscore (_) chalega. Space nahi."), true); return;
      }
      if (isReservedUsername(next)) {
        toast(t("Ye username reserved hai, koi aur username choose karo."), true); return;
      }
      e.target.disabled = true;
      try {
        // Ek transaction: naya reservation + profile ek saath.
        // Purana reservation DELETE NAHI hota (tombstone) —
        // username login synthetic email (purana@yari.local) se
        // hai, isliye purana username free kar diya to koi aur
        // usi naam ka account bana kar is user jaisa dikh sakta
        // hai, aur user ka apna login bhi usi purane naam se hai.
        await runTransaction(db, async (tx) => {
          const usernameRef = doc(db, "usernames", lower);
          const userRef = doc(db, "users", uid);
          const existing = await tx.get(usernameRef);
          const userSnap = await tx.get(userRef);
          if (existing.exists() && existing.data().uid !== uid) {
            throw new Error("USERNAME_TAKEN");
          }
          if (!userSnap.exists()) throw new Error(t("User nahi mila."));
          const cur = userSnap.data();
          if (!existing.exists()) {
            tx.set(usernameRef, {
              uid, username: next, createdAt: serverTimestamp(),
            });
          }
          tx.update(userRef, {
            username: next, usernameLower: lower,
            searchGrams: buildSearchGrams(cur.name || p.name || "", lower),
          });
        });
        await logAdmin("username-change", `${p.username} -> ${next}`);
        toast(t("Username badal gaya."));
        c2(); close();
      } catch (err) {
        toast(err.message === "USERNAME_TAKEN"
          ? t("Ye username pehle se liya hua hai.") : friendlyError(err), true);
        e.target.disabled = false;
      }
    };
  });
  act("export", async () => {
    try {
      const [profile, priv, details, posts] = await Promise.all([
        getDoc(doc(db, "users", uid)),
        getDoc(doc(db, "users", uid, "private", "state")).catch(() => null),
        getDoc(doc(db, "users", uid, "details", "profile")).catch(() => null),
        getDocs(query(collection(db, "posts"), where("authorId", "==", uid), limit(500))),
      ]);
      downloadJSON(`yari-user-${p.username || uid}.json`, {
        profile: profile.exists() ? profile.data() : null,
        privateState: priv?.exists() ? priv.data() : null,
        details: details?.exists() ? details.data() : null,
        posts: posts.docs.map((d) => ({ id: d.id, ...d.data() })),
      });
      await logAdmin("export-user", p.username || uid);
      toast(t("Data export ho gaya."));
    } catch (err) { toast(friendlyError(err), true); }
  });
  const postsBtn = root.querySelector('[data-a="posts"]');
  if (postsBtn) postsBtn.onclick = () => { close(); openUserPosts(uid); };
  const delBtn = root.querySelector('[data-a="delete"]');
  if (delBtn) delBtn.onclick = async () => {
    if (!(await confirmModal(t("User profile delete karo?"),
      t("{name} (@{username}) ki profile hat jayegi aur username free ho jayega. Uske purane messages/posts waise hi rahenge jab tak aap unhe alag se na hatao. Ye wapas nahi aayega.", { name: p.name, username: p.username }),
      t("Delete karo")))) return;
    const failed = [];
    const tryDelete = async (ref, label) => {
      try { await deleteDoc(ref); } catch (_) { failed.push(label); }
    };
    // Notifications (use mili hui) batch me saaf — 500-500 ke
    // batch, zyada se zyada 10 batch (5000) ek baar me.
    try {
      for (let round = 0; round < 10; round++) {
        const snap = await getDocs(query(collection(db, "notifications"),
          where("to", "==", uid), limit(400)));
        if (!snap.size) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (snap.size < 400) break;
      }
    } catch (_) { failed.push("notifications"); }
    // Devices subcollection
    try {
      const devices = await getDocs(collection(db, "users", uid, "devices"));
      if (devices.size) {
        const batch = writeBatch(db);
        devices.docs.slice(0, 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (_) { failed.push("devices"); }
    await tryDelete(doc(db, "verificationRequests", uid), "verification");
    await tryDelete(doc(db, "users", uid, "private", "state"), "private");
    await tryDelete(doc(db, "users", uid, "details", "profile"), "details");
    if (p.usernameLower) {
      await tryDelete(doc(db, "usernames", p.usernameLower), "username");
    }
    const emailLower = p.emailLower || (p.email || "").toLowerCase();
    if (emailLower) {
      await tryDelete(doc(db, "emails", emailLower), "email");
    }
    await tryDelete(doc(db, "users", uid), "profile");
    await logAdmin("delete-user", p.username || uid);
    bust("posts", "convs");
    if (failed.length) {
      toast(t("Profile delete ho gayi, lekin kuch hisse nahi hate: {parts}. Dobara try karo ya Firebase Console se saaf karo.",
        { parts: failed.join(", ") }), true);
    } else {
      toast(t("User profile delete ho gayi."));
    }
    close();
  };
}

async function openUserPosts(uid) {
  const { root, close } = openModal(`
    <div class="modal-title">${esc(t("{name} ki posts", { name: userName(uid) }))}</div>
    <div data-up-list><div class="muted">${t("Load ho rahi hain…")}</div></div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${t("Band karo")}</button>`);
  try {
    const snap = await getDocs(query(collection(db, "posts"),
      where("authorId", "==", uid), limit(200)));
    const posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    const holder = $("[data-up-list]", root);
    holder.innerHTML = posts.length ? posts.map((post) => `
      <div class="admin-item">
        <div class="grow">
          <div>${esc(post.text || t("{type} post", { type: post.mediaType }))}</div>
          <div class="muted small">${esc(fmtTime(post.createdAt))} · ${icon("heart")} ${(post.likes || []).length} · ${icon("comment")} ${post.commentCount || 0}${post.hideCounts ? ` · ${t("count chhupa hai")}` : ""}</div>
          ${adminDownloadLink(post)}
        </div>
        <button class="btn btn-danger btn-sm" data-del-post="${esc(post.id)}">${t("Delete")}</button>
      </div>`).join("") : `<div class="empty">${t("Is user ki koi post nahi hai.")}</div>`;
    $$("[data-del-post]", holder).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Post delete karo?"), t("Ye post sabke liye hat jayegi."), t("Delete karo")))) return;
      try {
        const removedPost = posts.find((x) => x.id === b.dataset.delPost);
        await deleteDoc(doc(db, "posts", b.dataset.delPost));
        bust("posts");
        toast(t("Post delete ho gayi."));
        await emailUser(uid, "post_removed", removedPost?.text || "",
          `post-removed:${b.dataset.delPost}`);
        close(); openUserPosts(uid);
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    const holder = $("[data-up-list]", root);
    if (holder) {
      holder.innerHTML = `${adminErrorHTML(err, "data")}
        <button class="btn btn-ghost btn-block" data-up-retry style="margin-top:10px">${t("Dobara try karo")}</button>`;
      $("[data-up-retry]", holder).onclick = () => { close(); openUserPosts(uid); };
    }
  }
}

// ---------- Reports ----------

async function renderReports(body) {
  try {
    if (!cache.reports) {
      const snap = await getDocs(query(collection(db, "reports"), limit(500)));
      cache.reports = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    }
    const list = cache.reports;
    body.innerHTML = list.length ? list.map((r) => `
      <div class="admin-report">
        <div class="row">
          <b>${esc(t(r.reason || "Report"))}</b>
          <span class="grow"></span>
          <span class="${r.status === "open" ? "banned-tag" : "admin-tag"}">
            ${r.status === "open" ? t("Khuli hai") : t("Solve ho gayi")}</span>
        </div>
        <div class="muted small" style="margin:6px 0">
          ${esc(t("{type} · {author} ke khilaf · {reporter} ne report ki · {time}", {
            type: r.targetType === "post" ? t("Post") : r.targetType === "story" ? t("Story")
              : r.targetType === "user" ? t("User profile") : t("Message"),
            author: userName(r.targetAuthorId),
            reporter: userName(r.reporterId),
            time: fmtAgo(r.createdAt),
          }))}
        </div>
        ${r.preview ? `<div class="reply-quote">${esc(r.preview)}</div>` : ""}
        ${r.note ? `<div style="margin-top:6px">${t("Note:")} ${esc(r.note)}</div>` : ""}
        <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
          ${r.status === "open" ? `<button class="btn btn-primary btn-sm" data-resolve="${esc(r.id)}">${t("Solve mark karo")}</button>` : ""}
          ${r.targetType === "user" ? "" : `<button class="btn btn-danger btn-sm" data-del-target="${esc(r.id)}">${t("Content delete karo")}</button>`}
          ${r.targetAuthorId
            ? `<button class="btn btn-ghost btn-sm" data-report-author="${esc(r.targetAuthorId)}">${t("User dekho")}</button>` : ""}
          ${r.targetAuthorId && r.targetAuthorId !== state.user.uid
            ? (state.users.get(r.targetAuthorId)?.banned
              ? `<span class="banned-tag">${t("Pehle se restricted hai")}</span>`
              : `<button class="btn btn-ghost btn-sm" data-ban-author="${esc(r.targetAuthorId)}">${t("User restrict karo")}</button>`) : ""}
          <button class="btn btn-ghost btn-sm" data-del-report="${esc(r.id)}">${t("Report hatao")}</button>
        </div>
      </div>`).join("")
      : `<div class="empty"><b>${t("Koi report nahi hai.")}</b><br>${t("Users jab kisi post/message ko report karenge, wo yahan dikhega.")}</div>`;

    const refresh = () => { bust("reports"); renderAdmin(body.closest("#view") || body.parentElement); };
    $$("[data-resolve]", body).forEach((b) => b.onclick = async () => {
      try {
        await updateDoc(doc(db, "reports", b.dataset.resolve),
          { status: "resolved", resolvedAt: serverTimestamp() });
        toast(t("Report solve mark ho gayi."));
        refresh();
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-del-report]", body).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Report hatao?"), t("Report hat jayegi, content waise hi rahega."), t("Hatao")))) return;
      try {
        await deleteDoc(doc(db, "reports", b.dataset.delReport));
        toast(t("Report hat gayi."));
        refresh();
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-del-target]", body).forEach((b) => b.onclick = async () => {
      const r = list.find((x) => x.id === b.dataset.delTarget);
      if (!r) return;
      if (!(await confirmModal(t("Content delete karo?"),
        t("Report kiya gaya content sabke liye delete ho jayega."), t("Delete karo")))) return;
      try {
        if (r.targetType === "post") {
          await deleteDoc(doc(db, "posts", r.targetId));
          bust("posts");
          if (r.targetAuthorId) await emailUser(r.targetAuthorId,
            "post_removed", r.preview || "", `post-removed:${r.targetId}`);
        } else if (r.targetType === "story") {
          await deleteDoc(doc(db, "stories", r.targetId));
          bust("stories");
        } else if (r.convId) {
          await updateDoc(doc(db, "conversations", r.convId, "messages", r.targetId),
            { deletedEveryone: true, text: "", mediaUrl: "", mediaPublicId: "", poll: null });
        }
        await updateDoc(doc(db, "reports", r.id),
          { status: "resolved", resolvedAt: serverTimestamp() });
        toast(t("Content delete ho gaya, report solve ho gayi."));
        refresh();
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-report-author]", body).forEach((b) => b.onclick = () =>
      openAdminUser(b.dataset.reportAuthor));
    $$("[data-ban-author]", body).forEach((b) => b.onclick = async () => {
      const uid = b.dataset.banAuthor;
      if (!(await confirmModal(t("User ko restrict karo?"),
        t("{name} ab kuch bhej nahi payega.", { name: userName(uid) }), t("Restrict karo")))) return;
      try {
        await updateDoc(doc(db, "users", uid), { banned: true });
        toast(t("User restrict ho gaya."));
        await emailUser(uid, "account_restricted", "",
          `restricted:${uid}:${Date.now()}`);
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    body.innerHTML = adminErrorHTML(err, "data");
  }
}

// ---------- Announcement ----------

async function renderAnnounce(body) {
  try {
    if (!cache.announcements) {
      const snap = await getDocs(query(collection(db, "announcements"), limit(500)));
      cache.announcements = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    }
    body.innerHTML = `
      <div class="card">
        <div class="modal-title" style="margin-bottom:8px">${icon("megaphone")} ${t("Sabko announcement bhejo")}</div>
        <p class="muted small" style="line-height:1.55;margin-bottom:12px">
          ${t("Ye saare users ko app ke upar banner me dikhega. User use band kar sakta hai, lekin announcement yahan se delete karne par sabke liye hat jayega.")}
        </p>
        <div class="field"><label>${t("Announcement")}</label>
          <textarea class="input" data-ann-text maxlength="500"
            placeholder="${esc(t("Jaise: Kal raat 10 baje app update hoga…"))}"></textarea></div>
        <button class="btn btn-primary btn-block" data-ann-send>${t("Announcement bhejo")}</button>
      </div>
      <div class="section-title">${t("Purane announcements")}</div>
      ${cache.announcements.length ? cache.announcements.map((a) => `
        <div class="admin-item">
          <div class="grow"><div>${esc(a.text)}</div>
            <div class="muted small">${esc(fmtTime(a.createdAt))}</div></div>
          <button class="btn btn-danger btn-sm" data-ann-del="${esc(a.id)}">${t("Delete")}</button>
        </div>`).join("") : `<div class="empty">${t("Abhi koi announcement nahi bheja.")}</div>`}`;
    $("[data-ann-send]", body).onclick = async (e) => {
      const text = $("[data-ann-text]", body).value.trim();
      if (!text) { toast(t("Announcement likho pehle."), true); return; }
      e.target.disabled = true;
      try {
        // createdBy NAHI likhte — announcement sab padhte hain,
        // admin ka uid usme hoga to pehchan leak ho jayegi.
        await addDoc(collection(db, "announcements"), {
          text, createdAt: serverTimestamp(),
        });
        bust("announcements");
        toast(t("Announcement sabko bhej diya!"));
        renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
    };
    $$("[data-ann-del]", body).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Announcement delete karo?"), t("Announcement sabke liye hat jayega."), t("Delete karo")))) return;
      try {
        await deleteDoc(doc(db, "announcements", b.dataset.annDel));
        bust("announcements");
        toast(t("Announcement delete ho gaya."));
        renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    body.innerHTML = adminErrorHTML(err, "data");
  }
}

// ---------- Saari chats / posts / stories ----------

function bindAdminSearch(body, inputSel, itemSel) {
  const input = $(inputSel, body);
  if (!input) return;
  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    $$(itemSel, body).forEach((item) => {
      item.classList.toggle("hidden",
        !!q && !item.textContent.toLowerCase().includes(q));
    });
  };
}
const adminSearchHTML = (attr, label) => `
  <div class="search-box">${icon("search")}
    <input class="input" ${attr} type="search" inputmode="search"
      placeholder="${esc(label)}" aria-label="${esc(label)}" /></div>`;

async function renderAllChats(body) {
  try {
    if (!cache.convs) {
      const snap = await getDocs(query(collection(db, "conversations"), limit(500)));
      cache.convs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMillis(b.lastMessageAt) - toMillis(a.lastMessageAt));
    }
    body.innerHTML = `
      <p class="muted small" style="margin-bottom:10px">
        ${t("App ki saari chats aur groups (500 tak). Kisi par tap karke messages dekho, galat message ya poori chat delete karo.")}</p>
      ${adminSearchHTML("data-admin-chat-search", t("Chat ya group search karo…"))}
      <div class="list">
      ${cache.convs.map((c) => {
        const title = c.type === "group" ? (c.name || t("Group"))
          : c.members.map((m) => userName(m)).join(" ↔ ");
        return `<div class="list-row-wrap">
          <button class="list-row grow" data-admin-conv="${esc(c.id)}">
            <span class="grow">
              <span class="list-name ellipsis" style="display:block">${esc(title)}
                <span class="muted small">(${c.type === "group" ? t("Group") : t("Private")} · ${t("{count} log", { count: c.members.length })})</span></span>
              <span class="list-sub ellipsis" style="display:block">${esc(c.lastMessage || "")}</span>
            </span>
            <span class="time-label">${esc(fmtTime(c.lastMessageAt))}</span>
          </button>
        </div>`;
      }).join("") || `<div class="empty">${t("Koi chat nahi hai.")}</div>`}
      </div>`;
    bindAdminSearch(body, "[data-admin-chat-search]", ".list-row-wrap");
    $$("[data-admin-conv]", body).forEach((b) =>
      b.onclick = () => openAdminConv(b.dataset.adminConv));
  } catch (err) {
    body.innerHTML = adminErrorHTML(err, "data");
  }
}

// Chat delete = pehle messages subcollection saaf, phir chat doc.
// Firestore parent delete karne par subcollection khud nahi hat ti
// — pehle sirf parent delete hota tha aur saare messages orphan
// reh jate the (storage + private data dono). Batch limit 400
// (Firestore batch seema 500), zyada se zyada 50 batch ek baar me
// (20,000 messages); usse badi chat ho to parent delete nahi hoga
// aur admin dobara dabakar baaki saaf kar sakta hai — aadha kaam
// chup-chaap "ho gaya" nahi kahlayega.
async function deleteConversationDeep(convId) {
  const BATCH_SIZE = 400;
  const MAX_BATCHES = 50;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const snap = await getDocs(query(
      collection(db, "conversations", convId, "messages"),
      limit(BATCH_SIZE)));
    if (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    if (snap.size < BATCH_SIZE) {
      await deleteDoc(doc(db, "conversations", convId));
      return;
    }
  }
  throw new Error(t("Chat bahut badi hai — messages batch me delete ho rahe hain, kuch bache hain. Dobara delete dabao, baaki bhi hat jayenge."));
}

async function openAdminConv(convId) {
  const conv = cache.convs?.find((c) => c.id === convId)
    || state.conversations.find((c) => c.id === convId);
  const title = conv?.type === "group" ? (conv.name || t("Group"))
    : (conv?.members || []).map((m) => userName(m)).join(" ↔ ") || t("Chat");
  const { root, close } = openModal(`
    <div class="modal-title">${esc(title)}</div>
    <div class="muted small" style="margin-bottom:10px">
      ${t("Members:")} ${esc((conv?.members || []).map((m) => userName(m)).join(", "))}</div>
    <div data-ac-msgs><div class="muted">${t("Messages load ho rahe hain…")}</div></div>
    ${conv?.type === "group" ? `
    <button class="btn btn-ghost btn-block" data-ac-lock style="margin-top:14px">
      ${conv.locked ? t("Group lock kholo") : t("Group band karo (koi message nahi bhej payega)")}</button>
    <button class="btn btn-ghost btn-block" data-ac-invites style="margin-top:10px">
      ${t("Saare invite link band karo")}</button>` : ""}
    <button class="btn btn-danger btn-block" data-ac-delete style="margin-top:14px">
      ${t("Poori chat/group delete karo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Band karo")}</button>`);
  try {
    const snap = await getDocs(query(
      collection(db, "conversations", convId, "messages"),
      orderBy("createdAt", "asc"), limitToLast(100)));
    const msgs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const holder = $("[data-ac-msgs]", root);
    holder.innerHTML = msgs.length ? msgs.map((m) => `
      <div class="admin-item">
        <div class="grow">
          <b>${esc(userName(m.senderId))}</b>
          <span class="muted small"> · ${esc(fmtTime(m.createdAt))}</span>
          <div>${m.deletedEveryone ? `<i class="muted">${t("Delete kiya gaya message")}</i>`
            : esc(m.text || m.poll?.question || `${m.type} ${m.fileName || ""}`)}</div>
          ${m.mediaUrl && !m.deletedEveryone ? adminDownloadLink(m) : ""}
        </div>
        ${m.deletedEveryone ? "" : `<button class="btn btn-danger btn-sm" data-ac-del-msg="${esc(m.id)}">${t("Delete")}</button>`}
      </div>`).join("") : `<div class="empty">${t("Is chat me koi message nahi hai.")}</div>`;
    $$("[data-ac-del-msg]", holder).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Message delete karo?"), t("Ye message sabke liye delete ho jayega."), t("Delete karo")))) return;
      try {
        await updateDoc(doc(db, "conversations", convId, "messages", b.dataset.acDelMsg),
          { deletedEveryone: true, text: "", mediaUrl: "", mediaPublicId: "", poll: null });
        toast(t("Message delete ho gaya."));
        close(); openAdminConv(convId);
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    const holder = $("[data-ac-msgs]", root);
    if (holder) {
      holder.innerHTML = `${adminErrorHTML(err, "data")}
        <button class="btn btn-ghost btn-block" data-ac-retry style="margin-top:10px">${t("Dobara try karo")}</button>`;
      $("[data-ac-retry]", holder).onclick = () => { close(); openAdminConv(convId); };
    }
  }

  const lockBtn = $("[data-ac-lock]", root);
  if (lockBtn) lockBtn.onclick = async () => {
    try {
      await updateDoc(doc(db, "conversations", convId), { locked: !conv.locked });
      await logAdmin(conv.locked ? "group-unlock" : "group-lock", title);
      bust("convs"); toast(t("Setting save ho gayi.")); close();
    } catch (err) { toast(friendlyError(err), true); }
  };
  const invBtn = $("[data-ac-invites]", root);
  if (invBtn) invBtn.onclick = async () => {
    try {
      const snap = await getDocs(query(collection(db, "inviteCodes"),
        where("convId", "==", convId), limit(100)));
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      await logAdmin("invite-disable", title);
      toast(t("{count} invite link band ho gaye.", { count: snap.size }));
    } catch (err) { toast(friendlyError(err), true); }
  };
  $("[data-ac-delete]", root).onclick = async (e) => {
    if (!(await confirmModal(t("Poori chat delete karo?"),
      t("\"{title}\" aur uske saare messages sabke liye delete ho jayenge. Ye wapas nahi aayega.", { title }), t("Delete karo")))) {
      openAdminConv(convId); // confirm modal ne parent hata diya tha — wapas kholo
      return;
    }
    e.currentTarget.disabled = true;
    try {
      await deleteConversationDeep(convId);
      bust("convs");
      toast(t("Chat/group delete ho gaya."));
      close();
      state.refresh();
    } catch (err) {
      toast(friendlyError(err), true);
      e.currentTarget.disabled = false;
    }
  };
}

async function renderAllPosts(body) {
  try {
    if (!cache.posts) {
      const snap = await getDocs(query(collection(db, "posts"), limit(500)));
      cache.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    }
    body.innerHTML = adminSearchHTML("data-admin-post-search", t("Post ya user search karo…"))
      + (cache.posts.length ? cache.posts.map((post) => `
      <div class="admin-item">
        ${avatarHTML(state.users.get(post.authorId), "sm")}
        <div class="grow">
          <b>${esc(userName(post.authorId))}</b>
          <span class="muted small"> · ${esc(fmtTime(post.createdAt))}</span>
          <div>${esc(post.text || t("{type} post", { type: post.mediaType }))}</div>
          <div class="muted small">${icon("heart")} ${(post.likes || []).length} · ${icon("comment")} ${post.commentCount || 0}${post.hideCounts ? ` · ${t("count chhupa hai")}` : ""}</div>
          ${adminDownloadLink(post)}
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn btn-ghost btn-sm" data-admin-pin-post="${esc(post.id)}">${post.adminPinned ? t("Pin hataya") : t("Sabke liye pin")}</button>
          <button class="btn btn-danger btn-sm" data-admin-del-post="${esc(post.id)}">${t("Delete")}</button>
        </div>
      </div>`).join("") : `<div class="empty">${t("Koi post nahi hai.")}</div>`);
    bindAdminSearch(body, "[data-admin-post-search]", ".admin-item");
    $$("[data-admin-pin-post]", body).forEach((b) => b.onclick = async () => {
      const post = cache.posts.find((x) => x.id === b.dataset.adminPinPost);
      try {
        await updateDoc(doc(db, "posts", b.dataset.adminPinPost),
          { adminPinned: !post?.adminPinned });
        await logAdmin(post?.adminPinned ? "unpin-post" : "pin-post", b.dataset.adminPinPost);
        bust("posts"); renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-admin-del-post]", body).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Post delete karo?"), t("Ye post sabke liye hat jayegi."), t("Delete karo")))) return;
      try {
        const removedPost = cache.posts.find((x) => x.id === b.dataset.adminDelPost);
        await deleteDoc(doc(db, "posts", b.dataset.adminDelPost));
        bust("posts");
        toast(t("Post delete ho gayi."));
        if (removedPost?.authorId) await emailUser(removedPost.authorId,
          "post_removed", removedPost.text || "",
          `post-removed:${b.dataset.adminDelPost}`);
        renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    body.innerHTML = adminErrorHTML(err, "data");
  }
}

async function renderAllStories(body) {
  try {
    if (!cache.stories) {
      const snap = await getDocs(query(collection(db, "stories"), limit(500)));
      // 24 ghante purani stories admin list khulte hi database
      // se saaf (sweep) — list me sirf chal rahi stories.
      cache.stories = sweepExpiredStories(
        snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)));
    }
    body.innerHTML = adminSearchHTML("data-admin-story-search", t("Story ya user search karo…"))
      + (cache.stories.length ? cache.stories.map((st) => `
      <div class="admin-item">
        ${avatarHTML(state.users.get(st.authorId), "sm")}
        <div class="grow">
          <b>${esc(userName(st.authorId))}</b>
          <span class="muted small"> · ${esc(fmtTime(st.createdAt))}
            · ${isStoryExpired(st) ? t("khatm ho chuki") : t("chal rahi hai")}</span>
          <div>${esc(st.text || t("{type} story", { type: st.mediaType }))}</div>
          ${adminDownloadLink(st)}
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn btn-ghost btn-sm" data-admin-feature-story="${esc(st.id)}">${st.featured ? t("Feature hataya") : t("Feature karo")}</button>
          <button class="btn btn-danger btn-sm" data-admin-del-story="${esc(st.id)}">${t("Delete")}</button>
        </div>
      </div>`).join("") : `<div class="empty">${t("Koi story nahi hai.")}</div>`);
    bindAdminSearch(body, "[data-admin-story-search]", ".admin-item");
    $$("[data-admin-feature-story]", body).forEach((b) => b.onclick = async () => {
      const st = cache.stories.find((x) => x.id === b.dataset.adminFeatureStory);
      try {
        await updateDoc(doc(db, "stories", b.dataset.adminFeatureStory),
          { featured: !st?.featured });
        await logAdmin(st?.featured ? "unfeature-story" : "feature-story", b.dataset.adminFeatureStory);
        bust("stories"); renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); }
    });
    $$("[data-admin-del-story]", body).forEach((b) => b.onclick = async () => {
      if (!(await confirmModal(t("Story delete karo?"), t("Ye story sabke liye hat jayegi."), t("Delete karo")))) return;
      try {
        await deleteDoc(doc(db, "stories", b.dataset.adminDelStory));
        bust("stories");
        toast(t("Story delete ho gayi."));
        renderAdmin(body.closest("#view"));
      } catch (err) { toast(friendlyError(err), true); }
    });
  } catch (err) {
    body.innerHTML = adminErrorHTML(err, "data");
  }
}

// ---------- Storage / Backend dashboard (sirf admin) ----------
// Sach saaf: ye ESTIMATE hai. Asal usage Firebase/Cloudinary
// console me dikhta hai (neeche link hain). Media size docs ke
// fileSize jod kar naapa jata hai (posts/stories/messages ke
// sample se); Firestore size docs ki ginti se andaza hai.
// Ye tab khulne par hi ginti hoti hai (reads bachane ke liye),
// aur result cache rehta hai — Refresh button se taaza karo.
const CLOUDINARY_FREE_BYTES = 25 * 1024 ** 3; // ~25 GB free credits
const FIRESTORE_FREE_BYTES = 1 * 1024 ** 3;   // 1 GiB Spark storage

function usageBarHTML(label, usedBytes, totalBytes, note) {
  const pct = Math.min(100, (usedBytes / totalBytes) * 100);
  const left = Math.max(0, totalBytes - usedBytes);
  return `
    <div class="storage-row">
      <div class="row"><b class="grow">${esc(label)}</b>
        <span class="muted small">${esc(fmtSize(usedBytes) || "0 B")} / ${esc(fmtSize(totalBytes))} · ${pct.toFixed(1)}%</span></div>
      <div class="usage-bar"><div style="width:${pct.toFixed(1)}%"
        class="${pct > 85 ? "danger" : pct > 60 ? "warn" : ""}"></div></div>
      <div class="muted small">${esc(t("Lagbhag {left} bacha hai.", { left: fmtSize(left) || "0 B" }))} ${esc(note || "")}</div>
    </div>`;
}

async function loadStorage() {
  const count = async (ref) => (await getCountFromServer(ref)).data().count;
  const [users, convs, posts, stories, messages] = await Promise.all([
    count(collection(db, "users")),
    count(collection(db, "conversations")),
    count(collection(db, "posts")),
    count(collection(db, "stories")),
    count(collectionGroup(db, "messages")).catch(() => -1),
  ]);
  // Media size estimate: taaza docs ke fileSize ka jod.
  const sumSizes = async (ref, max) => {
    const snap = await getDocs(query(ref, limit(max)));
    return {
      bytes: snap.docs.reduce((sum, d) => sum + (Number(d.data().fileSize) || 0), 0),
      sampled: snap.size,
    };
  };
  const [postMedia, storyMedia, msgMedia] = await Promise.all([
    sumSizes(collection(db, "posts"), 500),
    sumSizes(collection(db, "stories"), 500),
    sumSizes(collectionGroup(db, "messages"), 1000).catch(
      () => ({ bytes: 0, sampled: 0 })),
  ]);
  // Sample poora na ho to average se kul andaza lagao — sirf
  // sample jodna asal usage se kam dikhata tha.
  const scaled = (part, total) => part.sampled > 0 && total > part.sampled
    ? Math.round(part.bytes * total / part.sampled) : part.bytes;
  const mediaBytes = scaled(postMedia, posts) + scaled(storyMedia, stories)
    + scaled(msgMedia, Math.max(0, messages));
  const totalDocs = users + convs + posts + stories + Math.max(0, messages);
  // Firestore estimate: har doc ~1.5 KB andaza (text + index).
  const firestoreBytes = totalDocs * 1536;
  return {
    users, convs, posts, stories, messages, totalDocs,
    mediaBytes, firestoreBytes,
    sampled: postMedia.sampled + storyMedia.sampled + msgMedia.sampled,
    at: Date.now(),
  };
}

async function renderStorage(body) {
  body.innerHTML = `<div class="empty">${t("Storage naap rahe hain…")}</div>`;
  try {
    if (!cache.storage) cache.storage = await loadStorage();
    const s = cache.storage;
    if (!body.isConnected) return;
    body.innerHTML = `
      <div class="card">
        <div class="row"><b class="grow">${icon("info")} ${t("Backend storage (estimate)")}</b>
          <button class="btn btn-ghost btn-sm" data-storage-refresh>${t("Taaza karo")}</button></div>
        <p class="muted small" style="line-height:1.6;margin:8px 0">
          ${t("Ye andaza hai (kam se kam itna) — asal usage Firebase aur Cloudinary console me dikhta hai. Media ka size posts/stories/messages ke fileSize se naapa gaya hai ({count} docs dekhe, baaki ka average andaza).",
            { count: s.sampled })}
        </p>
        ${usageBarHTML(t("Media (Cloudinary free ~25 GB)"), s.mediaBytes,
          CLOUDINARY_FREE_BYTES, t("Photo/video/voice/file yahin jata hai."))}
        ${usageBarHTML(t("Database (Firestore free 1 GB)"), s.firestoreBytes,
          FIRESTORE_FREE_BYTES, t("Sirf text/data hai, isliye bahut halka rehta hai."))}
      </div>
      <div class="stat-grid six" style="margin-top:12px">
        <div class="stat-card"><b>${s.users}</b><span>${t("Users")}</span></div>
        <div class="stat-card"><b>${s.convs}</b><span>${t("Chats/Groups")}</span></div>
        <div class="stat-card"><b>${s.messages < 0 ? "—" : s.messages}</b><span>${t("Messages")}</span></div>
        <div class="stat-card"><b>${s.posts}</b><span>${t("Posts")}</span></div>
        <div class="stat-card"><b>${s.stories}</b><span>${t("Stories")}</span></div>
        <div class="stat-card"><b>${s.totalDocs}</b><span>${t("Kul documents")}</span></div>
      </div>
      <div class="card" style="margin-top:12px">
        <b>${t("Roz ki free limit (Firebase Spark)")}</b>
        <p class="muted small" style="line-height:1.65;margin:8px 0">
          ${t("Roz lagbhag 50,000 reads aur 20,000 writes free hain. Chat retention (max 15 din) aur story auto-delete (24 ghante) ki wajah se database halka rehta hai. Limit khatm ho to app us din ke liye slow/ruk sakta hai — asal usage console me dekho:")}
        </p>
        <div class="row" style="gap:10px;flex-wrap:wrap">
          <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener"
            href="https://console.firebase.google.com/project/yari-7c81d/usage">${t("Firebase usage dekho")}</a>
          <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener"
            href="https://console.cloudinary.com/">${t("Cloudinary usage dekho")}</a>
        </div>
      </div>`;
    $("[data-storage-refresh]", body).onclick = () => {
      cache.storage = null;
      renderStorage(body);
    };
  } catch (err) {
    if (body.isConnected) {
      body.innerHTML = adminErrorHTML(err, "data");
    }
  }
}

// ---------- Blue tick requests ----------
// User Profile se request bhejta hai (verificationRequests/{uid}).
// Approve par users/{uid}.verified = true — naam ke saath neela
// tick har jagah dikhega. Reject par status rejected; user kuch
// din baad dobara bhej sakta hai (js/verification.js). Admin ka
// apna tick bhi aam user jaisa hi dikhta hai — pehchan leak nahi.
async function renderVerify(body) {
  body.innerHTML = `<div class="empty">${t("Load ho raha hai…")}</div>`;
  try {
    if (!cache.verify) {
      const snap = await getDocs(query(collection(db, "verificationRequests"), limit(500)));
      cache.verify = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const rank = (r) => (r.status === "pending" ? 0 : r.status === "approved" ? 1 : 2);
          return rank(a) - rank(b) || toMillis(b.createdAt) - toMillis(a.createdAt);
        });
    }
    if (!body.isConnected) return;
    const list = cache.verify;
    const statusTag = (r) => r.status === "pending"
      ? `<span class="banned-tag">${t("Pending")}</span>`
      : r.status === "approved"
        ? `<span class="admin-tag">${t("Approved")}</span>`
        : `<span class="banned-tag">${t("Rejected")}</span>`;
    body.innerHTML = list.length ? list.map((r) => {
      const p = state.users.get(r.uid) || { name: r.name, username: r.username };
      return `
      <div class="card">
        <div class="row">
          ${avatarHTML(state.users.get(r.uid))}
          <span class="grow" style="min-width:0">
            <b class="ellipsis" style="display:block">${nameHTML(p)}</b>
            <span class="muted small ellipsis" style="display:block">@${esc(p.username || r.username || "")} · ${esc(fmtAgo(r.createdAt))}</span>
          </span>
          ${statusTag(r)}
        </div>
        ${r.note ? `<div class="reply-quote" style="margin-top:10px">${esc(r.note)}</div>` : ""}
        <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
          ${r.status !== "approved" ? `<button class="btn btn-primary btn-sm" data-verify-approve="${esc(r.uid)}">${t("Approve karo")}</button>` : ""}
          ${r.status === "pending" ? `<button class="btn btn-danger btn-sm" data-verify-reject="${esc(r.uid)}">${t("Reject karo")}</button>` : ""}
          ${r.status === "approved" ? `<button class="btn btn-danger btn-sm" data-verify-remove="${esc(r.uid)}">${t("Blue tick hatao")}</button>` : ""}
          <button class="btn btn-ghost btn-sm" data-verify-user="${esc(r.uid)}">${t("User dekho")}</button>
        </div>
      </div>`;
    }).join("")
      : `<div class="empty"><b>${t("Koi blue tick request nahi hai.")}</b><br>${t("User Settings → Account → Blue tick se request bhejega, wo yahan dikhegi.")}</div>`;

    const refresh = () => { cache.verify = null; renderVerify(body); };
    $$("[data-verify-user]", body).forEach((b) => b.onclick = () =>
      openAdminUser(b.dataset.verifyUser));
    $$("[data-verify-approve]", body).forEach((b) => b.onclick = async () => {
      const uid = b.dataset.verifyApprove;
      b.disabled = true;
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, "users", uid), { verified: true });
        batch.update(doc(db, "verificationRequests", uid),
          { status: "approved", reviewedAt: serverTimestamp() });
        await batch.commit();
        toast(t("Blue tick approve ho gaya!"));
        await emailUser(uid, "blue_tick_approved", "",
          `blue-tick-approved:${uid}:${Date.now()}`);
        refresh();
      } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    });
    $$("[data-verify-reject]", body).forEach((b) => b.onclick = async () => {
      const uid = b.dataset.verifyReject;
      if (!(await confirmModal(t("Request reject karo?"),
        t("User ko blue tick nahi milega. Wo kuch din baad dobara request bhej sakega."),
        t("Reject karo")))) return;
      b.disabled = true;
      try {
        await updateDoc(doc(db, "verificationRequests", uid),
          { status: "rejected", reviewedAt: serverTimestamp() });
        toast(t("Request reject ho gayi."));
        refresh();
      } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    });
    $$("[data-verify-remove]", body).forEach((b) => b.onclick = async () => {
      const uid = b.dataset.verifyRemove;
      if (!(await confirmModal(t("Blue tick hatao?"),
        t("Is user ke naam se blue tick hat jayega."),
        t("Hatao")))) return;
      b.disabled = true;
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, "users", uid), { verified: false });
        batch.update(doc(db, "verificationRequests", uid),
          { status: "rejected", reviewedAt: serverTimestamp() });
        await batch.commit();
        toast(t("Blue tick hat gaya."));
        await emailUser(uid, "blue_tick_removed", "",
          `blue-tick-removed:${uid}:${Date.now()}`);
        refresh();
      } catch (err) { toast(friendlyError(err), true); b.disabled = false; }
    });
  } catch (err) {
    if (body.isConnected) {
      body.innerHTML = adminErrorHTML(err, "data");
    }
  }
}

// ---------- Powers tab (v2.0.0) ----------
function downloadJSON(name, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function renderPowers(body) {
  let maintenance = false;
  try {
    const snap = await getDoc(doc(db, "appConfig", "main"));
    maintenance = snap.exists() && snap.data().maintenance === true;
  } catch (_) {}
  const inactive = [...state.users.values()]
    .filter((p) => p.uid !== state.user.uid
      && Date.now() - toMillis(p.lastSeen || p.createdAt) > 30 * 24 * 3600 * 1000);
  body.innerHTML = `
    <div class="section-title">${t("App control")}</div>
    <button class="setting-row" data-pw="maintenance">${icon("settings")}
      <span class="grow"><b>${maintenance ? t("Maintenance mode band karo") : t("Maintenance mode chalu karo")}</b><br>
      <span class="muted small">${t("Sach: ye sirf banner dikhata hai, app band nahi hota — message/post chalte rehte hain. Asli rok ke liye user ko restrict karo.")}</span></span></button>
    <button class="setting-row" data-pw="spam">${icon("trash")}
      <span class="grow"><b>${t("Spam safai (ek click)")}</b><br>
      <span class="muted small">${t("Expired stories, solve ho chuki reports aur 30 din purani padhi notifications saaf karo.")}</span></span></button>
    <button class="setting-row" data-pw="backup">${icon("download")}
      <span class="grow"><b>${t("Backup export (JSON)")}</b><br>
      <span class="muted small">${t("Users, posts aur stories ki list ek file me download karo.")}</span></span></button>
    <button class="setting-row" data-pw="audit">${icon("info")}
      <span class="grow"><b>${t("Admin audit log")}</b><br>
      <span class="muted small">${t("Panel se kiye gaye bade actions ki list.")}</span></span></button>
    <button class="setting-row" data-pw="emails">${icon("mail")}
      <span class="grow"><b>${t("Pending YARI emails bhejo")}</b><br>
      <span class="muted small">${emailSenderConfigured()
        ? t("Sender ready hai. Queue me bache important emails bhej diye jayenge.")
        : t("Sender setup baki hai; important emails surakshit queue me hain.")}</span></span></button>
    <button class="setting-row" data-pw="lock">${icon("lock")}
      <span class="grow"><b>${t("Panel abhi lock karo")}</b></span></button>
    <div class="section-title">${t("Inactive users (30 din se nahi aaye)")}: ${inactive.length}</div>
    <div class="list">${inactive.slice(0, 50).map((p) => `
      <button class="list-row" data-pw-user="${esc(p.uid)}">${avatarHTML(p)}
        <span class="grow"><span class="list-name ellipsis" style="display:block">${nameHTML(p)}</span>
        <span class="list-sub">@${esc(p.username)} · ${esc(fmtAgo(p.lastSeen || p.createdAt))}</span></span>
      </button>`).join("") || `<div class="empty">${t("Koi inactive user nahi hai.")}</div>`}
    </div>`;
  $$("[data-pw-user]", body).forEach((b) =>
    b.onclick = () => openAdminUser(b.dataset.pwUser));
  const on = (id, fn) => { const b = body.querySelector(`[data-pw="${id}"]`); if (b) b.onclick = fn; };
  on("emails", async () => {
    if (!emailSenderConfigured()) {
      toast(t("Email sender setup baki hai. Queue wale emails setup ke baad bheje jayenge."), true);
      return;
    }
    const r = await sendPendingEmails();
    toast(t("{count} email bhej diye gaye.", { count: r.sent }));
  });
  on("lock", () => { lockAdminPanel(); renderAdmin(body.closest("#view") || body.parentElement); });
  on("maintenance", async () => {
    try {
      await setDoc(doc(db, "appConfig", "main"),
        { maintenance: !maintenance, updatedAt: serverTimestamp() }, { merge: true });
      await logAdmin(maintenance ? "maintenance-off" : "maintenance-on");
      toast(t("Setting save ho gayi."));
      renderPowers(body);
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("spam", async () => {
    if (!(await confirmModal(t("Spam safai karo?"),
      t("Expired stories, solve reports, purani notifications aur bina user ke bache email reservations delete honge."), t("Saaf karo")))) return;
    try {
      let removed = 0;
      // Orphan email reservations: jiska uid kisi maujood user
      // ka nahi hai (user delete ho gaya, reservation reh gaya)
      // — wo email hamesha ke liye bandha rehta hai. Users ki
      // poori list mili ho tabhi saaf karo: list 500 par ruk
      // gayi ho to bache users ke reservation galti se ud sakte
      // hain, isliye tab ye hissa chhod do.
      const allUsers = await getDocs(query(collection(db, "users"), limit(500)));
      if (allUsers.size < 500) {
        const knownUids = new Set(allUsers.docs.map((d) => d.id));
        const reservations = await getDocs(
          query(collection(db, "emails"), limit(500)));
        for (const d of reservations.docs) {
          if (!knownUids.has(d.data().uid)) {
            await deleteDoc(d.ref); removed++;
          }
        }
      }
      const deleteBatch = async (docs) => {
        for (let i = 0; i < docs.length; i += 400) {
          const batch = writeBatch(db);
          docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
          removed += Math.min(400, docs.length - i);
        }
      };
      const stories = await getDocs(query(collection(db, "stories"), limit(500)));
      await deleteBatch(stories.docs.filter((d) => isStoryExpired(d.data())));
      const reports = await getDocs(query(collection(db, "reports"),
        where("status", "==", "resolved"), limit(500)));
      await deleteBatch(reports.docs);
      const notifs = await getDocs(query(collection(db, "notifications"),
        where("read", "==", true), limit(500)));
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      await deleteBatch(notifs.docs
        .filter((d) => toMillis(d.data().createdAt) < cutoff));
      await logAdmin("spam-cleanup", String(removed));
      bust("stories", "reports");
      toast(t("{count} cheezein saaf ho gayi.", { count: removed }));
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("backup", async () => {
    try {
      // 501 maango taaki pata chale 500 se zyada hai ya nahi —
      // backup aadha ho to file me aur toast me sach likha aaye,
      // chup-chaap kata hua backup "poora" na lage.
      const grab = async (name) => {
        const snap = await getDocs(query(collection(db, name), limit(501)));
        return {
          rows: snap.docs.slice(0, 500).map((d) => ({ id: d.id, ...d.data() })),
          truncated: snap.size > 500,
        };
      };
      const [users, posts, stories, announcements, verify, details] =
        await Promise.all([
          grab("users"), grab("posts"), grab("stories"),
          grab("announcements"), grab("verificationRequests"),
          getDocs(query(collectionGroup(db, "details"), limit(501)))
            .then((snap) => ({
              rows: snap.docs.slice(0, 500).map((d) => ({
                uid: d.ref.parent.parent?.id || "", ...d.data(),
              })),
              truncated: snap.size > 500,
            })).catch(() => ({ rows: [], truncated: false })),
        ]);
      const parts = { users, posts, stories, announcements,
        verificationRequests: verify, details };
      const truncated = Object.entries(parts)
        .filter(([, v]) => v.truncated).map(([k]) => k);
      downloadJSON("yari-backup.json", {
        exportedAt: new Date().toISOString(),
        note: "Har hissa zyada se zyada 500 docs; truncated wale hisse aadhe hain. Chats/messages/private state is backup me nahi hain.",
        truncated,
        counts: Object.fromEntries(Object.entries(parts)
          .map(([k, v]) => [k, v.rows.length])),
        users: users.rows, posts: posts.rows, stories: stories.rows,
        announcements: announcements.rows,
        verificationRequests: verify.rows, details: details.rows,
      });
      await logAdmin("backup-export", truncated.join(","));
      toast(truncated.length
        ? t("Backup download ho gaya, lekin ye hisse 500 par kate hain: {parts}",
            { parts: truncated.join(", ") })
        : t("Backup download ho gaya."), !!truncated.length);
    } catch (err) { toast(friendlyError(err), true); }
  });
  on("audit", async () => {
    const { root } = openModal(`
      <div class="modal-title">${icon("info")} ${t("Admin audit log")}</div>
      <div data-audit-list><div class="muted">${t("Load ho raha hai…")}</div></div>
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:12px">${t("Band karo")}</button>`);
    try {
      const snap = await getDocs(query(collection(db, "adminAudit"),
        orderBy("at", "desc"), limit(500)));
      $("[data-audit-list]", root).innerHTML = snap.docs.length
        ? snap.docs.map((d) => { const a = d.data(); return `
          <div class="admin-item"><div class="grow"><b>${esc(a.action || "")}</b>
          ${a.target ? `<span class="muted"> · ${esc(a.target)}</span>` : ""}
          <div class="muted small">${esc(fmtTime(a.at))}</div></div></div>`; }).join("")
        : `<div class="empty">${t("Abhi koi action log nahi hai.")}</div>`;
    } catch (err) {
      $("[data-audit-list]", root).innerHTML =
        adminErrorHTML(err, "data");
    }
  });
}
