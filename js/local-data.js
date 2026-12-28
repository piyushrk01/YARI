// YARI — device par save data (local-first) ke tools:
//   1) Is device par kitni jagah use ho rahi hai (andaza)
//   2) "Mera data download karo" — apni profile + apne messages/posts
//      ki JSON file
//   3) "Device se local data saaf karo" — is phone/browser se cache,
//      drafts aur login hata do (account aur chats server par rehte
//      hain, dobara login par wapas sync ho jayenge)

import {
  auth, db, collection, query, where, getDocs, limit,
  terminate, clearIndexedDbPersistence, signOut, offlineCacheOn,
} from "./firebase-init.js";
import {
  state, fmtSize, toast, confirmModal, openModal, friendlyError, toMillis,
} from "./core.js";
import { t } from "./i18n.js";
import { getSettings } from "./settings.js";
import { removeOwnDeviceSession } from "./devices.js";
import { clearLocalImages } from "./appearance.js";

export { offlineCacheOn };

// Browser se poochho is site ka data is device par kitna hai.
// Ye andaza hai (chat cache + photo cache + app files sab milakar).
export async function localUsageText() {
  try {
    if (!navigator.storage?.estimate) return t("Is browser me naapna possible nahi hai.");
    const { usage, quota } = await navigator.storage.estimate();
    if (!usage) return t("Abhi is device par lagbhag kuch save nahi hai.");
    return quota
      ? t("Lagbhag {size} is device par save hai (browser kul {quota} tak de sakta hai).",
          { size: fmtSize(usage), quota: fmtSize(quota) })
      : t("Lagbhag {size} is device par save hai.", { size: fmtSize(usage) });
  } catch (_) {
    return t("Is browser me naapna possible nahi hai.");
  }
}

// Firestore Timestamp waghera ko JSON-friendly banao.
function plain(value) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value?.toMillis === "function") {
    return new Date(value.toMillis()).toISOString();
  }
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = plain(v);
    }
    return out;
  }
  return value;
}

const byOldest = (a, b) => toMillis(a.createdAt) - toMillis(b.createdAt);

