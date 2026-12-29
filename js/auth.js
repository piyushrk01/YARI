// YARI — signup / login / logout. Teen tareeke, teeno fully working:
//   1) Username + password — username ko internal email
//      (username@yari.local) me badal kar Firebase Auth. Purane
//      accounts isi se chalte rehte hain.
//   2) Email + password — asli email, Firebase Auth. Password reset
//      email se hota hai.
//   3) Google — signInWithPopup; popup block/unsupported ho to
//      signInWithRedirect fallback (result page load par milta hai).
// EMAIL HAR USER KE LIYE ZAROORI hai (naya ho ya purana):
//   - Har signup me asli email liya jata hai aur private state
//     (users/{uid}/private/state) me save hota hai — public profile
//     doc me kabhi nahi (v1.6.1, raw-read leak band);
//     emails/{emailLower} reservation se ek email
//     sirf ek hi profile par rehta hai.
//   - Username-signup par wahi email+password Firebase Auth me link
//     bhi ho jata hai, taaki baad me email+password se bhi login ho.
//   - Purane user ki profile me email na ho to login ke baad
//     mandatory "email jodo" screen aati hai (main.js gate lagata hai);
//     bina email save kiye app nahi khulta, sirf logout ho sakta hai.
// Email/Google se pehli baar aane wale user ke paas users/{uid}
// profile nahi hota — use profile-setup screen par unique username
// + naam choose karna padta hai (main.js dikhata hai), phir profile
// doc bilkul username-signup jaisa banta hai.
// Unique username do jagah se guarantee hota hai:
//   1) Username-login me Firebase Auth email unique hota hai.
//   2) Firestore usernames/{usernameLower} document transaction me
//      reserve hota hai — dusra koi wahi username nahi le sakta.

import {
  auth, db, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, doc, getDoc, getDocs, collection, query, where, updateDoc,
  serverTimestamp, runTransaction, writeBatch, deleteDoc,
  deleteUser, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, sendPasswordResetEmail, fetchSignInMethodsForEmail,
  linkWithCredential, EmailAuthProvider, deleteField,
  reauthenticateWithCredential, reauthenticateWithPopup, arrayRemove,
  sendEmailVerification, verifyBeforeUpdateEmail,
  terminate, clearIndexedDbPersistence, offlineCacheOn,
} from "./firebase-init.js";
import { $, esc, toast, friendlyError, state, confirmModal } from "./core.js";
import { t, LANGUAGES, getLanguage } from "./i18n.js";
import {
  getSettings, updateSettings, settingsForNewProfile, publicPrivacyMirror,
} from "./settings.js";
import { privateStateRef, savePrivateState } from "./private-state.js";
import { removeOwnDeviceSession } from "./devices.js";
import { installBannerHTML, bindInstall } from "./install.js";

// Search ke liye naam + username ke bigrams/trigrams (v2.2.0).
// main.js search me query ke gram se array-contains chalata hai,
// isliye likhne ki har jagah (signup, naam edit, admin username
// change, khud ka self-heal) yahi ek helper use hota hai —
// gram banane ka tareeka kahin alag hua to search chup-chaap
// toot jayegi. Normalized: lowercase, beech ke extra space ek.
export function buildSearchGrams(name, usernameLower) {
  const text = `${name || ""} ${usernameLower || ""}`
    .toLowerCase().replace(/\s+/g, " ").trim();
  const grams = new Set();
  for (const n of [2, 3]) {
    for (let i = 0; i + n <= text.length; i++) {
      grams.add(text.slice(i, i + n));
    }
  }
  return [...grams].slice(0, 220);
}

export const USERNAME_RE = /^[a-zA-Z0-9_.]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const usernameToEmail = (username) => `${username.trim().toLowerCase()}@yari.local`;
const isSyntheticEmail = (email) => !email || email.endsWith("@yari.local");

// Ye username koi nahi le sakta — admin/support ke naam par
// dhokha (impersonation) rokne ke liye. Asal admin ka username
// is list me nahi hai, wo aam naam hai; ye sirf aam dhokhe
// wale naam band karte hain.
export const RESERVED_USERNAMES = new Set([
  "admin", "yari", "support", "help", "system", "moderator",
  "official", "root", "team", "staff", "security", "abuse",
  "postmaster", "webmaster", "info", "contact", "owner",
  "yariadmin", "yari_support", "yari.support", "admin_yari",
]);
export const isReservedUsername = (username) =>
  RESERVED_USERNAMES.has(String(username || "").trim().toLowerCase());

function validateNameUsername(name, username) {
  if (name.trim().length < 2) throw new Error(t("Apna naam likho (kam se kam 2 characters)."));
  if (!USERNAME_RE.test(username.trim())) {
    throw new Error(t("Username 3-20 characters ka ho, sirf letters, numbers, dot (.) ya underscore (_) chalega. Space nahi."));
  }
  if (isReservedUsername(username)) {
    throw new Error(t("Ye username reserved hai, koi aur username choose karo."));
  }
}

export const isValidEmail = (email) => EMAIL_RE.test((email || "").trim())
  && !(email || "").trim().toLowerCase().endsWith("@yari.local");
export const profileHasEmail = (profile) => isValidEmail(profile?.email);

