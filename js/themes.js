// YARI — themes (8: 6 dark + 2 light, Glass + Flow bhi).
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
];

const IDS = new Set(THEMES.map((t) => t.id));

// Purane version ke "dark"/"light" ko naye naam se badlo.
export function normalizeTheme(value) {
  if (value === "dark") return "midnight";
  if (value === "light") return "pearl";
  return IDS.has(value) ? value : "midnight";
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
  const theme = normalizeTheme(id);
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("yari-theme", theme); } catch (_) { /* ignore */ }
  const meta = document.querySelector('meta[name="theme-color"]:not([media])')
    || document.querySelector('meta[name="theme-color"]');
  const found = THEMES.find((t) => t.id === theme);
  if (meta && found) meta.setAttribute("content", found.swatch[0]);
  return theme;
}
