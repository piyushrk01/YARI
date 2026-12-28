// YARI — signup / login / logout.
// Username + password login: username ko internal email
// (username@yari.local) me badal kar Firebase Auth use hota hai.
// Unique username do jagah se guarantee hota hai:
//   1) Firebase Auth email unique hota hai (lowercase username).
//   2) Firestore usernames/{usernameLower} document transaction me
//      reserve hota hai — dusra koi wahi username nahi le sakta.

import {
  auth, db, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, doc, updateDoc, serverTimestamp, runTransaction,
  deleteUser,
} from "./firebase-init.js";
import { $, esc, toast, friendlyError, state } from "./core.js";

export const USERNAME_RE = /^[a-zA-Z0-9_.]{3,20}$/;
export const usernameToEmail = (username) => `${username.trim().toLowerCase()}@yari.local`;

export async function signup({ name, username, password, bio }) {
  const cleanName = name.trim();
  const cleanUsername = username.trim();
  const lower = cleanUsername.toLowerCase();
  if (cleanName.length < 2) throw new Error("Apna naam likho (kam se kam 2 characters).");
  if (!USERNAME_RE.test(cleanUsername)) {
    throw new Error("Username 3-20 characters ka ho, sirf letters, numbers, dot (.) ya underscore (_) chalega. Space nahi.");
  }
  if (password.length < 6) throw new Error("Password kam se kam 6 characters ka rakho. Usse bada kuch bhi chalega — sirf 4 digit ki pabandi nahi hai.");

  // Note: signup se pehle usernames collection padh nahi sakte (rules sirf
  // logged-in users ko padhne dete hain). Unique hone ki guarantee do jagah
  // se aati hai: Firebase Auth ka unique email (neeche email-already-in-use)
  // aur uske baad transaction me usernames/{lower} reservation.
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(auth, usernameToEmail(cleanUsername), password);
  } catch (err) {
    if (err.code === "auth/email-already-in-use") {
      throw new Error(`Username @${cleanUsername} pehle se liya hua hai. Koi aur username choose karo.`);
    }
    throw new Error(friendlyError(err));
  }

  const uid = cred.user.uid;
  try {
    // Transaction: username reserve + profile banao, dono ek saath.
    // Agar isi pal kisi aur ne wahi username le liya, to ye fail hoga.
    await runTransaction(db, async (tx) => {
      const usernameRef = doc(db, "usernames", lower);
      const snap = await tx.get(usernameRef);
      if (snap.exists()) throw new Error("USERNAME_TAKEN");
      tx.set(usernameRef, { uid, username: cleanUsername, createdAt: serverTimestamp() });
      tx.set(doc(db, "users", uid), {
        uid, name: cleanName, username: cleanUsername, usernameLower: lower,
        bio: (bio || "").trim(), photoURL: "", coverURL: "",
        blocked: [], privacy: { showLastSeen: true, discoverable: true },
        createdAt: serverTimestamp(), lastSeen: serverTimestamp(),
      });
    });
  } catch (err) {
    // Profile nahi bana to auth account bhi hata do, taaki username free rahe.
    try { await deleteUser(cred.user); } catch (_) { /* ignore */ }
    if (err.message === "USERNAME_TAKEN") {
      throw new Error(`Username @${cleanUsername} pehle se liya hua hai. Koi aur username choose karo.`);
    }
    throw new Error(friendlyError(err));
  }
  return cred.user;
}

export async function login(username, password) {
  const clean = username.trim();
  if (!clean || !password) throw new Error("Username aur password dono likho.");
  try {
    const cred = await signInWithEmailAndPassword(auth, usernameToEmail(clean), password);
    return cred.user;
  } catch (err) {
    throw new Error(friendlyError(err));
  }
}

export async function logout() {
  try {
    if (state.user) {
      await updateDoc(doc(db, "users", state.user.uid), { lastSeen: serverTimestamp() });
    }
  } catch (_) { /* ignore */ }
  await signOut(auth);
}

