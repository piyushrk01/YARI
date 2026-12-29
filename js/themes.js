// YARI — themes (10: 8 dark + 2 light, AMOLED Black + Glass + Flow bhi).
// Theme CSS variables se lagta hai (css/styles.css me har theme ke
// variables hain). Choice settings.js se save hoti hai (device +
// account), taaki dusre phone par login karne par bhi wahi theme
// mile. Page khulte hi index.html ka chhota script saved theme laga
// deta hai — galat theme ki jhalak nahi aati.
//
// i18n: `name` (Midnight/Ocean/...) theme ka naam hai, har language
// me waisa hi rehta hai. `hindi` field description ki Hinglish KEY
// hai — profile.js use t(theme.hindi) se render karta hai, isliye
// in strings ka English/Hindi anuvaad i18n.js dictionary me hai.

export const THEMES = [
  { id: "midnight", name: "Midnight", hindi: "Gehra baingani", dark: true,
    swatch: ["#101014", "#6d28d9", "#06b6d4"] },
  // AMOLED: pure #000 background — OLED screen par kaale pixel band
  // rehte hain, battery bachegi. Sabse popular dark style.
  { id: "amoled", name: "AMOLED Black", hindi: "Pure kala, battery bachegi", dark: true,
    swatch: ["#000000", "#7c3aed", "#06b6d4"] },
  { id: "ocean", name: "Ocean", hindi: "Samundar neela", dark: true,
    swatch: ["#071521", "#0369a1", "#22d3ee"] },
  { id: "sunset", name: "Sunset", hindi: "Shaam ke rang", dark: true,
    swatch: ["#1a0f14", "#db2777", "#f59e0b"] },
  { id: "forest", name: "Forest", hindi: "Hara bhara", dark: true,
    swatch: ["#0b1710", "#15803d", "#84cc16"] },
  { id: "pearl", name: "Pearl", hindi: "Saaf halka", dark: false,
    swatch: ["#f5f7fa", "#6d28d9", "#06b6d4"] },
  { id: "rose", name: "Rose", hindi: "Gulabi halka", dark: false,
    swatch: ["#fdf2f5", "#db2777", "#f59e0b"] },
  { id: "glass", name: "Glass", hindi: "Sheeshe jaisa saaf", dark: true,
    swatch: ["#101827", "#38bdf8", "#a78bfa"] },
  { id: "flow", name: "Flow", hindi: "Behte hue rang", dark: true,
    swatch: ["#12081f", "#ec4899", "#22d3ee"] },
  // Royal Gold: sirf blue tick walon ke liye (v2.0.0).
  { id: "royal", name: "Royal Gold", hindi: "Sunehra shahi, sirf blue tick", dark: true, verifiedOnly: true,
    swatch: ["#0d0a04", "#d4af37", "#f5d76e"] },
];

const IDS = new Set(THEMES.map((t) => t.id));

// Purane version ke "dark"/"light" ko naye naam se badlo.
export function normalizeTheme(value) {
  if (value === "dark") return "midnight";
  if (value === "light") return "pearl";
  return IDS.has(value) ? value : "amoled";
}

export function currentTheme() {
  return normalizeTheme(document.documentElement.dataset.theme);
}

export function isDarkTheme(id) {
  return THEMES.find((t) => t.id === normalizeTheme(id))?.dark !== false;
}

// Theme lagao + is device par yaad rakho. Account me save karna
// settings.js ka kaam hai taaki ye file Firebase se free rahe.
export function applyTheme(id) {
  // Theme lagana kabhi throw nahi karega — galti ho to bhi app
  // purane/default theme par chalta rahe, error toast ki
  // baarish na ho (settings.js iska return hi use karta hai).
  try {
    const theme = normalizeTheme(id);
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("yari-theme", theme); } catch (_) { /* ignore */ }
    const found = THEMES.find((t) => t.id === theme);
    // Saare theme-color meta (media wale bhi) ek hi rang par —
    // warna Pearl/Rose par browser ki patti kaali reh jati thi.
    if (found) {
      document.querySelectorAll('meta[name="theme-color"]')
        .forEach((meta) => meta.setAttribute("content", found.swatch[0]));
    }
    return theme;
  } catch (_) {
    return normalizeTheme(id);
  }
}

// Glass pardarshita (transparency): user slider se 20–90% choose
// karta hai (bada number = sheesha zyada saaf, peeche ke rang zyada
// dikhenge). Default 55 purana Glass look hai. Value settings.js
// me appearance.glassAlpha me save hoti hai (device + account).
export const GLASS_ALPHA_MIN = 20;
export const GLASS_ALPHA_MAX = 90;
export const GLASS_ALPHA_DEFAULT = 55;

export function normalizeGlassAlpha(value) {
  if (value === null || value === undefined || value === "") {
    return GLASS_ALPHA_DEFAULT;
  }
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return GLASS_ALPHA_DEFAULT;
  return Math.min(GLASS_ALPHA_MAX, Math.max(GLASS_ALPHA_MIN, n));
}

// Pardarshita % ko CSS variable --glass-alpha me badlo: ye surface
// ki opacity ka factor hai (55% pardarshi -> 0.45). styles.css ke
// Glass rules har rgba alpha ko is factor se guna karte hain, isliye
// slider ghumte hi poora Glass look turant badal jata hai — koi
// re-render nahi chahiye. Dusre theme par variable pada rehta hai
// par koi rule use nahi karta, isliye asar sirf Glass par hai.
export function applyGlassAlpha(transparency) {
  const value = normalizeGlassAlpha(transparency);
  try {
    document.documentElement.style.setProperty(
      "--glass-alpha", String((100 - value) / 100));
  } catch (_) { /* purani value chalti rahegi */ }
  return value;
}