// Apna data JSON file me download karo. Sirf APNA data: profile,
// mere bheje messages, meri posts aur stories. Photo/video ki files
// file me nahi aati, unke links aate hain.
export async function downloadMyData() {
  const uid = state.user?.uid;
  if (!uid) throw new Error(t("Pehle login karo."));
  const fetchMine = async (q) => {
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOldest);
  };

  const [posts, allStories] = await Promise.all([
    fetchMine(query(collection(db, "posts"), where("authorId", "==", uid), limit(500))),
    fetchMine(query(collection(db, "stories"), where("authorId", "==", uid), limit(500))),
  ]);

  // 24 ghante purani story export me bhi nahi (wo delete ho
  // chuki / ho rahi hai — database se sweep use hata deta hai).
  const stories = allStories.filter((st) => {
    const exp = toMillis(st.expiresAt) || (toMillis(st.createdAt) + 24 * 3600 * 1000);
    return !exp || exp > Date.now();
  });

  // Har chat/group me mere bheje hue messages.
  const myMessages = [];
  for (const conv of state.conversations) {
    try {
      const msgs = await fetchMine(query(
        collection(db, "conversations", conv.id, "messages"),
        where("senderId", "==", uid), limit(1000)));
      for (const m of msgs) {
        myMessages.push({
          chat: conv.type === "group" ? (conv.name || t("Group")) : t("Private chat"),
          chatId: conv.id,
          ...m,
        });
      }
    } catch (e) {
      console.warn("Ek chat ke messages export nahi hue:", conv.id, e);
    }
  }
  myMessages.sort(byOldest);

  const data = {
    app: "YARI",
    exportDate: new Date().toISOString(),
    note: t("Ye aapka apna YARI data hai. Photo/video/voice/file ki asal files isme nahi hain — unke original-quality links (mediaUrl) aur naam (fileName) hain, link kholne par original file download ho jayegi. Starred messages aur chat pasand (pin/archive) profile ke andar hain, aur language/theme/settings alag se settings me hain."),
    settings: plain(getSettings()),
    profile: plain(state.profile),
    dostonKeUid: [...state.friends],
    mereMessages: plain(myMessages),
    meriPosts: plain(posts),
    meriStories: plain(stories),
  };

  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const date = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `yari-mera-data-${state.profile?.username || "user"}-${date}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return {
    messages: myMessages.length, posts: posts.length, stories: stories.length,
  };
}

// Is device se YARI ka local data saaf karo aur logout karo.
// Server par account/chats delete NAHI hote — dobara login karne par
// sab wapas is device par sync ho jayega.
export async function clearDeviceData() {
  const ok = await confirmModal(
    t("Device se local data saaf karun?"),
    t("Is phone/browser se YARI ka save data (chat cache, dekhi hui photos, adhoore likhe drafts) hat jayega aur aap logout ho jaoge. Ghabrao mat: aapka account aur saari chats server par surakshit rahengi — dobara login karte hi sab wapas aa jayega. Aapki language aur theme pasand is device par bani rahegi, wo saaf nahi hogi. Dhyaan do: agar koi message abhi tak internet na hone se bheja hi nahi gaya tha (queue me tha), to wo is device se hat jayega."),
    t("Haan, saaf karo"));
  if (!ok) return false;

  let persistenceCleared = true;
  try {
    // Device session hatao (slot free), phir logout, phir Firestore
    // band karke uska IndexedDB cache saaf.
    if (state.user) await removeOwnDeviceSession(state.user.uid);
    try { await signOut(auth); } catch (_) { /* pehle se logout ho sakta hai */ }
    try { await terminate(db); } catch (_) { /* ignore */ }
    await clearIndexedDbPersistence(db);
  } catch (err) {
    // Aksar wajah: YARI dusri tab me bhi khula hai.
    persistenceCleared = false;
    console.warn("Firestore cache saaf nahi hua:", err);
  }

  // Service worker caches (app files + dekhi hui photos).
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("yari-"))
        .map((k) => caches.delete(k)));
    }
  } catch (_) { /* ignore */ }

  // Device-only gallery photos (wallpaper/profile/cover) bhi hatao.
  await clearLocalImages();

  // Drafts waghera saaf karo, lekin language/theme/settings pasand aur
  // band kiye hue announcements is device par rakho — user ki pasand
  // kabhi reset nahi hoti.
  const KEEP_KEYS = new Set([
    "yari-settings", "yari-language", "yari-theme", "yari-font", "yari-ann-dismissed",
  ]);
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith("yari-") && !KEEP_KEYS.has(k))
      .forEach((k) => localStorage.removeItem(k));
  } catch (_) { /* ignore */ }
  try {
    Object.keys(sessionStorage).filter((k) => k.startsWith("yari-"))
      .forEach((k) => sessionStorage.removeItem(k));
  } catch (_) { /* ignore */ }

  // Bache hue Firebase IndexedDB databases bhi hata do (agar browser
  // list karne de). Login token bhi isi me hota hai.
  try {
    if (indexedDB.databases) {
      const dbs = await indexedDB.databases();
      await Promise.all((dbs || [])
        .filter((d) => d.name && /firebase|firestore/i.test(d.name))
        .map((d) => new Promise((resolve) => {
          const req = indexedDB.deleteDatabase(d.name);
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        })));
    }
  } catch (_) { /* ignore */ }

  const { root } = openModal(`
    <div class="modal-title">${t("Local data saaf ho gaya")}</div>
    <p style="line-height:1.65;margin-bottom:14px">
      ${t("Is device se YARI ka save data hat gaya hai aur aap logout ho gaye ho. Aapki language aur theme pasand is device par bani hui hai.")}
      ${persistenceCleared ? "" : `<br><b>${t("Note:")}</b> ${t("chat cache poori tarah saaf nahi ho paya — shayad YARI dusri tab me khula hai. Saari tabs band karke ek baar phir try karna.")}`}
      <br>${t("Account aur chats server par hain — dobara login karne par sab wapas sync ho jayega.")}
    </p>
    <button class="btn btn-primary btn-block" data-reload>${t("Samajh gaya")}</button>`);
  root.querySelector("[data-reload]").onclick = () => location.reload();
  return true;
}

// Profile settings ke button handlers ke liye chhote wrapper.
export async function handleDownloadMyData(btn) {
  const original = btn.innerHTML;
  btn.disabled = true;
  try {
    const counts = await downloadMyData();
    toast(t("Data download ho gaya — {messages} messages, {posts} posts, {stories} stories.", counts));
  } catch (err) {
    toast(friendlyError(err), true);
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}