export function renderAuthScreen() {
  const root = $("#auth-screen");
  let mode = "login"; // ya "signup"

  const draw = () => {
    root.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="icons/icon-192.png" alt="YARI" />
      <div class="auth-title">YARI</div>
      <p class="auth-sub">Doston ke liye private chat, photo, video, groups aur stories.</p>
      <div class="auth-tabs" role="tablist">
        <button data-mode="login" class="${mode === "login" ? "active" : ""}">Login</button>
        <button data-mode="signup" class="${mode === "signup" ? "active" : ""}">Account banao</button>
      </div>
      <div data-error></div>
      <form data-auth-form novalidate>
        ${mode === "signup" ? `
        <div class="field">
          <label for="f-name">Poora naam</label>
          <input class="input" id="f-name" autocomplete="name" placeholder="Jaise: Aarav Sharma" required />
        </div>` : ""}
        <div class="field">
          <label for="f-username">Username</label>
          <input class="input" id="f-username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"
                 placeholder="Jaise: aarav_07" required />
          ${mode === "signup" ? `<div class="hint">Har username sirf ek hi banda le sakta hai. 3-20 characters, letters/numbers/./_</div>` : ""}
        </div>
        <div class="field">
          <label for="f-password">Password</label>
          <div class="input-wrap">
            <input class="input" id="f-password" type="password"
                   autocomplete="${mode === "signup" ? "new-password" : "current-password"}"
                   placeholder="Apna password" enterkeyhint="go" required />
            <button type="button" class="pw-toggle" data-pw-toggle>Dikhao</button>
          </div>
          ${mode === "signup" ? `<div class="hint">Kuch bhi password rakh sakte ho — letters, numbers, symbols. Bas kam se kam 6 characters ho (ye Firebase ki shart hai), sirf 4 digit wali pabandi nahi hai.</div>` : ""}
        </div>
        ${mode === "signup" ? `
        <div class="field">
          <label for="f-password2">Password dobara likho</label>
          <div class="input-wrap">
            <input class="input" id="f-password2" type="password" autocomplete="new-password" placeholder="Wahi password phir se" required />
            <button type="button" class="pw-toggle" data-pw-toggle>Dikhao</button>
          </div>
        </div>
        <div class="field">
          <label for="f-bio">Bio (optional)</label>
          <input class="input" id="f-bio" maxlength="120" placeholder="Ek line apne baare me" />
        </div>` : ""}
        <button class="btn btn-primary btn-block" type="submit" data-submit>
          ${mode === "signup" ? "Account banao aur shuru karo" : "Login karo"}
        </button>
      </form>
      <p class="muted small" style="text-align:center;margin-top:16px;line-height:1.55">
        ${mode === "login"
          ? "Naye ho? Upar <b>Account banao</b> dabao. Password bhool gaye ho to app admin se Firebase Console se reset karwana padega — email recovery nahi hai kyunki login username se hota hai."
          : "Account banate hi aap doston ko search karke friend request bhej sakte ho."}
      </p>
    </div>`;

    root.querySelectorAll("[data-mode]").forEach((b) => {
      b.onclick = () => { mode = b.dataset.mode; draw(); };
    });
    root.querySelectorAll("[data-pw-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const input = btn.parentElement.querySelector("input");
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "Chhupao" : "Dikhao";
      };
    });

    const form = root.querySelector("[data-auth-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const errorBox = root.querySelector("[data-error]");
      const submit = root.querySelector("[data-submit]");
      errorBox.innerHTML = "";
      submit.disabled = true;
      submit.textContent = "Ruko, ho raha hai…";
      try {
        const username = $("#f-username", root).value;
        const password = $("#f-password", root).value;
        if (mode === "signup") {
          const password2 = $("#f-password2", root).value;
          if (password !== password2) throw new Error("Dono password ek jaise nahi hain. Dobara check karo.");
          await signup({
            name: $("#f-name", root).value,
            username, password,
            bio: $("#f-bio", root).value,
          });
          toast("Account ban gaya. YARI me swagat hai!");
        } else {
          await login(username, password);
          toast("Login ho gaya. Swagat hai!");
        }
        // Baaki ka kaam onAuthStateChanged sambhalega (main.js).
      } catch (err) {
        errorBox.innerHTML = `<div class="form-error">${esc(err.message)}</div>`;
        submit.disabled = false;
        submit.textContent = mode === "signup" ? "Account banao aur shuru karo" : "Login karo";
      }
    };
  };
  draw();
}