function validateEmail(email) {
  const clean = (email || "").trim();
  if (!clean) throw new Error(t("Email likhna zaroori hai. Bina email ke account nahi banega."));
  if (!isValidEmail(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  return clean;
}

const emailTakenError = (email) => new Error(
  t("Ye email ({email}) pehle se kisi aur account par hai. Dusra email use karo, ya usi account se login karo.",
    { email: (email || "").trim() }));

// Strong-password policy ka version (v2.2.0). Sachai: password
// hash se ye pata nahi chal sakta ki asal password kamzor hai ya
// mazboot — isliye jin accounts ka password is policy se PEHLE
// bana tha, unhe app me reminder dikhta hai ki password strong
// karo. Password badalte hi private state me ye version likh
// jata hai aur reminder band ho jata hai. Naye accounts me ye
// profile bante hi likha jata hai.
export const PASSWORD_POLICY_VERSION = 2;
// Policy lagne ka samay (v2.1.0 deploy, 2026-12-29). Iske baad
// bana account strong rule se guzar chuka hai, reminder nahi.
const PASSWORD_POLICY_SINCE = Date.parse("2026-12-29T11:00:00Z");

export function needsPasswordReminder(user, privateData) {
  const providers = user?.providerData || [];
  const hasPassword = providers.some((pr) => pr.providerId === "password");
  if (!hasPassword) return false; // Google-only: password gate alag hai
  if (Number(privateData?.passwordPolicyVersion) >= PASSWORD_POLICY_VERSION) {
    return false;
  }
  // "Do it later" dabाया ho to kuch din chup raho — reminder
  // pareshan karne ke liye nahi hai.
  if (Number(privateData?.passwordReminderSnoozeUntil) > Date.now()) {
    return false;
  }
  const created = Date.parse(user?.metadata?.creationTime || "");
  if (Number.isFinite(created) && created >= PASSWORD_POLICY_SINCE) {
    return false;
  }
  return true;
}

// Password strong rule se badal/set ho gaya — reminder band karo.
// Fail ho to chup raho: reminder dobara dikhega, koi nuksan nahi.
export async function markPasswordStrong(uid) {
  if (!uid) return;
  try {
    await savePrivateState(uid,
      { passwordPolicyVersion: PASSWORD_POLICY_VERSION });
  } catch (_) { /* reminder phir dikhega, theek hai */ }
  // Password asal me set ho chuka hai — banner isi session me
  // turant chhupe, reload ka intezaar na kare (main.js sunta hai).
  try {
    window.dispatchEvent(new CustomEvent("yari:password-strong",
      { detail: { uid, version: PASSWORD_POLICY_VERSION } }));
  } catch (_) {}
}

// Profile doc + username reservation + email reservation, ek
// transaction me (atomic). Username/email kisi aur ke paas ho to
// "USERNAME_TAKEN" / "EMAIL_TAKEN" throw hota hai.
async function createProfileDoc(uid, { name, username, bio, email, photoURL }) {
  const cleanName = name.trim();
  const cleanUsername = username.trim();
  const lower = cleanUsername.toLowerCase();
  const cleanEmail = validateEmail(email);
  const emailLower = cleanEmail.toLowerCase();
  // Profile doc me sirf public cheezein. Settings/blocked/starred/
  // chatPrefs private state me jate hain (dusre users na padh sakein);
  // privacy mirror sirf 3 fields ka hai jo dusron ko chahiye.
  const privacyMirror = publicPrivacyMirror(getSettings().privacy);
  const cleanBio = (bio || "").trim();
  const profile = {
    uid, name: cleanName, username: cleanUsername, usernameLower: lower,
    searchGrams: buildSearchGrams(cleanName, lower),
    // Private profile ka bio public doc me nahi jayega (raw read
    // se koi bhi signed-in user padh leta tha) — wo private state
    // ke settings.profileDetails me rehta hai. Public profile par
    // bio sabko dikhna hi hai, isliye wahan public doc me hai.
    bio: privacyMirror.profileVisibility === "public" ? cleanBio : "",
    about: "", photoURL: photoURL || "", coverURL: "",
    // authProvider public doc me NAHI (audit #1) — login ka
    // tareeka dusre users ko dikhne ki zaroorat nahi.
    banned: false,
    privacy: privacyMirror,
    createdAt: serverTimestamp(),
    ...(getSettings().privacy?.showLastSeen === false
      ? {} : { lastSeen: serverTimestamp(), online: true }),
  };
  const privateState = {
    settings: {
      ...settingsForNewProfile(),
      profileDetails: {
        about: "", bio: cleanBio, coverURL: "", coverPublicId: "",
        socialLinks: [], pronouns: "",
      },
    },
    blocked: [], chatPrefs: {}, starredMessages: [],
    email: cleanEmail, emailLower, emailAddedAt: serverTimestamp(),
    // Naya account strong-password rule ke baad bana hai (v2.2.0
    // reminder inhe nahi dikhega). Google-only account ka
    // password gate alag se strong password banwata hai.
    passwordPolicyVersion: PASSWORD_POLICY_VERSION,
  };
  const run = (withEmailReservation, withPrivate = true) =>
    runTransaction(db, async (tx) => {
    const usernameRef = doc(db, "usernames", lower);
    const snap = await tx.get(usernameRef);
    // Apna hi purana reservation (aadha signup reh gaya tha —
    // orphan) ho to wahi reuse karo, "liya hua hai" kehkar
    // hamesha ke liye band mat karo. Dusre ka ho tabhi taken.
    const ownUsername = snap.exists() && snap.data().uid === uid;
    if (snap.exists() && !ownUsername) throw new Error("USERNAME_TAKEN");
    // Profile pehle se bana ho (pichli koshish aadhi reh gayi)
    // to dobara banane ki jagah safal maano.
    const profileSnap = await tx.get(doc(db, "users", uid));
    if (profileSnap.exists()) return;
    if (withEmailReservation) {
      const emailRef = doc(db, "emails", emailLower);
      const emailSnap = await tx.get(emailRef);
      if (emailSnap.exists() && emailSnap.data().uid !== uid) {
        throw new Error("EMAIL_TAKEN");
      }
      if (!emailSnap.exists()) {
        tx.set(emailRef, { uid, email: cleanEmail, createdAt: serverTimestamp() });
      }
    }
    // Apna maujooda reservation chhuo mat (set = update, rules
    // sirf admin ko dete hain).
    if (!ownUsername) {
      tx.set(usernameRef, { uid, username: cleanUsername, createdAt: serverTimestamp() });
    }
    if (withPrivate) {
      tx.set(doc(db, "users", uid), profile);
      tx.set(privateStateRef(uid), privateState);
      // Details doc (dost/admin ke liye readable copy) bhi usi
      // transaction me — profile bane aur details na bane, aisi
      // aadhi haalat nahi hogi. Purani-rules wale fallback me ye
      // nahi hai (wahan is doc ki rule hi nahi, poora signup
      // ruk jayega); login migration baad me bana degi.
      tx.set(doc(db, "users", uid, "details", "profile"), {
        about: "", bio: cleanBio, coverURL: "", coverPublicId: "",
        socialLinks: [], pronouns: "",
        updatedAt: serverTimestamp(),
      });
    } else {
      // Private-state rules publish pending hon to purane tareeke se
      // profile banao — login par migration private me le jayegi.
      // Purani rules par private state hi nahi hai, isliye
      // profileDetails wahan mat bhejo (public doc me chala
      // jayega) — bio purane tareeke se public doc me, login
      // migration baad me private me le jayegi.
      const { profileDetails: _pd, ...legacySettings } =
        privateState.settings;
      tx.set(doc(db, "users", uid), {
        // Purani rules (private-email wali publish se pehle): email
        // profile me rakhna padta hai warna create hi fail hoga.
        // Login migration use private me le jakar scrub kar degi.
        ...profile, ...privateState, settings: legacySettings,
        bio: cleanBio, email: cleanEmail, emailLower,
        theme: getSettings().theme,
        privacy: { ...getSettings().privacy },
      });
    }
  });
  try {
    await run(true);
  } catch (err) {
    // Nayi rules publish hone se pehle ke kuch samay ke liye:
    // permission-denied aaye to pehle bina private-state ke, phir
    // bina email reservation ke profile bana do — email phir bhi
    // save hoga. Rules publish hote hi sab apne aap lagne lagega.
    if (err?.code !== "permission-denied") throw err;
    try { await run(true, false); }
    catch (err2) {
      if (err2?.code === "permission-denied") await run(false, false);
      else throw err2;
    }
  }
}

// Username wale auth account par asli email+password link karo, taaki
// user baad me email+password se bhi login kar sake. Return:
//   { linked: true } ya { linked: false, warning } — linking fail ho
//   jaye to bhi profile email save hota hai, sirf email-login nahi
//   chalega; ye baat user ko saaf batayi jati hai.
async function tryLinkEmailCredential(user, email, password) {
  const alreadyLinked = (user.providerData || [])
    .some((pr) => pr.providerId === "password" && pr.email?.toLowerCase() === email.toLowerCase());
  if (alreadyLinked) return { linked: true };
  try {
    await linkWithCredential(user, EmailAuthProvider.credential(email, password));
    return { linked: true };
  } catch (err) {
    if (err?.code === "auth/email-already-in-use"
        || err?.code === "auth/credential-already-in-use") {
      return { linked: false, code: err.code, warning: t("Email profile me save ho gaya hai, lekin is email se pehle se ek login account hai, isliye email+password se is account me login nahi hoga. Username se login karte raho, ya admin se kaho.") };
    }
    if (err?.code === "auth/provider-already-linked") {
      return { linked: false, code: err.code, warning: t("Email profile me save ho gaya hai. Email+password login purane email se hi chalega — naya email sirf profile/reset ke liye hai.") };
    }
    if (err?.code === "auth/requires-recent-login") {
      return { linked: false, warning: t("Email profile me save ho gaya hai. Email+password login jodne ke liye logout karke dobara login karo, phir Settings se try karo.") };
    }
    return { linked: false, warning: t("Email profile me save ho gaya hai, lekin email+password login abhi nahi jud paya. Username/Google se login chalta rahega.") };
  }
}

const usernameTakenError = (username) => new Error(
  t("Username @{username} pehle se liya hua hai. Koi aur username choose karo.",
    { username: username.trim() }));


// ---------- Password suraksha (v2.1.0) ----------
// Naya/badla password: kam se kam 8 characters, letter + number
// dono, aam/leaked password list me na ho, username/email/naam
// jaisa na ho. Purane account ka maujooda password login par
// zabardasti nahi badlaya jata (account band na ho jaye) —
// badalte waqt naya wala is check se guzrega.
// Sach: ye client-side check hai; asal password Firebase Auth
// ke paas hash hokar rehta hai, app kabhi password save nahi karti.
const COMMON_PASSWORDS = new Set([
  "password","password1","password123","passw0rd","123456","1234567",
  "12345678","123456789","1234567890","111111","000000","123123",
  "qwerty","qwerty123","abc123","iloveyou","admin123","welcome",
  "welcome123","login123","letmein","monkey","dragon","football",
  "baseball","sunshine","princess","superman","batman","india123",
  "bharat123","delhi123","mumbai123","yari1234","yari12345",
  "friends","friend123","dost1234","love1234","lovely123",
  "kumar123","singh123","sharma123","rahul123","rohit123",
  "priya123","anjali123","pooja123","neha1234","amit1234",
  "sandeep1","vikash123","ankit123","suraj123","deepak123",
  "password@123","pass@123","admin@123","india@123","test1234",
  "abcd1234","aaaa1111","1234abcd","qwertyuiop","asdfghjkl",
  "zxcvbnm1","1q2w3e4r","q1w2e3r4","987654321","87654321",
  "11223344","12121212","123321123","11111111","00000000",
  "iloveyou1","charlie1","thomas123","jordan123","michael1",
  "computer","internet","samsung1","android1","iphone123",
]);
export function validateStrongPassword(password, context = []) {
  const pw = String(password || "");
  if (pw.length < 8) {
    return t("Password kam se kam 8 characters ka rakho, jisme letter aur number dono hon.");
  }
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    return t("Password me letter aur number dono rakho — sirf number ya sirf naam wala password aasani se toot jata hai.");
  }
  const lower = pw.toLowerCase();
  const squashed = lower.replace(/[^a-z0-9]/g, "");
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(squashed)
      || /^(.)\1+$/.test(pw)
      || "0123456789".includes(pw) || "9876543210".includes(pw)
      || "abcdefghijklmnopqrstuvwxyz".includes(lower)) {
    return t("Ye password bahut aam hai aur aasani se guess ho sakta hai. Kuch alag, lamba password rakho.");
  }
  for (const item of context) {
    const clean = String(item || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (clean.length >= 4 && squashed.includes(clean)) {
      return t("Password me apna naam, username ya email mat rakho — wo sabse pehle guess hota hai.");
    }
    // Poora naam ek saath na ho, sirf pehla naam (first name)
    // ho tab bhi roko — "Aarav Sharma" ka password "aarav123"
    // sabse pehle guess hota hai. Har shabd alag check karo.
    for (const token of String(item || "").toLowerCase().split(/[^a-z0-9]+/)) {
      if (token.length >= 3 && squashed.includes(token)) {
        return t("Password me apna naam, username ya email mat rakho — wo sabse pehle guess hota hai.");
      }
    }
  }
  return "";
}

// Password strength meter (0-4) — sirf dikhane ke liye; asal
// rok validateStrongPassword lagata hai.
export function passwordStrength(password) {
  const pw = String(password || "");
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/[0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score += 1;
  if (COMMON_PASSWORDS.has(pw.toLowerCase())) score = Math.min(score, 1);
  return Math.min(4, score);
}
export function strengthMeterHTML() {
  return `<div class="pw-meter" data-pw-meter aria-hidden="true">
    <span></span><span></span><span></span><span></span>
  </div><div class="hint" data-pw-meter-label></div>`;
}
export function bindStrengthMeter(root, inputSelector) {
  const input = root.querySelector(inputSelector);
  const meter = root.querySelector("[data-pw-meter]");
  const label = root.querySelector("[data-pw-meter-label]");
  if (!input || !meter) return;
  const labels = ["", t("Kamzor"), t("Theek-thaak"), t("Mazboot"), t("Bahut mazboot")];
  const paint = () => {
    const score = passwordStrength(input.value);
    meter.dataset.score = String(score);
    if (label) label.textContent = input.value
      ? `${t("Password ki taakat")}: ${labels[score]}` : "";
  };
  input.addEventListener("input", paint);
  paint();
}

// Google se aaya user jiske paas abhi password login nahi hai:
// use mandatory strong password set karna hoga (v2.1.1), taaki
// email+password se bhi login ho aur account sirf Google par
// nirbhar na rahe. Jiske paas password pehle se hai (username/
// email account, ya Google+password dono) use dobara nahi manga
// jata.
export function userNeedsPassword(user) {
  const providers = user?.providerData || [];
  const hasGoogle = providers.some((pr) => pr.providerId === "google.com");
  const hasRealPassword = providers.some((pr) =>
    pr.providerId === "password" && pr.email
    && !pr.email.toLowerCase().endsWith("@yari.local"));
  return hasGoogle && !hasRealPassword && isValidEmail(user?.email);
}

// Google user ka password Firebase Auth me link karo. Password
// sirf Firebase Auth ko jata hai — wahan scrypt hash + salt bankar
// rehta hai; app/database me kabhi save nahi hota, koi use padh
// ya jaan nahi sakta (admin/owner bhi nahi), sirf reset hota hai.
export async function setPasswordForGoogleUser(password) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  if (!userNeedsPassword(user)) return;
  const pwError = validateStrongPassword(password, [
    state.profile?.name, state.profile?.username,
    user.displayName, (user.email || "").split("@")[0],
  ]);
  if (pwError) throw new Error(pwError);
  try {
    await linkWithCredential(user,
      EmailAuthProvider.credential(user.email, password));
  } catch (err) {
    if (err?.code === "auth/provider-already-linked") {
      // Password pehle se juda hai (dusre device se set ho gaya
      // hoga) — gate khol do, dobara mat mango.
      try { await user.reload(); } catch (_) { /* ignore */ }
      return;
    }
    if (err?.code === "auth/email-already-in-use"
        || err?.code === "auth/credential-already-in-use") {
      throw new Error(t("Is email se pehle se ek alag login account hai, isliye ye password is account se nahi jud paya. Logout karke admin se kaho."));
    }
    if (err?.code === "auth/requires-recent-login") {
      throw new Error(t("Suraksha ke liye logout karke Google se dobara login karo, phir password set karo."));
    }
    throw new Error(friendlyError(err));
  }
  try { await user.reload(); } catch (_) { /* providerData taaza */ }
  await markPasswordStrong(user.uid);
}

// Login lockout (is device par): baar-baar galat password par
// rukawat badhti jati hai — 5 galti ke baad 30 second, phir
// dugna, zyada se zyada 15 minute. Sahi login par saaf ho jata
// hai. Sach: ye is device ki rok hai; dusre device se koshish
// Firebase Auth ki apni server-side rate limit rok ti hai.
// Identifier plain save nahi hota, sirf uska hash key banta hai.
const LOGIN_GUARD_KEY = "yari-login-guard";
function guardKey(kind, identifier) {
  const raw = `${kind}:${String(identifier || "").trim().toLowerCase()}`;
  let h = 5381;
  for (const ch of raw) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return `${kind}-${h.toString(36)}`;
}
function readGuard() {
  try {
    const data = JSON.parse(localStorage.getItem(LOGIN_GUARD_KEY) || "{}") || {};
    // Purani entries hamesha ke liye na rahein: 24 ghante se
    // purani (aur lock khatm ho chuki) entry saaf kar do, warna
    // mahino purani galtiyon ka fails count aaj bhi lock
    // lamba kar deta tha.
    const now = Date.now();
    let dirty = false;
    for (const [key, entry] of Object.entries(data)) {
      const last = Number(entry?.lastAt) || Number(entry?.until) || 0;
      if (now - last > 24 * 60 * 60 * 1000
          && !(Number(entry?.until) > now)) {
        delete data[key];
        dirty = true;
      }
    }
    if (dirty) writeGuard(data);
    return data;
  } catch (_) { return {}; }
}
function writeGuard(data) {
  try { localStorage.setItem(LOGIN_GUARD_KEY, JSON.stringify(data)); }
  catch (_) { /* private mode: lockout is session tak hi */ }
}
function checkLoginLock(kind, identifier) {
  const entry = readGuard()[guardKey(kind, identifier)];
  const until = Number(entry?.until) || 0;
  if (until > Date.now()) {
    const sec = Math.ceil((until - Date.now()) / 1000);
    throw new Error(t(
      "Bahut baar galat password dala gaya hai. Suraksha ke liye {time} ruk kar phir try karo.",
      { time: sec >= 60 ? `${Math.ceil(sec / 60)} minute` : `${sec} second` }));
  }
}
function noteLoginFailure(kind, identifier) {
  const data = readGuard();
  const key = guardKey(kind, identifier);
  const entry = data[key] || { fails: 0, until: 0, lastAt: 0 };
  // Aakhri galti ko 1 ghante se zyada ho gaya ho to ginti
  // naye sire se — purani galtiyan aaj ka lock na badhayein.
  if (Date.now() - (Number(entry.lastAt) || 0) > 60 * 60 * 1000) {
    entry.fails = 0;
    entry.until = 0;
  }
  entry.fails = (Number(entry.fails) || 0) + 1;
  entry.lastAt = Date.now();
  if (entry.fails >= 5) {
    const wait = Math.min(15 * 60, 30 * 2 ** (entry.fails - 5));
    entry.until = Date.now() + wait * 1000;
  }
  data[key] = entry;
  writeGuard(data);
}
function clearLoginFailures(kind, identifier) {
  const data = readGuard();
  delete data[guardKey(kind, identifier)];
  writeGuard(data);
}
const isCredentialError = (err) => [
  "auth/invalid-credential", "auth/wrong-password",
  "auth/user-not-found", "auth/invalid-login-credentials",
].includes(err?.code);

// ---------- Tareeka 1: Username + password (purana flow) ----------

export async function signup({ name, username, email, password, bio }) {
  validateNameUsername(name, username);
  const cleanEmail = validateEmail(email);
  const pwError = validateStrongPassword(password,
    [name, username, cleanEmail.split("@")[0]]);
  if (pwError) throw new Error(pwError);

  // Note: signup se pehle usernames/emails collection padh nahi sakte
  // (rules sirf logged-in users ko padhne dete hain). Unique hone ki
  // guarantee Firebase Auth ke unique email aur transaction me
  // usernames/{lower} + emails/{emailLower} reservation se aati hai.
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(auth, usernameToEmail(username), password);
  } catch (err) {
    if (err.code === "auth/email-already-in-use") throw usernameTakenError(username);
    throw new Error(friendlyError(err));
  }

  // Profile pehle banao, email link baad me: profile fail ho
  // (username/email liya hua) to aadha account email ko bandhe
  // nahi rakhega (orphan reservation/login nahi bachega).
  try {
    await createProfileDoc(cred.user.uid, {
      name, username, bio, email: cleanEmail,
    });
  } catch (err) {
    // Profile nahi bana to auth account bhi hata do, taaki
    // username free rahe. Delete bhi fail ho jaye to kam se
    // kam logout karo — aadha account login haalat me na rahe.
    try { await deleteUser(cred.user); }
    catch (_) { try { await signOut(auth); } catch (_) { /* ignore */ } }
    if (err.message === "USERNAME_TAKEN") throw usernameTakenError(username);
    if (err.message === "EMAIL_TAKEN") throw emailTakenError(cleanEmail);
    throw new Error(friendlyError(err));
  }
  // Asli email+password bhi isi account se jod do (email login ke liye).
  const link = await tryLinkEmailCredential(cred.user, cleanEmail, password);
  return { user: cred.user, warning: link.warning || "" };
}

