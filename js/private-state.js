// YARI — private user state: users/{uid}/private/state
//
// Settings, blocked list, starred messages aur chat prefs pehle
// users/{uid} profile doc me the — aur profile doc har logged-in
// user padh sakta hai (search/photo ke liye), matlab ye sab raw
// data dusre users ko bhi mil sakta tha. Ab ye cheezein private
// subdoc me rehti hain; rules sirf khud ko (aur admin ko) padhne/
// likhne dete hain.
//
// Profile doc me sirf wahi rehta hai jo dusron ko chahiye: naam,
// username, photo/cover, about/bio aur privacy mirror ke 3 fields
// (profileVisibility / showLastSeen / discoverable). Email bhi
// private state me hai (v1.6.1) — public profile doc me nahi, taaki
// koi signed-in user dusre ka email raw doc se na padh sake. Admin
// panel private doc se padhta hai (rules admin ko allow karte hain).
//
// Migration login par khud hoti hai: purane fields private doc me
// copy hokar profile doc se delete ho jate hain. Nayi rules publish
// hone se pehle private write fail ho to purana behaviour chalta
// rehta hai (kuch delete nahi hota) — app kabhi tootta nahi.

import {
  db, doc, getDoc, setDoc, updateDoc, deleteField,
} from "./firebase-init.js";

export const privateStateRef = (uid) =>
  doc(db, "users", uid, "private", "state");

const LEGACY_FIELDS = ["settings", "blocked", "starredMessages", "chatPrefs"];
const LEGACY_EMAIL_FIELDS = ["email", "emailLower", "emailAddedAt"];

function legacyFromProfile(profile) {
  if (!profile) return {};
  const out = {};
  for (const key of LEGACY_FIELDS) {
    if (profile[key] !== undefined) out[key] = profile[key];
  }
  return out;
}

// Purana (profile wala) aur naya (private doc wala) data milao:
// settings me jo updatedAt naya ho wahi, blocked union, starred
// messageId se union, chatPrefs per-chat merge (private jeet-ta hai).
function mergePrivate(legacy, remote) {
  const out = { ...(legacy || {}), ...(remote || {}) };
  const ls = legacy?.settings, rs = remote?.settings;
  if (ls && rs) {
    out.settings = (Number(ls.updatedAt) || 0) > (Number(rs.updatedAt) || 0) ? ls : rs;
  }
  const blocked = [...new Set([...(legacy?.blocked || []), ...(remote?.blocked || [])])];
  if (blocked.length) out.blocked = blocked;
  const starred = new Map();
  for (const s of [...(remote?.starredMessages || []), ...(legacy?.starredMessages || [])]) {
    if (s?.messageId && !starred.has(s.messageId)) starred.set(s.messageId, s);
  }
  if (starred.size) out.starredMessages = [...starred.values()].slice(0, 200);
  const prefs = { ...(legacy?.chatPrefs || {}), ...(remote?.chatPrefs || {}) };
  if (Object.keys(prefs).length) out.chatPrefs = prefs;
  return out;
}

// Login par: private state load karo, purane profile fields migrate
// + scrub karo. Return { data, ok } — ok=false matlab private doc
// abhi nahi likh paya (rules publish pending), legacy data hi use
// karo aur kuch delete mat karo.
export async function loadAndMigratePrivateState(uid, profile) {
  let remote = null;
  try {
    const snap = await getDoc(privateStateRef(uid));
    if (snap.exists()) remote = snap.data();
  } catch (_) { /* rules pending / offline — legacy se chalega */ }
  const data = mergePrivate(legacyFromProfile(profile), remote);
  // Email migration: purani profile me email ho aur private me na
  // ho to private me le jao; private me pehle se ho to wahi sach hai.
  if (!data.email && profile?.email) {
    data.email = profile.email;
    data.emailLower = profile.emailLower || String(profile.email).toLowerCase();
    if (profile.emailAddedAt !== undefined) data.emailAddedAt = profile.emailAddedAt;
  }
  const hasLegacy = LEGACY_FIELDS.some((k) => profile?.[k] !== undefined)
    || LEGACY_EMAIL_FIELDS.some((k) => profile?.[k] !== undefined)
    || profile?.theme !== undefined;
  const scrubLastSeen = profile?.privacy?.showLastSeen === false
    && (profile?.lastSeen !== undefined || profile?.online !== undefined);
  try {
    const clean = Object.fromEntries(
      Object.entries(data).filter(([, v]) => v !== undefined));
    if (Object.keys(clean).length) {
      await setDoc(privateStateRef(uid), clean, { merge: true });
    }
    if (hasLegacy || scrubLastSeen) {
      const scrub = {};
      for (const key of [...LEGACY_FIELDS, ...LEGACY_EMAIL_FIELDS, "theme"]) scrub[key] = deleteField();
      if (scrubLastSeen) {
        scrub.lastSeen = deleteField();
        scrub.online = deleteField();
      }
      await updateDoc(doc(db, "users", uid), scrub);
    }
    return { data, ok: true };
  } catch (_) {
    return { data, ok: false };
  }
}

// Private state me kuch likho. Fail ho (rules pending) to legacy
// profile field me likh do taaki feature chalta rahe; migration
// baad me use private me le jayegi aur scrub kar degi.
export async function savePrivateState(uid, patch, legacyPatch = null) {
  try {
    await setDoc(privateStateRef(uid), patch, { merge: true });
    return true;
  } catch (_) {
    if (legacyPatch) {
      await updateDoc(doc(db, "users", uid), legacyPatch);
    }
    return false;
  }
}
