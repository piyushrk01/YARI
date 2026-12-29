// YARI — @mention, safe rich text (link + mention), suggestions.
//
// Mention ka asal nishan content doc ka `mentions` uid array hai
// (message/post/story/comment). Sirf text me @username likh dena
// kaafi nahi: rules usi array par recipient ki mention privacy
// check karte hain, aur notification bhi asal content se bandha
// hota hai. Jiski privacy mana kare, uska uid array me jata hi
// nahi — text dikhega, par notification/profile-link nahi banega.

import { state, esc, avatarHTML, notify, nameHTML } from "./core.js";
import { t } from "./i18n.js";

export const MENTION_POLICIES = ["everyone", "friends", "none"];
export const normalizeMentionPolicy = (v) =>
  MENTION_POLICIES.includes(v) ? v : "everyone";
export const mentionPolicyOf = (profile) =>
  normalizeMentionPolicy(profile?.privacy?.mentionPolicy);
export function mentionPolicyLabel(policy) {
  return normalizeMentionPolicy(policy) === "friends" ? t("Sirf dost")
    : normalizeMentionPolicy(policy) === "none" ? t("Koi bhi nahi")
    : t("Sab log");
}

const blockedIds = () => new Set(state.profile?.blocked || []);
export function canMentionProfile(profile) {
  const me = state.user?.uid;
  if (!profile?.uid || !me || profile.uid === me) return false;
  if (blockedIds().has(profile.uid)) return false;
  const policy = mentionPolicyOf(profile);
  if (policy === "none") return false;
  if (policy === "friends") return state.friends.has(profile.uid);
  return true;
}

const USERNAME_TOKEN = "[A-Za-z0-9_.]{3,20}";
export function extractMentionUsernames(text) {
  const found = [];
  const re = new RegExp(`(^|[^\\w@])@(${USERNAME_TOKEN})`, "g");
  let m;
  while ((m = re.exec(String(text || "")))) {
    // Sentence ke aakhir wala dot username ka hissa nahi.
    const username = m[2].replace(/\.+$/, "");
    if (username.length >= 3) found.push(username.toLowerCase());
  }
  return [...new Set(found)];
}

function profilesByUsername() {
  const map = new Map();
  for (const p of state.users.values()) {
    const username = (p.usernameLower || p.username || "").toLowerCase();
    if (username) map.set(username, p);
  }
  if (state.profile?.username) {
    map.set(state.profile.username.toLowerCase(),
      { ...state.profile, uid: state.user?.uid });
  }
  return map;
}

// Text se mention uid nikalo. allowedUids diya ho to sirf wahi
// log (chat members / story-post audience) mention honge — jise
// content dikhega hi nahi, use notification bhejna leak hoga.
export function resolveMentions(text, allowedUids = null) {
  const allowed = allowedUids ? new Set(allowedUids) : null;
  const byUsername = profilesByUsername();
  const uids = [];
  for (const username of extractMentionUsernames(text)) {
    const profile = byUsername.get(username);
    if (!profile || !canMentionProfile(profile)) continue;
    if (allowed && !allowed.has(profile.uid)) continue;
    if (!uids.includes(profile.uid)) uids.push(profile.uid);
    if (uids.length >= 5) break;
  }
  return uids;
}

// Mention notification. refId asal content se bandha hai:
// chat:<convId>:<messageId> | post:<postId> |
// story:<storyId> | comment:<postId>:<commentId>
// Rules isi ref se content, author aur mentions array check
// karte hain — nakli mention notification nahi ban sakti.
export async function notifyMentions(uids, kind, refParts, preview) {
  const refId = [kind, ...refParts].join(":");
  const name = state.profile?.name || "Dost";
  const body = `${name} ne aapko mention kiya: ${String(preview || "").slice(0, 100)}`;
  for (const uid of [...new Set(uids || [])]) {
    try { await notify(uid, "mention", "Mention kiya gaya", body, refId); }
    catch (_) { /* content gaya hua hai; notification fail par retry nahi */ }
  }
}