export async function login(username, password) {
  const clean = username.trim();
  if (!clean || !password) throw new Error(t("Username aur password dono likho."));
  checkLoginLock("username", clean);
  try {
    const cred = await signInWithEmailAndPassword(auth, usernameToEmail(clean), password);
    clearLoginFailures("username", clean);
    return cred.user;
  } catch (err) {
    if (isCredentialError(err)) noteLoginFailure("username", clean);
    throw new Error(friendlyError(err));
  }
}

// ---------- Tareeka 2: Email + password ----------

export async function signupWithEmail(email, password) {
  const clean = email.trim();
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  const pwError = validateStrongPassword(password, [clean.split("@")[0]]);
  if (pwError) throw new Error(pwError);
  try {
    const cred = await createUserWithEmailAndPassword(auth, clean, password);
    await trySendVerificationEmail(cred.user);
    return cred.user; // profile-setup screen main.js dikhayega
  } catch (err) {
    throw new Error(await authErrorMessage(err));
  }
}

export async function loginWithEmail(email, password) {
  const clean = email.trim();
  if (!clean || !password) throw new Error(t("Email aur password dono likho."));
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  checkLoginLock("email", clean);
  try {
    const cred = await signInWithEmailAndPassword(auth, clean, password);
    clearLoginFailures("email", clean);
    return cred.user;
  } catch (err) {
    if (isCredentialError(err)) noteLoginFailure("email", clean);
    if (["auth/invalid-credential", "auth/wrong-password",
         "auth/user-not-found", "auth/invalid-login-credentials"].includes(err?.code)) {
      throw new Error(t("Email ya password galat hai. Dobara check karo."));
    }
    throw new Error(await authErrorMessage(err));
  }
}

export async function resetPassword(email) {
  const clean = String(email || "").trim();
  if (!clean) throw new Error(t("Pehle apna email likho, phir password reset dabao."));
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  // Reset email spam rok: is device se ek email par ghante me 3.
  // Koshish pehle gino, phir bhejo — galat email par baar-baar
  // dabakar account hai/nahi ye jaanchna bhi mushkil ho.
  const data = readGuard();
  const key = guardKey("reset", clean);
  const entry = data[key] || { fails: 0, until: 0 };
  if (entry.until > Date.now() && entry.fails >= 3) {
    throw new Error(t("Password reset email pehle hi bheja ja chuka hai. Inbox/spam check karo, ya kuch der ruk kar phir try karo."));
  }
  entry.fails = entry.until > Date.now() ? entry.fails + 1 : 1;
  entry.until = Date.now() + 60 * 60 * 1000;
  data[key] = entry;
  writeGuard(data);
  try {
    await sendPasswordResetEmail(auth, clean, {
      url: `${location.origin}${location.pathname}`, handleCodeInApp: false,
    });
  } catch (err) {
    // Account hai ya nahi, ye leak mat karo: user-not-found par
    // bhi wahi generic safalta wala message dikhega (caller).
    if (err?.code === "auth/user-not-found"
        || err?.code === "auth/invalid-credential") return;
    if (err?.code === "auth/too-many-requests") {
      throw new Error(t("Password reset email pehle hi bheja ja chuka hai. Inbox/spam check karo, ya kuch der ruk kar phir try karo."));
    }
    throw new Error(friendlyError(err));
  }
}

// ---------- Tareeka 3: Google ----------

