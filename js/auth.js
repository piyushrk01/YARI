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
  signOut, doc, getDoc, updateDoc, serverTimestamp, runTransaction,
  deleteUser, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, sendPasswordResetEmail, fetchSignInMethodsForEmail,
  linkWithCredential, EmailAuthProvider, deleteField,
} from "./firebase-init.js";
import { $, esc, toast, friendlyError, state } from "./core.js";
import { t, LANGUAGES, getLanguage } from "./i18n.js";
import {
  getSettings, updateSettings, settingsForNewProfile, publicPrivacyMirror,
} from "./settings.js";
import { privateStateRef, savePrivateState } from "./private-state.js";
import { removeOwnDeviceSession } from "./devices.js";
import { installBannerHTML, bindInstall } from "./install.js";

export const USERNAME_RE = /^[a-zA-Z0-9_.]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const usernameToEmail = (username) => `${username.trim().toLowerCase()}@yari.local`;
const isSyntheticEmail = (email) => !email || email.endsWith("@yari.local");

function validateNameUsername(name, username) {
  if (name.trim().length < 2) throw new Error(t("Apna naam likho (kam se kam 2 characters)."));
  if (!USERNAME_RE.test(username.trim())) {
    throw new Error(t("Username 3-20 characters ka ho, sirf letters, numbers, dot (.) ya underscore (_) chalega. Space nahi."));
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

// Profile doc + username reservation + email reservation, ek
// transaction me (atomic). Username/email kisi aur ke paas ho to
// "USERNAME_TAKEN" / "EMAIL_TAKEN" throw hota hai.
async function createProfileDoc(uid, { name, username, bio, email, authProvider, photoURL }) {
  const cleanName = name.trim();
  const cleanUsername = username.trim();
  const lower = cleanUsername.toLowerCase();
  const cleanEmail = validateEmail(email);
  const emailLower = cleanEmail.toLowerCase();
  // Profile doc me sirf public cheezein. Settings/blocked/starred/
  // chatPrefs private state me jate hain (dusre users na padh sakein);
  // privacy mirror sirf 3 fields ka hai jo dusron ko chahiye.
  const profile = {
    uid, name: cleanName, username: cleanUsername, usernameLower: lower,
    bio: (bio || "").trim(), about: "", photoURL: photoURL || "", coverURL: "",
    authProvider: authProvider || "username",
    banned: false,
    privacy: publicPrivacyMirror(getSettings().privacy),
    createdAt: serverTimestamp(),
    ...(getSettings().privacy?.showLastSeen === false
      ? {} : { lastSeen: serverTimestamp(), online: true }),
  };
  const privateState = {
    settings: settingsForNewProfile(),
    blocked: [], chatPrefs: {}, starredMessages: [],
    email: cleanEmail, emailLower, emailAddedAt: serverTimestamp(),
  };
  const run = (withEmailReservation, withPrivate = true) =>
    runTransaction(db, async (tx) => {
    const usernameRef = doc(db, "usernames", lower);
    const snap = await tx.get(usernameRef);
    if (snap.exists()) throw new Error("USERNAME_TAKEN");
    if (withEmailReservation) {
      const emailRef = doc(db, "emails", emailLower);
      const emailSnap = await tx.get(emailRef);
      if (emailSnap.exists() && emailSnap.data().uid !== uid) {
        throw new Error("EMAIL_TAKEN");
      }
      tx.set(emailRef, { uid, email: cleanEmail, createdAt: serverTimestamp() });
    }
    tx.set(usernameRef, { uid, username: cleanUsername, createdAt: serverTimestamp() });
    if (withPrivate) {
      tx.set(doc(db, "users", uid), profile);
      tx.set(privateStateRef(uid), privateState);
    } else {
      // Private-state rules publish pending hon to purane tareeke se
      // profile banao — login par migration private me le jayegi.
      tx.set(doc(db, "users", uid), {
        // Purani rules (private-email wali publish se pehle): email
        // profile me rakhna padta hai warna create hi fail hoga.
        // Login migration use private me le jakar scrub kar degi.
        ...profile, ...privateState, email: cleanEmail, emailLower,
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
      return { linked: false, warning: t("Email profile me save ho gaya hai, lekin is email se pehle se ek login account hai, isliye email+password se is account me login nahi hoga. Username se login karte raho, ya admin se kaho.") };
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

// ---------- Tareeka 1: Username + password (purana flow) ----------

export async function signup({ name, username, email, password, bio }) {
  validateNameUsername(name, username);
  const cleanEmail = validateEmail(email);
  if (password.length < 6) throw new Error(t("Password kam se kam 6 characters ka rakho. Usse bada kuch bhi chalega — sirf 4 digit ki pabandi nahi hai."));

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

  // Asli email+password bhi isi account se jod do (email login ke liye).
  const link = await tryLinkEmailCredential(cred.user, cleanEmail, password);
  try {
    await createProfileDoc(cred.user.uid, {
      name, username, bio, email: cleanEmail, authProvider: "username",
    });
  } catch (err) {
    // Profile nahi bana to auth account bhi hata do, taaki username free rahe.
    try { await deleteUser(cred.user); } catch (_) { /* ignore */ }
    if (err.message === "USERNAME_TAKEN") throw usernameTakenError(username);
    if (err.message === "EMAIL_TAKEN") throw emailTakenError(cleanEmail);
    throw new Error(friendlyError(err));
  }
  return { user: cred.user, warning: link.warning || "" };
}

export async function login(username, password) {
  const clean = username.trim();
  if (!clean || !password) throw new Error(t("Username aur password dono likho."));
  try {
    const cred = await signInWithEmailAndPassword(auth, usernameToEmail(clean), password);
    return cred.user;
  } catch (err) {
    throw new Error(friendlyError(err));
  }
}

// ---------- Tareeka 2: Email + password ----------

export async function signupWithEmail(email, password) {
  const clean = email.trim();
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  if (password.length < 6) throw new Error(t("Password kam se kam 6 characters ka rakho. Usse bada kuch bhi chalega — sirf 4 digit ki pabandi nahi hai."));
  try {
    const cred = await createUserWithEmailAndPassword(auth, clean, password);
    return cred.user; // profile-setup screen main.js dikhayega
  } catch (err) {
    throw new Error(await authErrorMessage(err));
  }
}

export async function loginWithEmail(email, password) {
  const clean = email.trim();
  if (!clean || !password) throw new Error(t("Email aur password dono likho."));
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  try {
    const cred = await signInWithEmailAndPassword(auth, clean, password);
    return cred.user;
  } catch (err) {
    if (["auth/invalid-credential", "auth/wrong-password",
         "auth/user-not-found", "auth/invalid-login-credentials"].includes(err?.code)) {
      throw new Error(t("Email ya password galat hai. Dobara check karo."));
    }
    throw new Error(await authErrorMessage(err));
  }
}

export async function resetPassword(email) {
  const clean = email.trim();
  if (!clean) throw new Error(t("Pehle apna email likho, phir password reset dabao."));
  if (!EMAIL_RE.test(clean)) throw new Error(t("Email sahi nahi lag raha. Dobara check karo."));
  try {
    await sendPasswordResetEmail(auth, clean);
  } catch (err) {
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
      await signInWithRedirect(auth, provider);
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
    toast(await authErrorMessage(err), true);
  }
}

// ---------- Profile setup (email/Google naye users) ----------

export function authProviderOf(user) {
  const providerId = user?.providerData?.[0]?.providerId || "";
  if (providerId === "google.com") return "google";
  return isSyntheticEmail(user?.email) ? "username" : "email";
}

// Logged-in user ke liye profile banao (username + email reservation
// ke saath). Email zaroori hai: email/Google user ka email auth se
// aata hai (screen par prefill, badla nahi ja sakta kyunki wahi uska
// login hai); kabhi auth email na mile to screen par likha email lagega.
export async function completeProfileSetup({ name, username, bio, email }) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  validateNameUsername(name, username);
  const authEmail = isSyntheticEmail(user.email) ? "" : user.email;
  const cleanEmail = validateEmail(authEmail || email);
  try {
    await createProfileDoc(user.uid, {
      name, username, bio, email: cleanEmail,
      authProvider: authProviderOf(user),
      photoURL: user.photoURL || "",
    });
  } catch (err) {
    if (err.message === "USERNAME_TAKEN") throw usernameTakenError(username);
    if (err.message === "EMAIL_TAKEN") throw emailTakenError(cleanEmail);
    throw new Error(friendlyError(err));
  }
}

// Purana user (profile me email nahi): email jodo. Reservation +
// profile update ek transaction me; username wale account par
// email+password link bhi try hota hai. Return { warning } — warning
// ho to email save ho chuka hai, sirf email-login nahi juda.
export async function addEmailToProfile({ email, password }) {
  const user = auth.currentUser;
  if (!user) throw new Error(t("Pehle login karo."));
  const authEmail = isSyntheticEmail(user.email) ? "" : user.email;
  const cleanEmail = validateEmail(authEmail || email);
  const emailLower = cleanEmail.toLowerCase();

  let warning = "";
  if (!authEmail) {
    // Username account: email-login ke liye password bhi chahiye.
    if (!password || password.length < 6) {
      throw new Error(t("Email login ke liye password bhi likho (kam se kam 6 characters). Wahi password rakho jo username login ka hai, ya naya rakho."));
    }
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
      tx.set(emailRef, { uid: user.uid, email: cleanEmail, createdAt: serverTimestamp() });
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
    if (err.message === "EMAIL_TAKEN") throw emailTakenError(cleanEmail);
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
  return { warning };
}

// Live username availability (setup screen par user logged-in hota hai,
// isliye usernames collection padh sakta hai).
export async function isUsernameAvailable(username) {
  const lower = username.trim().toLowerCase();
  if (!USERNAME_RE.test(username.trim())) return false;
  const snap = await getDoc(doc(db, "usernames", lower));
  return !snap.exists();
}

// Logout par language/theme/settings device par rehte hain (settings.js) —
// dobara login par wahi pasand milegi, reset nahi hogi.
export async function logout() {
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
  await signOut(auth);
}

// ---------- Screens ----------

const GOOGLE_G = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>`;

function languagePickerHTML() {
  return `<div class="auth-tabs" role="group" aria-label="${t("Language")}" style="margin-bottom:14px">
    ${LANGUAGES.map((l) => `<button type="button" data-lang="${l.id}" aria-pressed="${getLanguage() === l.id}" class="${getLanguage() === l.id ? "active" : ""}">${l.native}</button>`).join("")}
  </div>`;
}

function bindLanguagePicker(root, redraw) {
  root.querySelectorAll("[data-lang]").forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.lang === getLanguage()) return;
      await updateSettings(null, { language: b.dataset.lang });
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
const AUTH_FIELDS = ["f-name", "f-username", "f-email", "f-password", "f-password2", "f-bio"];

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
          ${signupMode ? `<div class="hint">${t("Kuch bhi password rakh sakte ho — letters, numbers, symbols. Bas kam se kam 6 characters ho (ye Firebase ki shart hai), sirf 4 digit wali pabandi nahi hai.")}</div>` : ""}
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
      ${!signupMode && method === "email" ? `
      <div class="auth-link-row"><button type="button" data-forgot>${t("Password bhool gaye?")}</button></div>` : ""}
      <div class="auth-divider">${t("ya")}</div>
      <button type="button" class="google-btn" data-google>${GOOGLE_G} ${t("Google se continue karo")}</button>
      ${installBannerHTML()}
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
    if (forgotBtn) forgotBtn.onclick = async () => {
      errorBox.innerHTML = "";
      forgotBtn.disabled = true;
      try {
        await resetPassword($("#f-email", root).value);
        toast(t("Agar is email se account hai, to password reset ka email bhej diya gaya hai. Inbox aur spam folder check karo."));
      } catch (err) {
        showError(err.message);
      } finally {
        forgotBtn.disabled = false;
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
        showError(err.message);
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
        showError(err.message);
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
        errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(err.message)}</div>`;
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
const ADD_EMAIL_FIELDS = ["e-email", "e-password"];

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
          <div class="hint">${t("Isi password se baad me email + password se bhi login kar sakoge. Wahi password rakho jo username login ka hai, ya naya rakho (kam se kam 6 characters).")}</div>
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
    $("#e-email", root).value = authEmail || addEmailUi.values["e-email"] || "";
    const pw = $("#e-password", root);
    if (pw) pw.value = addEmailUi.values["e-password"] || "";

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
        errorBox.innerHTML = `<div class="form-error" role="alert" aria-live="assertive">${esc(err.message)}</div>`;
        submit.disabled = false;
        submit.textContent = t("Email save karo aur app kholo");
      }
    };
  };
  draw();
}
