// YARI — bio me dusre social media ke links.
// User Edit Profile me platform ka naam + link deta hai (max 5);
// save par har link ke saath platform ka chhota icon auto lag
// jata hai. Link ke domain se platform khud pehchana jata hai
// (instagram.com -> Instagram), naam match na ho tab bhi.
// Icons khud ke simple inline SVG hain — kisi brand ka official
// logo copy nahi, pehchanne layak simple glyph/letter-badge.

import { esc } from "./core.js";
import { t } from "./i18n.js";

export const MAX_SOCIAL_LINKS = 5;

// glyph: 24x24 viewBox me simple path/shape (currentColor).
// color: badge ka rang (platform jaisa).
export const SOCIAL_PLATFORMS = [
  { id: "instagram", label: "Instagram", color: "#e1306c",
    domains: ["instagram.com"],
    glyph: '<rect x="3.5" y="3.5" width="17" height="17" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.2" cy="6.8" r="1.4"/>' },
  { id: "github", label: "GitHub", color: "#24292f",
    domains: ["github.com"],
    glyph: '<path d="M12 3a9 9 0 0 0-2.8 17.5c.4.1.6-.2.6-.4v-1.5c-2.5.5-3-1.2-3-1.2-.4-1-1-1.3-1-1.3-.8-.6.1-.6.1-.6.9.1 1.4.9 1.4.9.8 1.4 2.1 1 2.6.8.1-.6.3-1 .6-1.3-2-.2-4.1-1-4.1-4.5 0-1 .4-1.8.9-2.5-.1-.2-.4-1.1.1-2.4 0 0 .8-.2 2.5.9a8.6 8.6 0 0 1 4.6 0c1.7-1.1 2.5-.9 2.5-.9.5 1.3.2 2.2.1 2.4.6.7.9 1.5.9 2.5 0 3.5-2.1 4.3-4.1 4.5.3.3.6.9.6 1.7v2.6c0 .2.2.5.6.4A9 9 0 0 0 12 3Z"/>' },
  { id: "facebook", label: "Facebook", color: "#1877f2",
    domains: ["facebook.com", "fb.com", "fb.me"],
    glyph: '<path d="M14.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H9.5v3H12v7h2.5Z"/>' },
  { id: "youtube", label: "YouTube", color: "#ff0000",
    domains: ["youtube.com", "youtu.be"],
    glyph: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10.2 9.3v5.4L15 12Z" fill="var(--social-bg)"/>' },
  { id: "x", label: "X (Twitter)", color: "#000000",
    domains: ["x.com", "twitter.com"],
    glyph: '<path d="M4 3.5h3.7l4.1 5.6 4.8-5.6h2.6l-6.1 7.1 6.4 8.9h-3.7l-4.5-6.2-5.3 6.2H3.4l6.6-7.7Z"/>' },
  { id: "linkedin", label: "LinkedIn", color: "#0a66c2",
    domains: ["linkedin.com"],
    glyph: '<path d="M6.5 10.2V17.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><circle cx="6.5" cy="6.6" r="1.7"/><path d="M11 17.5v-7.3m0 3.6c0-1.7 1.1-2.8 2.6-2.8s2.9 1.1 2.9 3v4.5" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round"/>' },
  { id: "telegram", label: "Telegram", color: "#229ed9",
    domains: ["t.me", "telegram.me", "telegram.org"],
    glyph: '<path d="M21 4.5 3.6 11.2c-.8.3-.8 1.4.1 1.7l4.4 1.4 1.7 5.2c.3.8 1.3 1 1.9.3l2.4-2.3 4.4 3.2c.7.5 1.7.1 1.9-.7l2.4-13.6c.2-1-.8-1.7-1.8-1.9Z"/>' },
  { id: "whatsapp", label: "WhatsApp", color: "#25d366",
    domains: ["wa.me", "whatsapp.com", "chat.whatsapp.com"],
    glyph: '<path d="M12 3.5a8.5 8.5 0 0 0-7.3 12.8L3.5 20.5l4.3-1.1A8.5 8.5 0 1 0 12 3.5Zm4.2 11.9c-.2.5-1 1-1.4 1-.4.1-.8.2-2.7-.6-2.3-.9-3.7-3.2-3.9-3.4-.1-.2-.9-1.2-.9-2.3s.6-1.6.8-1.8c.2-.2.5-.3.6-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.4 2.4 1.5.3.1.5.1.6-.1l1-1.2c.2-.3.4-.2.7-.1l2.1 1c.3.2.5.3.6.4 0 .1 0 .6-.2 1Z"/>' },
  { id: "snapchat", label: "Snapchat", color: "#b8a600",
    domains: ["snapchat.com"],
    glyph: '<path d="M12 3.5c2.9 0 4.8 2.1 4.8 5v2.2l1.6.7c.5.2.6 1 .1 1.3l-1.2.8c.3.8 1.2 1.5 2.7 1.8.5.1.6.8.1 1-1.2.5-2.5.6-3.7.3-.6-.2-1.1-.3-1.7-.3h-1.4c-.6 0-1.1.1-1.7.3-1.2.3-2.5.2-3.7-.3-.5-.2-.4-.9.1-1 1.5-.3 2.4-1 2.7-1.8l-1.2-.8c-.5-.3-.4-1.1.1-1.3l1.6-.7V8.5c0-2.9 1.9-5 4.8-5Z"/>' },
  { id: "spotify", label: "Spotify", color: "#1db954",
    domains: ["spotify.com", "open.spotify.com"],
    glyph: '<circle cx="12" cy="12" r="9"/><path d="M8 9.6c2.7-.8 5.6-.6 8 .7M8.3 12.4c2.2-.6 4.5-.4 6.4.7M8.6 15c1.8-.5 3.6-.3 5.1.6" stroke="var(--social-bg)" stroke-width="1.7" fill="none" stroke-linecap="round"/>' },
  { id: "website", label: "Website", color: "#6b7280",
    domains: [],
    glyph: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z" fill="none" stroke="currentColor" stroke-width="2"/>' },
];

const BY_ID = new Map(SOCIAL_PLATFORMS.map((p) => [p.id, p]));

export function platformById(id) {
  return BY_ID.get(String(id || "").toLowerCase()) || BY_ID.get("website");
}

// Naam (user ne type/choose kiya) se platform id; na mile to null.
export function platformIdFromName(name) {
  const n = String(name || "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (!n) return null;
  const aliases = {
    ig: "instagram", insta: "instagram", fb: "facebook", yt: "youtube",
    twitter: "x", x: "x", tg: "telegram", wa: "whatsapp",
    linkedin: "linkedin", in: "linkedin", spotify: "spotify",
    youtube: "youtube", github: "github", gh: "github",
    snap: "snapchat", web: "website", site: "website", link: "website",
  };
  if (aliases[n]) return aliases[n];
  const hit = SOCIAL_PLATFORMS.find(
    (p) => p.id === n || p.label.toLowerCase().replace(/[^a-z]/g, "") === n);
  return hit ? hit.id : null;
}

// Link ke domain se platform pehchano; na mile to "website".
export function detectPlatformFromUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    for (const p of SOCIAL_PLATFORMS) {
      if (p.domains.some((d) => host === d || host.endsWith("." + d))) return p.id;
    }
  } catch (_) { /* galat URL */ }
  return "website";
}

// Link saaf karo: https:// auto jodo, dangerous scheme block.
// Sahi ho to { url } warna { error } (Hinglish key, t() se jayegi).
export function cleanSocialUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) return { error: "Link khaali hai." };
  if (/^(javascript|data|vbscript|file|blob):/i.test(value)) {
    return { error: "Ye link allowed nahi hai — sahi https:// wala link do." };
  }
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  let parsed;
  try { parsed = new URL(value); } catch (_) {
    return { error: "Link sahi nahi lag raha — jaise instagram.com/username likho." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { error: "Ye link allowed nahi hai — sahi https:// wala link do." };
  }
  if (!parsed.hostname.includes(".") || parsed.hostname.startsWith(".")) {
    return { error: "Link sahi nahi lag raha — jaise instagram.com/username likho." };
  }
  if (parsed.username || parsed.password) {
    return { error: "Link me password jaisi cheez mat dalo." };
  }
  parsed.protocol = "https:";
  return { url: parsed.toString() };
}