// account-exists-with-different-credential par ye batao ki asal me kaun
// sa tareeka use karna hai. Email enumeration protection ki wajah se
// fetchSignInMethodsForEmail khaali bhi aa sakta hai — tab generic salah.
async function authErrorMessage(err) {
  if (err?.code === "auth/account-exists-with-different-credential") {
    const email = err.customData?.email;
    if (email) {
      try {
        const methods = await fetchSignInMethodsForEmail(auth, email);
        if (methods.includes("google.com")) {
          return t("Is email se account Google se bana hai. Neeche Google se continue karo.");
        }
        if (methods.includes("password")) {
          return t("Is email se account email-password se bana hai. Email + password se login karo.");
        }
      } catch (_) { /* generic salah neeche */ }
    }
  }
  return friendlyError(err);
}

export async function loginWithGoogle() {
  const provider = new GoogleAuthProvider();
  try {
    const cred = await signInWithPopup(auth, provider);
    return cred.user;
  } catch (err) {
    // Popup block hua ya is environment me popup chalta hi nahi
    // (kuch mobile browsers / in-app webviews) — redirect se try karo.
    // Page Google par jayegi aur wapas aane par handleRedirectResult
    // + onAuthStateChanged sambhal lenge.
    if (err.code === "auth/popup-blocked"
        || err.code === "auth/operation-not-supported-in-this-environment") {
      try {
        await signInWithRedirect(auth, provider);
      } catch (err2) {
        throw new Error(await authErrorMessage(err2));
      }
      return null;
    }
    throw new Error(await authErrorMessage(err));
  }
}

// Page load par redirect-login ka result (error ho to toast).
// User entry onAuthStateChanged se hoti hai, ye sirf error dikhata hai.
export async function handleRedirectResult() {
  try {
    await getRedirectResult(auth);
  } catch (err) {
    // User ne khud Google window band ki thi — page khulte hi
    // usi baat ka popup mat dikhao.
    if (["auth/popup-closed-by-user", "auth/cancelled-popup-request",
      "auth/user-cancelled"].includes(err?.code)) return;
    toast(await authErrorMessage(err), true);
  }
}

// ---------- Profile setup (email/Google naye users) ----------

// Logged-in user ke liye profile banao (username + email reservation
// ke saath). Email zaroori hai: email/Google user ka email auth se
// aata hai (screen par prefill, badla nahi ja sakta kyunki wahi uska
// login hai); kabhi auth email na mile to screen par likha email lagega.
export async function completeProfileSetup({ name, username, bio, email }) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  validateNameUsername(name, username);
  const authEmail = isSyntheticEmail(user.email) ? "" : user.email;
  // Aam taur par login wala email hi lagega. Lekin wo email
  // kisi purane account par bandha ho (EMAIL_TAKEN) to user
  // dusra email de sakta hai — warna Google gate par hamesha
  // ke liye atka rehta tha, sirf logout ka rasta bachta tha.
  const given = String(email || "").trim();
  const cleanEmail = validateEmail(
    given && given.toLowerCase() !== (authEmail || "").toLowerCase()
      ? given : (authEmail || given));
  try {
    await createProfileDoc(user.uid, {
      name, username, bio, email: cleanEmail,
      photoURL: user.photoURL || "",
    });
  } catch (err) {
    if (err.message === "USERNAME_TAKEN") throw usernameTakenError(username);
    if (err.message === "EMAIL_TAKEN") {
      const taken = emailTakenError(cleanEmail);
      taken.code = "EMAIL_TAKEN"; // screen email field khol degi
      throw taken;
    }
    throw new Error(friendlyError(err));
  }
  await trySendVerificationEmail(user);
}

// Purana user (profile me email nahi): email jodo. Reservation +
// profile update ek transaction me; username wale account par
// email+password link bhi try hota hai. Return { warning } — warning
// ho to email save ho chuka hai, sirf email-login nahi juda.
export async function addEmailToProfile({ email, password }) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  const authEmail = isSyntheticEmail(user.email) ? "" : user.email;
  const given = String(email || "").trim();
  const cleanEmail = validateEmail(
    given && given.toLowerCase() !== (authEmail || "").toLowerCase()
      ? given : (authEmail || given));
  const emailLower = cleanEmail.toLowerCase();

  let warning = "";
  if (!authEmail) {
    // Username account: email-login ke liye password bhi chahiye.
    const pwError = validateStrongPassword(password, [
      state.profile?.name, state.profile?.username,
      cleanEmail.split("@")[0],
    ]);
    if (pwError) throw new Error(pwError);
    const link = await tryLinkEmailCredential(user, cleanEmail, password);
    warning = link.warning || "";
  }

  const run = (withEmailReservation) => runTransaction(db, async (tx) => {
    if (withEmailReservation) {
      const emailRef = doc(db, "emails", emailLower);
      const emailSnap = await tx.get(emailRef);
      if (emailSnap.exists() && emailSnap.data().uid !== user.uid) {
        throw new Error("EMAIL_TAKEN");
      }
      // Apna hi reservation pehle se ho to chhuo mat — maujooda
      // doc par set "update" hai jo rules sirf admin ko dete hain.
      if (!emailSnap.exists()) {
        tx.set(emailRef, { uid: user.uid, email: cleanEmail, createdAt: serverTimestamp() });
      }
    }
    // Email private state me; public profile se purane email fields
    // scrub (agar the to). Gate private snapshot se khulega.
    tx.set(privateStateRef(user.uid),
      { email: cleanEmail, emailLower, emailAddedAt: serverTimestamp() },
      { merge: true });
    tx.update(doc(db, "users", user.uid), {
      email: deleteField(), emailLower: deleteField(),
      emailAddedAt: deleteField(),
    });
  });
  try {
    await run(true);
  } catch (err) {
    if (err.message === "EMAIL_TAKEN") {
      const taken = emailTakenError(cleanEmail);
      taken.code = "EMAIL_TAKEN";
      throw taken;
    }
    if (err?.code === "permission-denied") {
      // Rules publish se pehle ka samay — purane tareeke se profile
      // me save karo (migration baad me private me le jayegi).
      try {
        await runTransaction(db, async (tx) => {
          tx.update(doc(db, "users", user.uid),
            { email: cleanEmail, emailLower, emailAddedAt: serverTimestamp() });
        });
      } catch (err2) { throw new Error(friendlyError(err2)); }
    } else {
      throw new Error(friendlyError(err));
    }
  }
  await trySendVerificationEmail(user);
  return { warning };
}

// Email badlo (Settings -> Email). Kadam:
//  1) Reauth — password provider ho to password se (username
//     wala synthetic ya asli email, jo chale), warna Google popup.
//  2) Naya email reservation + private state update ek
//     transaction me; public profile se purane email fields scrub.
//     Purana reservation bhi usi transaction me delete hota hai
//     (pehle tx.get se pakka karo ki wo apna hi hai) — warna
//     purana email hamesha ke liye bandha reh jata aur koi aur
//     (ya khud dusre account par) use nahi le pata.
//  3) Verification: auth ka primary email asli ho (email/Google
//     account) to verifyBeforeUpdateEmail naye email par link
//     bhejta hai — link khulte hi auth email badal jayega, tab
//     tak purana email hi login hai. Username account ka primary
//     synthetic hai, use badla to username login tootega; wahan
//     naye email+password credential link try hota hai aur
//     verification email nahi ja sakta (sach warning me).
// Return { email, verificationSent, warning }.
export async function changeEmail({ email, password } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  const cleanEmail = validateEmail(email);
  const emailLower = cleanEmail.toLowerCase();
  // Purana email sirf memory wale profile se mat lo — wo khaali
  // ho to purana reservation orphan reh jata tha. Private
  // state se pakka padho.
  let oldLower = (state.profile?.email || "").toLowerCase();
  if (!oldLower) {
    const priv = await getDoc(privateStateRef(user.uid)).catch(() => null);
    oldLower = (priv?.data()?.emailLower
      || priv?.data()?.email || "").toLowerCase();
  }
  if (emailLower === oldLower) {
    throw new Error(t("Ye wahi email hai jo pehle se laga hai. Naya email likho."));
  }
  // Reservation pehle check karo taaki liya hua email reauth se
  // pehle hi ruk jaye (transaction me phir pakka check hoga).
  const existing = await getDoc(doc(db, "emails", emailLower))
    .catch(() => null);
  if (existing?.exists() && existing.data().uid !== user.uid) {
    throw emailTakenError(cleanEmail);
  }

  // 1) Reauth.
  const providers = user.providerData || [];
  const passwordEmails = providers
    .filter((pr) => pr.providerId === "password" && pr.email)
    .map((pr) => pr.email);
  const hasGoogle = providers.some((pr) => pr.providerId === "google.com");
  try {
    if (passwordEmails.length && password) {
      const synthetic = passwordEmails
        .find((e) => e.toLowerCase().endsWith("@yari.local"));
      const real = passwordEmails
        .find((e) => !e.toLowerCase().endsWith("@yari.local"));
      const candidates = [...new Set([synthetic, real].filter(Boolean))];
      let lastErr = null;
      let done = false;
      for (const candidate of candidates) {
        try {
          await reauthenticateWithCredential(user,
            EmailAuthProvider.credential(candidate, password));
          done = true;
          break;
        } catch (err) {
          lastErr = err;
          if (!["auth/invalid-credential", "auth/wrong-password",
            "auth/user-not-found", "auth/invalid-login-credentials"]
            .includes(err?.code)) break;
        }
      }
      if (!done) throw lastErr || new Error(t("Password likho."));
    } else if (hasGoogle) {
      const provider = new GoogleAuthProvider();
      if (user.email) provider.setCustomParameters({ login_hint: user.email });
      await reauthenticateWithPopup(user, provider);
      if (auth.currentUser?.uid !== user.uid) {
        throw Object.assign(new Error("user-mismatch"),
          { code: "auth/user-mismatch" });
      }
    } else if (passwordEmails.length) {
      throw new Error(t("Password likho."));
    } else {
      throw new Error(t("Is account ka password yahan se badalna mumkin nahi hai — ye account {provider} se bana hai. Usi tareeke se login karo, ya admin se kaho.",
        { provider: providers[0]?.providerId || "Google" }));
    }
  } catch (err) {
    if (err?.code) throw new Error(friendlyError(err));
    throw err;
  }

  // 2) Pehle auth wala hissa pakka karo, reservation baad me.
  // Pehle ulta tha: reservation/profile email badal jata tha,
  // phir verification fail ho jaye (email kisi aur login par
  // hai) to profile naya email dikhata, login purana rehta,
  // aur purana reservation bhi ud chuka hota tha.
  let verificationSent = false;
  let warning = "";
  if (!isSyntheticEmail(user.email)) {
    try {
      await verifyBeforeUpdateEmail(user, cleanEmail);
      verificationSent = true;
    } catch (err) {
      // Kuch bhi badla nahi hai abhi — saaf error do, aadhi
      // haalat nahi banegi.
      if (err?.code === "auth/email-already-in-use"
          || err?.code === "auth/credential-already-in-use") {
        throw emailTakenError(cleanEmail);
      }
      throw new Error(friendlyError(err));
    }
  } else if (password) {
    const link = await tryLinkEmailCredential(user, cleanEmail, password);
    if (!link.linked && link.code === "auth/email-already-in-use") {
      // Naya email kisi aur ke login par hai — kuch mat badlo.
      throw emailTakenError(cleanEmail);
    }
    // Purana email-login pehle se juda ho to naya jud nahi
    // sakta (Firebase ek hi password provider rakhta hai) —
    // profile email badlega, sach warning me jayega.
    if (!link.linked && link.warning) warning = link.warning;
  }

  // 3) Reservation + private state, ek transaction me.
  try {
    await runTransaction(db, async (tx) => {
      const emailRef = doc(db, "emails", emailLower);
      const snap = await tx.get(emailRef);
      if (snap.exists() && snap.data().uid !== user.uid) {
        throw new Error("EMAIL_TAKEN");
      }
      const oldRef = oldLower && oldLower !== emailLower
        ? doc(db, "emails", oldLower) : null;
      const oldSnap = oldRef ? await tx.get(oldRef) : null;
      if (!snap.exists()) {
        tx.set(emailRef,
          { uid: user.uid, email: cleanEmail, createdAt: serverTimestamp() });
      }
      if (oldSnap?.exists() && oldSnap.data().uid === user.uid) {
        tx.delete(oldRef);
      }
      tx.set(privateStateRef(user.uid),
        { email: cleanEmail, emailLower, emailAddedAt: serverTimestamp() },
        { merge: true });
      tx.update(doc(db, "users", user.uid), {
        email: deleteField(), emailLower: deleteField(),
        emailAddedAt: deleteField(),
      });
    });
  } catch (err) {
    if (err.message === "EMAIL_TAKEN") {
      // Verification link ja chuka ho sakta hai — sach batao,
      // use kholne ko mat kaho.
      throw new Error(verificationSent
        ? t("Ye email kisi aur account par hai. Verification link bheja gaya tha — use mat kholo, dusra email try karo.")
        : emailTakenError(cleanEmail).message);
    }
    throw new Error(friendlyError(err));
  }
  if (state.profile) {
    state.profile.email = cleanEmail;
    state.profile.emailLower = emailLower;
  }
  if (isSyntheticEmail(user.email) && !warning) {
    warning = t("Is account ka login username se hai, isliye verification email nahi bheja ja sakta. Aapka email profile me save hai.");
  }
  return { email: cleanEmail, verificationSent, warning };
}