// ---- Safe rich text: link + mention ----
// Pehle token pehchano, baaki sab esc() se. Sirf http(s):// aur
// www. link bante hain (javascript: kabhi nahi), rel noopener
// ke saath. Mention tabhi button banta hai jab username asal
// user se mile AUR (mentions array diya ho to) uska uid usme ho
// ya khud ka username ho — purane content (array nahi) me cached
// user se link ban jata hai.
export function richTextHTML(text, mentions = null) {
  const raw = String(text || "");
  const byUsername = profilesByUsername();
  const mentionSet = Array.isArray(mentions) ? new Set(mentions) : null;
  const re = new RegExp(
    `(?:https?:\\/\\/|www\\.)[^\\s<>"']+|@(${USERNAME_TOKEN})`, "g");
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(raw))) {
    const token = m[0];
    const start = m.index;
    // Email ke beech wala @ mention nahi hai.
    if (token.startsWith("@") && start > 0 && /[\w@]/.test(raw[start - 1])) {
      continue;
    }
    out += esc(raw.slice(last, start));
    if (token.startsWith("@")) {
      const username = m[1].replace(/\.+$/, "");
      const tail = m[1].slice(username.length);
      const profile = username.length >= 3
        ? byUsername.get(username.toLowerCase()) : null;
      const linked = profile && (!mentionSet
        || mentionSet.has(profile.uid)
        || profile.uid === state.user?.uid);
      out += linked
        ? `<button type="button" class="mention-link" data-mention-uid="${esc(profile.uid)}">@${esc(username)}</button>${esc(tail)}`
        : esc(token);
    } else {
      let url = token;
      let tail = "";
      while (url && /[.,!?;:\]]$/.test(url)) {
        tail = url.at(-1) + tail;
        url = url.slice(0, -1);
      }
      while (url.endsWith(")") && !url.includes("(")) {
        tail = ")" + tail;
        url = url.slice(0, -1);
      }
      if (!url || url === "www.") {
        out += esc(token);
      } else {
        const href = url.startsWith("www.") ? `https://${url}` : url;
        out += `<a class="msg-link rich-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>${esc(tail)}`;
      }
    }
    last = start + token.length;
  }
  out += esc(raw.slice(last));
  return out;
}

// Mention tap = profile. Ek hi global delegation: chat bubble,
// post caption, story, comment — sab jagah chalega. Capture
// phase me roko taaki bubble/story ke tap handler pehle na chalein.
let mentionClickBound = false;
export function bindMentionClicks() {
  if (mentionClickBound) return;
  mentionClickBound = true;
  document.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-mention-uid]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const uid = btn.dataset.mentionUid;
    if (uid === state.user?.uid) state.navigate("profile");
    else if (state.openUserProfile) state.openUserProfile(uid);
  }, true);
}