// Profile doc se aaye links ko safe/normalize karo (purane user
// bina field ke crash na hon, galat entry chup-chaap hat jaye).
export function normalizeSocialLinks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const cleaned = cleanSocialUrl(item.url);
    if (cleaned.error) continue;
    // Domain se pehchan pakki hai; naam wala platform tab jab
    // domain generic ho (website) aur naam kuch aur bataye.
    const detected = detectPlatformFromUrl(cleaned.url);
    const named = platformIdFromName(item.platform);
    const platform = detected !== "website" ? detected : (named || "website");
    if (out.some((l) => l.url === cleaned.url)) continue;
    out.push({ platform, url: cleaned.url });
    if (out.length >= MAX_SOCIAL_LINKS) break;
  }
  return out;
}

// Link se handle/username nikaalo jahan possible (@username).
export function socialHandle(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const first = decodeURIComponent(parts[0] || "");
    if (!first || /^(p|reel|reels|watch|shorts|channel|user|in|company|add)$/i.test(first)) {
      return "";
    }
    return first.startsWith("@") ? first : "@" + first;
  } catch (_) { return ""; }
}

export function socialIconHTML(platformId, size = 18) {
  const p = platformById(platformId);
  // --social-bg: glyph ke andar ke cutout (YouTube ka play
  // triangle, Spotify ki lehrein) badge ke rang ke hote hain.
  // Pehle wo safed the aur upar wala aakar bhi safed — poora
  // icon khaali safed gola dikhta tha.
  return `<span class="social-icon" style="background:${p.color};--social-bg:${p.color}" aria-hidden="true"><svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" focusable="false">${p.glyph}</svg></span>`;
}

// Profile par social icons ki row: icon + handle, tap par naya tab.
export function socialLinksHTML(profile) {
  const links = normalizeSocialLinks(profile?.socialLinks);
  if (!links.length) return "";
  return `<div class="social-links">${links.map((link) => {
    const p = platformById(link.platform);
    const handle = socialHandle(link.url);
    return `<a class="social-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer"
      aria-label="${esc(t("{platform} par follow karo", { platform: p.label }))}"
      title="${esc(p.label)}">${socialIconHTML(link.platform)}<span>${esc(handle || p.label)}</span></a>`;
  }).join("")}</div>`;
}