// Live username availability (setup screen par user logged-in hota hai,
// isliye usernames collection padh sakta hai).
export async function isUsernameAvailable(username) {
  const lower = username.trim().toLowerCase();
  if (!USERNAME_RE.test(username.trim())) return false;
  if (isReservedUsername(username)) return false;
  const snap = await getDoc(doc(db, "usernames", lower));
  return !snap.exists();
}

// ---------- Email verification (audit #10) ----------
// Sach: verification email Firebase Auth ke primary email par jata
// hai. Email/Google account par wo asli email hai. Username
// account ka primary email synthetic (username@yari.local) hai aur
// asli email sirf linked credential hai — us par verification
// email SDK se nahi ja sakta, isliye wahan ye applicable nahi hai
// (email profile me save + reservation se unique rehta hai).

export function emailVerificationState(user = auth.currentUser) {
  if (!user || isSyntheticEmail(user.email)) {
    return { applicable: false, verified: false, email: "" };
  }
  return { applicable: true, verified: !!user.emailVerified, email: user.email };
}

export async function sendVerificationEmail() {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  const st = emailVerificationState(user);
  if (!st.applicable) {
    throw new Error(t("Is account ka login username se hai, isliye verification email nahi bheja ja sakta. Aapka email profile me save hai."));
  }
  if (st.verified) return { alreadyVerified: true, email: st.email };
  try {
    await sendEmailVerification(user, {
      url: `${location.origin}${location.pathname}`, handleCodeInApp: false,
    });
  } catch (err) {
    if (err?.code === "auth/too-many-requests") {
      throw new Error(t("Verification email pehle hi bheja ja chuka hai. Inbox/spam check karo, ya kuch der ruk kar phir try karo."));
    }
    throw new Error(friendlyError(err));
  }
  return { sent: true, email: st.email };
}

// Signup/setup par best-effort: fail ho to account banana nahi rukega.
async function trySendVerificationEmail(user) {
  try {
    if (user && !isSyntheticEmail(user.email) && !user.emailVerified) {
      await sendEmailVerification(user, {
      url: `${location.origin}${location.pathname}`, handleCodeInApp: false,
    });
    }
  } catch (_) { /* Settings se dobara bheja ja sakta hai */ }
}

// ---------- Khud account delete (audit #10) ----------
// Pehle reauth (password ya Google), phir apna data saaf, aakhir
// me Firebase Auth account delete. Admin account app se delete
// nahi hoga (owner band ho jane ka khatra) — Console se hoga.
// DM conversation dusre dost ke paas rehti hai (uski chat history
// hai); group se khud nikal jate hain. Dusro ke paas bheje
// messages unki chat me rehte hain — ye sach UI me bhi likha hai.
export async function deleteOwnAccount({ password = "" } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  const uid = user.uid;
  const adminSnap = await getDoc(doc(db, "admins", uid)).catch(() => null);
  if (adminSnap?.exists()) {
    throw new Error(t("Admin account app se delete nahi hoga. Firebase Console se karo."));
  }
  const providers = user.providerData || [];
  const reauth = async () => {
    if (providers.some((pr) => pr.providerId === "google.com") && !password) {
      await reauthenticateWithPopup(user, new GoogleAuthProvider());
      return;
    }
    const pwProvider = providers.find((pr) => pr.providerId === "password");
    if (!pwProvider?.email) {
      await reauthenticateWithPopup(user, new GoogleAuthProvider());
      return;
    }
    if (!password) {
      throw new Error(t("Account delete karne ke liye apna password likho."));
    }
    await reauthenticateWithCredential(user,
      EmailAuthProvider.credential(pwProvider.email, password));
  };
  try { await reauth(); }
  catch (err) {
    if (err?.message?.includes(t("Account delete karne ke liye apna password likho."))) throw err;
    throw new Error(friendlyError(err));
  }

  const warnings = [];
  const deleteQuery = async (q, alsoSubcollection = "") => {
    try {
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        if (alsoSubcollection) {
          const sub = await getDocs(collection(d.ref, alsoSubcollection))
            .catch(() => null);
          if (sub?.docs.length) {
            const b = writeBatch(db);
            sub.docs.slice(0, 450).forEach((x) => b.delete(x.ref));
            await b.commit().catch(() => {});
          }
        }
        await deleteDoc(d.ref).catch(() => warnings.push(d.id));
      }
    } catch (_) { warnings.push("query"); }
  };
  await deleteQuery(query(collection(db, "posts"), where("authorId", "==", uid)), "comments");
  await deleteQuery(query(collection(db, "stories"), where("authorId", "==", uid)));
  await deleteQuery(query(collection(db, "notifications"), where("to", "==", uid)));
  await deleteQuery(query(collection(db, "notifications"), where("actorId", "==", uid)));
  await deleteQuery(query(collection(db, "friendRequests"), where("from", "==", uid)));
  await deleteQuery(query(collection(db, "friendRequests"), where("to", "==", uid)));
  await deleteQuery(query(collection(db, "friendships"),
    where("users", "array-contains", uid)));
  // Groups se niklo; akela member ho to group hi delete.
  try {
    const convs = await getDocs(query(collection(db, "conversations"),
      where("members", "array-contains", uid)));
    for (const d of convs.docs) {
      const conv = d.data();
      if (conv.type !== "group") continue; // DM dost ke paas rahegi
      if ((conv.members || []).length <= 1) {
        await deleteQuery(collection(d.ref, "messages"));
        await deleteDoc(d.ref).catch(() => {});
      } else {
        await updateDoc(d.ref, {
          members: arrayRemove(uid), admins: arrayRemove(uid),
        }).catch(() => warnings.push(d.id));
      }
    }
  } catch (_) { warnings.push("conversations"); }

  // Aakhri batch: devices + reservations + private + profile ek
  // saath (rules reservation/private tabhi hatne dete hain jab
  // profile bhi usi batch me ja raha ho).
  const usernameLower = state.profile?.usernameLower
    || (state.profile?.username || "").toLowerCase();
  let emailLower = (state.profile?.email || "").toLowerCase();
  if (!emailLower) {
    const priv = await getDoc(privateStateRef(uid)).catch(() => null);
    emailLower = priv?.data()?.emailLower || "";
  }
  const batch = writeBatch(db);
  const devices = await getDocs(collection(db, "users", uid, "devices"))
    .catch(() => null);
  devices?.docs.forEach((d) => batch.delete(d.ref));
  batch.delete(doc(db, "verificationRequests", uid));
  if (usernameLower) batch.delete(doc(db, "usernames", usernameLower));
  if (emailLower) batch.delete(doc(db, "emails", emailLower));
  batch.delete(privateStateRef(uid));
  batch.delete(doc(db, "users", uid, "details", "profile"));
  batch.delete(doc(db, "users", uid));
  try {
    await batch.commit();
  } catch (err) {
    throw new Error(friendlyError(err));
  }

  try {
    await deleteUser(user);
  } catch (err) {
    if (err?.code === "auth/requires-recent-login") {
      try {
        await reauth();
        await deleteUser(user);
      } catch (err2) {
        throw new Error(friendlyError(err2));
      }
    } else {
      throw new Error(friendlyError(err));
    }
  }
  return { deleted: true, warnings };
}