// ---- @ suggestions ----
// Input/textarea par @ likhte hi user list. Dost pehle, phir
// cached users; 2+ akshar par server search bhi (state.searchUsers)
// taaki naya user bhi mile. allowedUids() context ki seema hai
// (chat members / audience); null = sab mention-allowed log.
export function bindMentionInput(input, { allowedUids = null } = {}) {
  if (!input || input.dataset.mentionBound) return;
  input.dataset.mentionBound = "1";
  bindMentionClicks();
  let menu = null;
  let items = [];
  let active = 0;
  let tokenStart = -1;
  let query = "";
  let searchTimer = 0;
  let searchSeq = 0;
  let orphanTimer = 0;

  const close = () => {
    clearInterval(orphanTimer);
    menu?.remove();
    menu = null;
    items = [];
    tokenStart = -1;
    input.removeAttribute("aria-expanded");
  };

  const currentToken = () => {
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    const m = before.match(/(^|[^\w@])@([A-Za-z0-9_.]{0,20})$/);
    if (!m) return null;
    return { start: pos - m[2].length - 1, query: m[2].toLowerCase() };
  };

  const candidates = (remote = []) => {
    const allowed = allowedUids ? new Set(allowedUids() || []) : null;
    const byUid = new Map();
    const add = (p) => {
      if (!p?.uid || byUid.has(p.uid)) return;
      if (!canMentionProfile(p)) return;
      if (allowed && !allowed.has(p.uid)) return;
      const username = (p.usernameLower || p.username || "").toLowerCase();
      if (query && !username.includes(query)
          && !(p.name || "").toLowerCase().includes(query)) return;
      byUid.set(p.uid, p);
    };
    // Dost pehle, phir chat/audience ke log, phir baaki cache.
    [...state.friends].forEach((uid) => add(state.users.get(uid)));
    if (allowed) allowed.forEach((uid) => add(state.users.get(uid)));
    remote.forEach(add);
    [...state.users.values()].forEach(add);
    const rank = (p) => {
      const username = (p.usernameLower || p.username || "").toLowerCase();
      return (state.friends.has(p.uid) ? 0 : 10)
        + (query && username.startsWith(query) ? 0 : 1);
    };
    return [...byUid.values()]
      .sort((a, b) => rank(a) - rank(b)
        || (a.name || "").localeCompare(b.name || ""))
      .slice(0, 8);
  };

  const paint = () => {
    if (!menu) return;
    menu.innerHTML = items.length
      ? items.map((p, i) => `
        <button type="button" class="mention-option${i === active ? " active" : ""}"
          role="option" aria-selected="${i === active}" data-mention-pick="${esc(p.uid)}">
          ${avatarHTML(p, "sm")}
          <span class="grow"><b>${nameHTML(p)}</b><br>
          <span class="muted small">@${esc(p.username || "")}</span></span>
        </button>`).join("")
      : `<div class="mention-empty">${esc(t("Koi user nahi mila"))}</div>`;
    menu.querySelectorAll("[data-mention-pick]").forEach((b, i) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        pick(i);
      });
    });
    position();
  };

  const position = () => {
    if (!menu || !input.isConnected) return;
    const r = input.getBoundingClientRect();
    const width = Math.min(340, Math.max(240, r.width));
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
    // Input ke upar khule (keyboard ke upar rahe); jagah kam ho
    // to neeche.
    const h = menu.offsetHeight || 220;
    menu.style.top = r.top - h - 8 > 8
      ? `${r.top - h - 8}px` : `${r.bottom + 8}px`;
  };

  const open = (remote = []) => {
    items = candidates(remote);
    active = Math.min(active, Math.max(0, items.length - 1));
    if (!menu) {
      menu = document.createElement("div");
      menu.className = "mention-menu";
      menu.setAttribute("role", "listbox");
      menu.setAttribute("aria-label", t("Mention ke liye user choose karo"));
      document.body.appendChild(menu);
      // Feed/modal re-render par input badal jaye to menu
      // anaath na latke.
      clearInterval(orphanTimer);
      orphanTimer = setInterval(() => {
        if (!input.isConnected) close();
      }, 500);
    }
    input.setAttribute("aria-expanded", "true");
    paint();
  };

  const pick = (i) => {
    const profile = items[i];
    if (!profile || tokenStart < 0) { close(); return; }
    const pos = input.selectionStart ?? input.value.length;
    const insert = `@${profile.username} `;
    input.value = input.value.slice(0, tokenStart) + insert
      + input.value.slice(pos);
    const next = tokenStart + insert.length;
    close();
    input.focus();
    try { input.setSelectionRange(next, next); } catch (_) {}
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  input.addEventListener("input", () => {
    const token = currentToken();
    if (!token) { close(); return; }
    tokenStart = token.start;
    query = token.query;
    active = 0;
    open();
    clearTimeout(searchTimer);
    if (query.length >= 2 && state.searchUsers) {
      const seq = ++searchSeq;
      searchTimer = setTimeout(() => {
        state.searchUsers(query).then((remote) => {
          if (seq !== searchSeq || !menu || !input.isConnected) return;
          const again = currentToken();
          if (!again || again.query !== query) return;
          open(remote || []);
        }).catch(() => {});
      }, 250);
    }
  });

  // Capture: Enter/Tab/arrow menu ke liye pehle — chat/comment
  // ka Enter-to-send iske baad hi chalega jab menu band ho.
  input.addEventListener("keydown", (e) => {
    if (!menu) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!items.length) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1)
        + items.length) % items.length;
      paint();
    } else if (e.key === "Enter" || e.key === "Tab") {
      if (!items.length) { close(); return; }
      e.preventDefault();
      e.stopPropagation();
      pick(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }, true);

  input.addEventListener("blur", () => setTimeout(close, 150));
  window.addEventListener("resize", position);
}
