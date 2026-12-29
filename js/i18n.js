// YARI — language system (English default, Hindi, Hinglish,
// Maithili, Bhojpuri, Russian — kul 6 language).
//
// Kaise kaam karta hai:
//  - Code me har user-visible string Hinglish me likhi hai aur t("...")
//    se guzarti hai. Wahi Hinglish string translation ki KEY hai.
//  - English / Hindi dictionary me usi key ka anuvaad milta hai;
//    Hinglish me key khud hi dikhti hai (fallback).
//  - Default language ENGLISH hai. User Settings ya login screen se
//    badal sakta hai; choice device par (localStorage) aur account
//    me (users/{uid}/private/state, js/settings.js) dono jagah save hoti
//    hai, isliye logout/login ke baad bhi wahi language rehti hai.
//  - {name} jaise placeholders t(key, { name }) se bharte hain.

export const LANGUAGES = [
  { id: "en", label: "English", native: "English", locale: "en-IN", htmlLang: "en" },
  { id: "hi", label: "Hindi", native: "हिन्दी", locale: "hi-IN", htmlLang: "hi" },
  { id: "hinglish", label: "Hinglish", native: "Hinglish", locale: "en-IN", htmlLang: "hi-Latn" },
  { id: "mai", label: "Maithili", native: "मैथिली", locale: "mai-IN", htmlLang: "mai" },
  { id: "bho", label: "Bhojpuri", native: "भोजपुरी", locale: "bho-IN", htmlLang: "bho" },
  { id: "ru", label: "Russian", native: "Русский", locale: "ru-RU", htmlLang: "ru" },
];

const IDS = new Set(LANGUAGES.map((l) => l.id));
export const normalizeLanguage = (v) => (IDS.has(v) ? v : "en");

let current = "en";
try {
  const saved = localStorage.getItem("yari-language");
  if (saved) current = normalizeLanguage(saved);
  else {
    // Pehli baar: phone ki system language, na mile to English.
    const sys = (navigator.languages?.[0] || navigator.language || "en")
      .toLowerCase().split("-")[0];
    current = normalizeLanguage(sys);
  }
} catch (_) { /* private mode — English default */ }

const listeners = new Set();
export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getLanguage() { return current; }

export function languageLocale() {
  return LANGUAGES.find((l) => l.id === current)?.locale || "en-IN";
}

// Language lagao (device par yaad bhi rakho). Account me save karna
// settings.js ka kaam hai. Re-render listeners ke through hota hai.
// Dictionary lazy-load (v1.6.1 startup): EN/HI alag files me hain,
// sirf chuni hui language ki file aati hai. Hinglish ko dictionary
// chahiye hi nahi (key khud text hai). Load hone tak t() Hinglish
// key deta hai — splash par kuch galat nahi dikhta, app start par
// loadLanguage() await hota hai.
const DICTS = { en: null, hi: null, mai: null, bho: null, ru: null };
const dictLoading = {};
export function loadLanguage(id = current) {
  const lang = normalizeLanguage(id);
  if (lang === "hinglish" || DICTS[lang]) return Promise.resolve(true);
  if (!dictLoading[lang]) {
    dictLoading[lang] = import(`./i18n-${lang}.js`)
      .then((m) => { DICTS[lang] = m.default; return true; })
      .catch(() => { dictLoading[lang] = null; return false; });
  }
  return dictLoading[lang];
}

// Dictionary sach me aa gayi hai ya nahi — language badalne wala
// UI isse dekh kar toast/refresh karega, warna aadhi screen nayi
// language me aur toast Hinglish me (mixing) dikhta tha.
export const isLanguageLoaded = (id = current) => {
  const lang = normalizeLanguage(id);
  return lang === "hinglish" || !!DICTS[lang];
};

// Non-English dictionary shell precache me nahi hai (SW runtime
// cache me padti hai) — pehli baar offline hon to load fail
// hokar Hinglish fallback dikhega. Internet wapas aate hi bina
// refresh ke dictionary laakar screen sahi language me kar do.
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    if (current === "hinglish" || DICTS[current]) return;
    loadLanguage(current).then(() => {
      if (!DICTS[current]) return;
      document.title = t("YARI — Doston ke liye private app");
      listeners.forEach((fn) => { try { fn(current); } catch (_) { /* ignore */ } });
    });
  });
}

export function applyLanguage(id) {
  const next = normalizeLanguage(id);
  const changed = next !== current;
  current = next;
  try { localStorage.setItem("yari-language", next); } catch (_) { /* ignore */ }
  const meta = LANGUAGES.find((l) => l.id === next);
  document.documentElement.lang = meta?.htmlLang || "en";
  document.title = t("YARI — Doston ke liye private app");
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", t("YARI: doston ke liye private chat, photo, video, groups, feed aur stories."));
  const notify = () => {
    // Tez-tez language badli ho to purani dictionary ke load par
    // purani language ka notify na jaye — ab wali hi sach hai.
    if (current !== next) return;
    document.title = t("YARI — Doston ke liye private app");
    const descEl = document.querySelector('meta[name="description"]');
    if (descEl) descEl.setAttribute("content", t("YARI: doston ke liye private chat, photo, video, groups, feed aur stories."));
    if (changed) listeners.forEach((fn) => { try { fn(next); } catch (_) { /* ignore */ } });
  };
  if (DICTS[next] || next === "hinglish") notify();
  else loadLanguage(next).then(notify);
  return next;
}

// Anuvaad: key = Hinglish string. English/Hindi me dictionary dekho,
// na mile to key khud (taaki UI kabhi khaali na dikhe).
export function t(key, params) {
  let text = key;
  if (current !== "hinglish") text = DICTS[current]?.[key] || key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value ?? ""));
    }
  }
  return text;
}