// Settings/Profile me lagane ke liye tayyar section: email
// verification status + dobara bhejo, aur account delete.
// Parent: renderAccountSecuritySection(el) bulao.
export function renderAccountSecuritySection(el, { onDeleted } = {}) {
  const st = emailVerificationState();
  const hasPassword = (auth.currentUser?.providerData || [])
    .some((pr) => pr.providerId === "password");
  el.innerHTML = `
    ${st.applicable ? `
    <div class="setting-row">
      <span class="grow"><b>${t("Email verification")}</b><br>
      <span class="muted small">${esc(st.email)} · ${st.verified
        ? t("Verified hai") : t("Abhi verified nahi hai")}</span></span>
      ${st.verified ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-verify-send>${t("Verification email bhejo")}</button>`}
    </div>` : ""}
    <div class="setting-row">
      <span class="grow"><b>${t("Account delete karo")}</b><br>
      <span class="muted small">${t("Profile, posts, stories aur dost hamesha ke liye hat jayenge. Doston ki chat me bheje messages wahan rahenge.")}</span></span>
      <button type="button" class="btn btn-danger btn-sm" data-delete-account>${t("Delete")}</button>
    </div>
    <div data-delete-box hidden>
      ${hasPassword ? `<div class="field">
        <label>${t("Confirm karne ke liye password likho")}</label>
        <input class="input" type="password" data-delete-password autocomplete="current-password" />
      </div>` : ""}
      <button type="button" class="btn btn-danger btn-block" data-delete-confirm>${t("Haan, mera account delete karo")}</button>
    </div>`;
  const verifyBtn = el.querySelector("[data-verify-send]");
  if (verifyBtn) verifyBtn.onclick = async () => {
    verifyBtn.disabled = true;
    try {
      await sendVerificationEmail();
      toast(t("Verification email bhej diya gaya hai. Inbox aur spam folder check karo."));
    } catch (err) { toast(friendlyError(err), true); verifyBtn.disabled = false; }
  };
  const deleteBtn = el.querySelector("[data-delete-account]");
  deleteBtn.onclick = async () => {
    if (!(await confirmModal(t("Account delete karo?"),
      t("Ye wapas nahi aayega. Profile, posts, stories aur dost hamesha ke liye hat jayenge."),
      t("Delete karo")))) return;
    el.querySelector("[data-delete-box]").hidden = false;
    el.querySelector("[data-delete-password]")?.focus();
  };
  el.querySelector("[data-delete-confirm]").onclick = async (e) => {
    e.target.disabled = true;
    try {
      await deleteOwnAccount({
        password: el.querySelector("[data-delete-password]")?.value || "",
      });
      toast(t("Account delete ho gaya."));
      if (onDeleted) onDeleted();
    } catch (err) {
      toast(friendlyError(err), true);
      e.target.disabled = false;
    }
  };
}

// Service worker ka media cache saaf karo (dekhi hui photos) —
// shared device par agla user pehle ki photos offline na dekh
// sake. Jawab ka intezaar zyada se zyada 1.5 second, warna aage
// badho (logout atka nahi rehna chahiye).
async function clearMediaCache() {
  const controller = navigator.serviceWorker?.controller;
  if (!controller) return;
  await new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(resolve, 1500);
    channel.port1.onmessage = () => { clearTimeout(timer); resolve(); };
    try {
      controller.postMessage({ type: "CLEAR_MEDIA_CACHE" }, [channel.port2]);
    } catch (_) { clearTimeout(timer); resolve(); }
  });
}

// Logout par language/theme/settings device par rehte hain (settings.js) —
// dobara login par wahi pasand milegi, reset nahi hogi. Lekin
// chat drafts aur media cache saaf hote hain (dusra account
// login kare to pehle ka aadha likha message/photo na mile).
// Logout ke baad Firestore ka device cache saaf karo taaki
// shared phone par agla user pehle ki chats/profile offline
// na padh sake. Cache saaf karne ke liye Firestore band
// (terminate) karna padta hai, isliye aakhir me page reload
// hota hai — login screen taaza khulegi, language/theme
// (localStorage) waise ke waise rahenge. Ek uid ke liye ek
// hi baar (session flag), reload loop nahi banega.
export async function clearFirestoreCacheAfterLogout(uid) {
  if (!uid || !offlineCacheOn) return;
  try {
    if (sessionStorage.getItem("yari-cache-cleared") === uid) return;
    sessionStorage.setItem("yari-cache-cleared", uid);
  } catch (_) { /* private mode: phir bhi saaf karo */ }
  const clear = (async () => {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  })();
  // 2.5 second se zyada atke to bhi reload karo — aadha band
  // Firestore bina reload ke chalega hi nahi.
  await Promise.race([
    clear.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  location.reload();
}

export async function logout() {
  const uid = state.user?.uid;
  try {
    if (state.user) {
      // Last seen band ho to public profile me mat likho — private
      // state me jayega, dusre users ko dikhega hi nahi.
      if (getSettings().privacy?.showLastSeen === false) {
        await savePrivateState(state.user.uid,
          { lastSeen: serverTimestamp() }, null);
      } else {
        // Logout = turant offline, doston ko online na dikhe.
        await updateDoc(doc(db, "users", state.user.uid),
          { lastSeen: serverTimestamp(), online: false });
      }
      // Device session hatao taaki 3-device slot free ho jaye.
      await removeOwnDeviceSession(state.user.uid);
    }
  } catch (_) { /* ignore */ }
  try {
    const { clearAllDrafts } = await import("./chat.js");
    clearAllDrafts(uid);
  } catch (_) { /* draft saaf na ho to bhi logout rukega nahi */ }
  try { await clearMediaCache(); } catch (_) { /* ignore */ }
  await signOut(auth);
}

// ---------- Screens ----------

const GOOGLE_G = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>`;

function languagePickerHTML() {
  const cur = LANGUAGES.find((l) => l.id === getLanguage());
  return `<button type="button" class="btn btn-ghost btn-block" data-lang-open
      aria-haspopup="listbox" style="margin-bottom:14px">🌐 ${t("Select Language")} · ${cur ? cur.native : "English"}</button>
    <div class="auth-tabs hidden" role="listbox" aria-label="${t("Language")}" data-lang-list style="margin-bottom:14px;flex-wrap:wrap">
    ${LANGUAGES.map((l) => `<button type="button" data-lang="${l.id}" aria-pressed="${getLanguage() === l.id}" class="${getLanguage() === l.id ? "active" : ""}">${l.native}</button>`).join("")}
  </div>`;
}

function bindLanguagePicker(root, redraw) {
  const openBtn = root.querySelector("[data-lang-open]");
  if (openBtn) openBtn.onclick = () =>
    root.querySelector("[data-lang-list]")?.classList.toggle("hidden");
  root.querySelectorAll("[data-lang]").forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.lang === getLanguage()) return;
      try {
        await updateSettings(null, { language: b.dataset.lang });
      } catch (err) {
        toast(friendlyError(err), true);
      }
      redraw();
    };
  });
}

function bindPasswordToggles(root) {
  root.querySelectorAll("[data-pw-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const input = btn.parentElement.querySelector("input");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? t("Chhupao") : t("Dikhao");
    };
  });
}

// Auth screen ki haalat (tab + tareeka + likhe hue fields) module me
// rakho, taaki language badalne par re-render ho to likha hua na ude.
const authUi = { mode: "login", method: "username", values: {} };
// Password fields jaan-bujh kar capture nahi hote — password
// memory/storage me kahin rakha hi nahi jata.
const AUTH_FIELDS = ["f-name", "f-username", "f-email", "f-bio"];

export function renderAuthScreen() {
  const root = $("#auth-screen");

  const captureValues = () => {
    AUTH_FIELDS.forEach((id) => {
      const input = document.getElementById(id);
      if (input && root.contains(input)) authUi.values[id] = input.value;
    });
  };

  const draw = () => {
    captureValues();
    const { mode, method } = authUi;
    const signupMode = mode === "signup";
    root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">YARI</div>
      <p class="auth-sub">${t("Doston ke liye private chat, photo, video, groups aur stories.")}</p>
      ${languagePickerHTML()}
      <div class="auth-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${mode === "login"}" data-mode="login" class="${mode === "login" ? "active" : ""}">${t("Login")}</button>
        <button type="button" role="tab" aria-selected="${signupMode}" data-mode="signup" class="${signupMode ? "active" : ""}">${t("Account banao")}</button>
      </div>
      <div class="auth-tabs" role="tablist" aria-label="${t("Login ka tareeka")}" style="margin-bottom:16px">
        <button type="button" role="tab" aria-selected="${method === "username"}" data-method="username" class="${method === "username" ? "active" : ""}">${t("Username")}</button>
        <button type="button" role="tab" aria-selected="${method === "email"}" data-method="email" class="${method === "email" ? "active" : ""}">${t("Email")}</button>
      </div>
      <div data-error></div>
      <form data-auth-form novalidate>
        ${signupMode && method === "username" ? `
        <div class="field">
          <label for="f-name">${t("Poora naam")}</label>
          <input class="input" id="f-name" autocomplete="name" placeholder="${t("Jaise: Aarav Sharma")}" required />
        </div>` : ""}
        ${method === "username" ? `
        <div class="field">
          <label for="f-username">${t("Username")}</label>
          <input class="input" id="f-username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav_07")}" required />
          ${signupMode ? `<div class="hint">${t("Har username sirf ek hi banda le sakta hai. 3-20 characters, letters/numbers/./_")}</div>` : ""}
        </div>
        ${signupMode ? `
        <div class="field">
          <label for="f-email">${t("Email (zaroori)")}</label>
          <input class="input" id="f-email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav@gmail.com")}" required />
          <div class="hint">${t("Har account ke liye email zaroori hai. Ye aapki profile me save hoga aur isi email + password se bhi login kar sakoge.")}</div>
        </div>` : ""}` : `
        <div class="field">
          <label for="f-email">${t("Email")}</label>
          <input class="input" id="f-email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav@gmail.com")}" required />
        </div>`}
        <div class="field">
          <label for="f-password">${t("Password")}</label>
          <div class="input-wrap">
            <input class="input" id="f-password" type="password"
                   autocomplete="${signupMode ? "new-password" : "current-password"}"
                   placeholder="${t("Apna password")}" enterkeyhint="go" required />
            <button type="button" class="pw-toggle" data-pw-toggle aria-label="${t("Password dikhao ya chhupao")}">${t("Dikhao")}</button>
          </div>
          ${signupMode ? `<div class="hint">${t("Mazboot password rakho — kam se kam 8 characters, letter aur number dono. Aam password (jaise password123) nahi chalega.")}</div>${strengthMeterHTML()}` : ""}
        </div>
        ${signupMode ? `
        <div class="field">
          <label for="f-password2">${t("Password dobara likho")}</label>
          <div class="input-wrap">
            <input class="input" id="f-password2" type="password" autocomplete="new-password" placeholder="${t("Wahi password phir se")}" required />
            <button type="button" class="pw-toggle" data-pw-toggle aria-label="${t("Password dikhao ya chhupao")}">${t("Dikhao")}</button>
          </div>
        </div>` : ""}
        ${signupMode && method === "username" ? `
        <div class="field">
          <label for="f-bio">${t("Bio (optional)")}</label>
          <input class="input" id="f-bio" maxlength="120" placeholder="${t("Ek line apne baare me")}" />
        </div>` : ""}
        ${signupMode && method === "email" ? `
        <p class="muted small" style="line-height:1.55;margin-bottom:14px">${t("Account banne ke baad apna naam aur unique username choose karoge — dost aapko username se hi search karenge.")}</p>` : ""}
        <button class="btn btn-primary btn-block" type="submit" data-submit>
          ${signupMode
            ? (method === "email" ? t("Email se account banao") : t("Account banao aur shuru karo"))
            : t("Login karo")}
        </button>
      </form>
      ${!signupMode ? `
      <div class="auth-link-row"><button type="button" data-forgot aria-expanded="false">${t("Password bhool gaye?")}</button></div>
      <div data-forgot-panel hidden>
        <div class="field">
          <label for="f-reset-email">${t("Account wala email")}</label>
          <input class="input" id="f-reset-email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go"
                 placeholder="${t("Jaise: aarav@gmail.com")}" />
          <div class="hint">${t("Username se login karte ho to bhi reset email account wale email par hi jayega. Email likho, hum reset link bhejenge.")}</div>
        </div>
        <button type="button" class="btn btn-ghost btn-block" data-forgot-send>${t("Reset email bhejo")}</button>
      </div>` : ""}
      <div class="auth-divider">${t("ya")}</div>
      <button type="button" class="google-btn" data-google>${GOOGLE_G} ${t("Google se continue karo")}</button>
      ${installBannerHTML({ dismissible: true })}
      <p class="muted small" style="text-align:center;margin-top:16px;line-height:1.55">
        ${signupMode
          ? t("Account banate hi aap doston ko search karke friend request bhej sakte ho.")
          : method === "username"
            ? t("Naye ho? Upar {x} dabao. Har account ke liye email zaroori hai — password bhool jao to Email tab se reset email bhej sakte ho.", { x: `<b>${t("Account banao")}</b>` })
            : t("Google se account banaya tha? Upar Google se continue karo — password nahi lagega.")}
      </p>
    </div>`;

    bindLanguagePicker(root, () => { captureValues(); draw(); });
    bindInstall(root); // one-click "Install YARI app" (installed ho to banner hi nahi banta)
    root.querySelectorAll("[data-mode]").forEach((b) => {
      b.onclick = () => { captureValues(); authUi.mode = b.dataset.mode; draw(); };
    });
    root.querySelectorAll("[data-method]").forEach((b) => {
      b.onclick = () => { captureValues(); authUi.method = b.dataset.method; draw(); };
    });
    bindPasswordToggles(root);
    if (signupMode) bindStrengthMeter(root, "#f-password");
    AUTH_FIELDS.forEach((id) => {
      const input = document.getElementById(id);
      if (input && authUi.values[id]) input.value = authUi.values[id];
    });

    const errorBox = root.querySelector("[data-error]");
    const showError = (msg) => {
      errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(msg)}</div>`;
      errorBox.scrollIntoView({ behavior: "smooth", block: "center" });
    };

    const forgotBtn = root.querySelector("[data-forgot]");
    if (forgotBtn) forgotBtn.onclick = () => {
      const panel = root.querySelector("[data-forgot-panel]");
      const open = panel.hidden;
      panel.hidden = !open;
      forgotBtn.setAttribute("aria-expanded", String(open));
      if (open) {
        const resetInput = $("#f-reset-email", root);
        const emailInput = $("#f-email", root);
        if (emailInput?.value && !resetInput.value) {
          resetInput.value = emailInput.value;
        }
        resetInput.focus();
      }
    };
    const forgotSend = root.querySelector("[data-forgot-send]");
    if (forgotSend) forgotSend.onclick = async () => {
      errorBox.innerHTML = "";
      forgotSend.disabled = true;
      try {
        await resetPassword($("#f-reset-email", root).value);
        toast(t("Agar is email se account hai, to password reset ka email bhej diya gaya hai. Inbox aur spam folder check karo."));
        root.querySelector("[data-forgot-panel]").hidden = true;
        forgotBtn?.setAttribute("aria-expanded", "false");
      } catch (err) {
        showError(friendlyError(err));
      } finally {
        forgotSend.disabled = false;
      }
    };

    const googleBtn = root.querySelector("[data-google]");
    googleBtn.onclick = async () => {
      errorBox.innerHTML = "";
      googleBtn.disabled = true;
      try {
        await loginWithGoogle();
        authUi.values = {};
        // Naya user ho to profile-setup, purana ho to seedha app —
        // onAuthStateChanged (main.js) sambhalega.
      } catch (err) {
        showError(friendlyError(err));
        googleBtn.disabled = false;
      }
    };

    const form = root.querySelector("[data-auth-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const submit = root.querySelector("[data-submit]");
      const submitLabel = submit.textContent;
      errorBox.innerHTML = "";
      submit.disabled = true;
      submit.textContent = t("Ruko, ho raha hai…");
      try {
        const password = $("#f-password", root).value;
        if (authUi.mode === "signup") {
          const password2 = $("#f-password2", root).value;
          if (password !== password2) throw new Error(t("Dono password ek jaise nahi hain. Dobara check karo."));
          if (authUi.method === "email") {
            await signupWithEmail($("#f-email", root).value, password);
            toast(t("Account ban gaya. Ab naam aur username choose karo."));
          } else {
            const result = await signup({
              name: $("#f-name", root).value,
              username: $("#f-username", root).value,
              email: $("#f-email", root).value,
              password,
              bio: $("#f-bio", root).value,
            });
            toast(result.warning || t("Account ban gaya. YARI me swagat hai!"), !!result.warning);
          }
        } else if (authUi.method === "email") {
          await loginWithEmail($("#f-email", root).value, password);
          toast(t("Login ho gaya. Swagat hai!"));
        } else {
          await login($("#f-username", root).value, password);
          toast(t("Login ho gaya. Swagat hai!"));
        }
        authUi.values = {}; // password memory me mat rakho
        // Baaki ka kaam onAuthStateChanged sambhalega (main.js).
      } catch (err) {
        showError(friendlyError(err));
        submit.disabled = false;
        submit.textContent = submitLabel;
      }
    };
  };
  draw();
}

// Profile-setup screen: email/Google se aaya naya user (auth hai,
// profile doc nahi). Naam + unique username (+ bio) lekar profile
// banata hai; profile doc bante hi main.js app me le jayega.
const setupUi = { values: {} };
const SETUP_FIELDS = ["s-name", "s-username", "s-email", "s-bio"];

export function renderProfileSetup(user) {
  const root = $("#auth-screen");
  const captureValues = () => {
    SETUP_FIELDS.forEach((id) => {
      const input = document.getElementById(id);
      if (input && root.contains(input)) setupUi.values[id] = input.value;
    });
  };

  const draw = () => {
    captureValues();
    const email = isSyntheticEmail(user?.email) ? "" : user.email;
    root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">YARI</div>
      <p class="auth-sub">${t("Bas ek kadam aur — apna naam aur username choose karo.")}</p>
      ${languagePickerHTML()}
      <div data-error></div>
      <form data-setup-form novalidate>
        <div class="field">
          <label for="s-name">${t("Poora naam")}</label>
          <input class="input" id="s-name" autocomplete="name" placeholder="${t("Jaise: Aarav Sharma")}" required />
        </div>
        <div class="field">
          <label for="s-username">${t("Username")}</label>
          <input class="input" id="s-username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav_07")}" required />
          <div class="hint" data-username-hint>${t("Har username sirf ek hi banda le sakta hai. 3-20 characters, letters/numbers/./_")}</div>
        </div>
        <div class="field">
          <label for="s-email">${t("Email (zaroori)")}</label>
          <input class="input" id="s-email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav@gmail.com")}" ${email ? "readonly" : ""} required />
          <div class="hint">${email
            ? t("Ye aapke login wala email hai, profile me save hoga.")
            : t("Har account ke liye email zaroori hai. Ye aapki profile me save hoga.")}</div>
        </div>
        <div class="field">
          <label for="s-bio">${t("Bio (optional)")}</label>
          <input class="input" id="s-bio" maxlength="120" placeholder="${t("Ek line apne baare me")}" />
        </div>
        <button class="btn btn-primary btn-block" type="submit" data-submit>${t("Profile banao aur shuru karo")}</button>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-setup-cancel style="margin-top:10px">${t("Cancel karke logout karo")}</button>
      <p class="muted small" style="text-align:center;margin-top:16px;line-height:1.55">
        ${t("Dost aapko isi username se search karke friend request bhejenge.")}
      </p>
    </div>`;

    bindLanguagePicker(root, () => { captureValues(); draw(); });
    // Pehle se likha hua, warna Google/email se mila naam sujhao.
    const nameInput = $("#s-name", root);
    nameInput.value = setupUi.values["s-name"] || user?.displayName || "";
    const usernameInput = $("#s-username", root);
    usernameInput.value = setupUi.values["s-username"] || "";
    $("#s-email", root).value = email || setupUi.values["s-email"] || "";
    $("#s-bio", root).value = setupUi.values["s-bio"] || "";

    // Live availability check (debounce + purane jawab ignore karo).
    const hint = root.querySelector("[data-username-hint]");
    const defaultHint = hint.textContent;
    let checkToken = 0;
    let debounce = null;
    usernameInput.addEventListener("input", () => {
      const value = usernameInput.value.trim();
      const token = ++checkToken;
      clearTimeout(debounce);
      if (!value) { hint.textContent = defaultHint; return; }
      if (!USERNAME_RE.test(value)) {
        hint.textContent = t("Username 3-20 characters ka ho, sirf letters, numbers, dot (.) ya underscore (_) chalega. Space nahi.");
        return;
      }
      hint.textContent = t("Check ho raha hai…");
      debounce = setTimeout(async () => {
        try {
          const available = await isUsernameAvailable(value);
          if (token !== checkToken) return;
          hint.textContent = available
            ? t("@{username} available hai!", { username: value })
            : t("Username @{username} pehle se liya hua hai. Koi aur username choose karo.", { username: value });
        } catch (_) {
          if (token === checkToken) hint.textContent = defaultHint;
        }
      }, 400);
    });

    root.querySelector("[data-setup-cancel]").onclick = async () => {
      setupUi.values = {};
      try { await signOut(auth); } catch (_) { /* ignore */ }
      // onAuthStateChanged login screen dikha dega.
    };

    const form = root.querySelector("[data-setup-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const errorBox = root.querySelector("[data-error]");
      const submit = root.querySelector("[data-submit]");
      errorBox.innerHTML = "";
      submit.disabled = true;
      submit.textContent = t("Ruko, ho raha hai…");
      try {
        await completeProfileSetup({
          name: nameInput.value,
          username: usernameInput.value,
          email: $("#s-email", root).value,
          bio: $("#s-bio", root).value,
        });
        setupUi.values = {};
        toast(t("Profile ban gaya. YARI me swagat hai!"));
        // Profile doc ka snapshot aate hi main.js app dikha dega.
      } catch (err) {
        if (err?.code === "EMAIL_TAKEN") {
          // Login wala email kisi purane account par bandha hai:
          // field khol do taaki dusra email dekar aage badh sake,
          // gate par atka na rahe.
          const emailInput = $("#s-email", root);
          emailInput.removeAttribute("readonly");
          emailInput.focus();
          emailInput.select();
          errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(t("Ye email kisi purane account par hai. Koi dusra email likho, profile usi se ban jayega."))}</div>`;
        } else {
          errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(friendlyError(err))}</div>`;
        }
        submit.disabled = false;
        submit.textContent = t("Profile banao aur shuru karo");
      }
    };
  };
  draw();
}

// Mandatory email screen: purana user login ho gaya lekin profile me
// email nahi hai. Bina email save kiye app nahi khulta — sirf logout
// ka rasta hai. Email save hote hi profile snapshot main.js ko app
// me le jayega.
const addEmailUi = { values: {} };
const ADD_EMAIL_FIELDS = ["e-email"]; // password capture nahi hota

export function renderAddEmailScreen(user) {
  const root = $("#auth-screen");
  const captureValues = () => {
    ADD_EMAIL_FIELDS.forEach((id) => {
      const input = document.getElementById(id);
      if (input && root.contains(input)) addEmailUi.values[id] = input.value;
    });
  };

  const draw = () => {
    captureValues();
    const authEmail = isSyntheticEmail(user?.email) ? "" : user.email;
    root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">${t("Apna email jodo")}</div>
      <p class="auth-sub">${t("Ab har YARI account ke liye email zaroori hai. Email save karte hi app khul jayega.")}</p>
      ${languagePickerHTML()}
      <div data-error></div>
      <form data-add-email-form novalidate>
        <div class="field">
          <label for="e-email">${t("Email (zaroori)")}</label>
          <input class="input" id="e-email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="${t("Jaise: aarav@gmail.com")}" ${authEmail ? "readonly" : ""} required />
          <div class="hint">${authEmail
            ? t("Ye aapke login wala email hai, profile me save hoga.")
            : t("Ye email aapki profile me save hoga. Ek email sirf ek hi account par reh sakta hai.")}</div>
        </div>
        ${authEmail ? "" : `
        <div class="field">
          <label for="e-password">${t("Email login ka password")}</label>
          <div class="input-wrap">
            <input class="input" id="e-password" type="password" autocomplete="new-password"
                   placeholder="${t("Apna password")}" enterkeyhint="go" required />
            <button type="button" class="pw-toggle" data-pw-toggle aria-label="${t("Password dikhao ya chhupao")}">${t("Dikhao")}</button>
          </div>
          <div class="hint">${t("Isi password se baad me email + password se bhi login kar sakoge. Mazboot password rakho — kam se kam 8 characters, letter aur number dono. Aam password nahi chalega.")}</div>
          ${strengthMeterHTML()}
        </div>`}
        <button class="btn btn-primary btn-block" type="submit" data-submit>${t("Email save karo aur app kholo")}</button>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-add-email-logout style="margin-top:10px">${t("Logout karo")}</button>
      <p class="muted small" style="text-align:center;margin-top:16px;line-height:1.55">
        ${t("Bina email jode app nahi khulega. Ye sab users ke liye zaroori hai — naya account ho ya purana.")}
      </p>
    </div>`;

    bindLanguagePicker(root, () => { captureValues(); draw(); });
    bindPasswordToggles(root);
    bindStrengthMeter(root, "#e-password");
    $("#e-email", root).value = authEmail || addEmailUi.values["e-email"] || "";
    const pw = $("#e-password", root);

    root.querySelector("[data-add-email-logout]").onclick = async () => {
      addEmailUi.values = {};
      try { await signOut(auth); } catch (_) { /* ignore */ }
    };

    const form = root.querySelector("[data-add-email-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const errorBox = root.querySelector("[data-error]");
      const submit = root.querySelector("[data-submit]");
      errorBox.innerHTML = "";
      submit.disabled = true;
      submit.textContent = t("Ruko, ho raha hai…");
      try {
        const result = await addEmailToProfile({
          email: $("#e-email", root).value,
          password: pw ? pw.value : "",
        });
        addEmailUi.values = {};
        toast(result.warning || t("Email save ho gaya. YARI me swagat hai!"), !!result.warning);
        // Profile snapshot me email aate hi main.js app dikha dega.
      } catch (err) {
        if (err?.code === "EMAIL_TAKEN") {
          const emailInput = $("#e-email", root);
          emailInput.removeAttribute("readonly");
          emailInput.focus();
          emailInput.select();
          errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(t("Ye email kisi purane account par hai. Koi dusra email likho, profile usi se ban jayega."))}</div>`;
        } else {
          errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(friendlyError(err))}</div>`;
        }
        submit.disabled = false;
        submit.textContent = t("Email save karo aur app kholo");
      }
    };
  };
  draw();
}

// Mandatory password screen: Google se aaya user jiske paas
// password login nahi hai. Strong password set kiye bina app
// nahi khulta — sirf logout ka rasta hai. Password Firebase
// Auth me link hota hai (hash bankar), app me save nahi hota.
export function renderSetPasswordScreen(user, onDone) {
  const root = $("#auth-screen");
  const draw = () => {
    root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/logo-mark.svg" alt="YARI" />
      <div class="auth-title">${t("Apna password banao")}</div>
      <p class="auth-sub">${t("Tum Google se aaye ho. Suraksha ke liye ek mazboot password bhi banao — phir {email} + password se bhi login kar sakoge. Password band (encrypted hash) bankar sirf Firebase ke paas rehta hai; koi use jaan nahi sakta, admin bhi nahi.",
        { email: user?.email || "" })}</p>
      ${languagePickerHTML()}
      <div data-error></div>
      <form data-set-password-form novalidate>
        <div class="field">
          <label for="g-password">${t("Naya password")}</label>
          <div class="input-wrap">
            <input class="input" id="g-password" type="password" autocomplete="new-password"
                   placeholder="${t("Mazboot password likho")}" enterkeyhint="next" required />
            <button type="button" class="pw-toggle" data-pw-toggle aria-label="${t("Password dikhao ya chhupao")}">${t("Dikhao")}</button>
          </div>
          <div class="hint">${t("Kam se kam 8 characters, letter aur number dono. Aam password (jaise password123) aur apna naam/username/email wala password nahi chalega.")}</div>
          ${strengthMeterHTML()}
        </div>
        <div class="field">
          <label for="g-password2">${t("Password dobara likho")}</label>
          <div class="input-wrap">
            <input class="input" id="g-password2" type="password" autocomplete="new-password"
                   placeholder="${t("Wahi password phir se")}" enterkeyhint="go" required />
            <button type="button" class="pw-toggle" data-pw-toggle aria-label="${t("Password dikhao ya chhupao")}">${t("Dikhao")}</button>
          </div>
        </div>
        <button class="btn btn-primary btn-block" type="submit" data-submit>${t("Password set karo aur app kholo")}</button>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-set-password-logout style="margin-top:10px">${t("Logout karo")}</button>
      <p class="muted small" style="text-align:center;margin-top:16px;line-height:1.55">
        ${t("Bina password banaye app nahi khulega. Ye sab Google users ke liye zaroori hai.")}
      </p>
    </div>`;

    bindLanguagePicker(root, draw);
    bindPasswordToggles(root);
    bindStrengthMeter(root, "#g-password");

    root.querySelector("[data-set-password-logout]").onclick = async () => {
      try { await signOut(auth); } catch (_) { /* ignore */ }
    };

    const form = root.querySelector("[data-set-password-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const errorBox = root.querySelector("[data-error]");
      const submit = root.querySelector("[data-submit]");
      errorBox.innerHTML = "";
      const password = $("#g-password", root).value;
      const password2 = $("#g-password2", root).value;
      if (password !== password2) {
        errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(t("Dono password ek jaise nahi hain. Dobara check karo."))}</div>`;
        return;
      }
      submit.disabled = true;
      submit.textContent = t("Ruko, ho raha hai…");
      try {
        await setPasswordForGoogleUser(password);
        toast(t("Password set ho gaya. Ab Google se bhi aur email + password se bhi login kar sakte ho."));
        if (onDone) onDone();
      } catch (err) {
        errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(friendlyError(err))}</div>`;
        submit.disabled = false;
        submit.textContent = t("Password set karo aur app kholo");
      }
    };
  };
  draw();
}
