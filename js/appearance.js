// YARI — chat wallpapers, fonts aur gallery photos (profile/cover).
//
// Wallpapers code se bane hain (CSS gradients/patterns, css/styles.css
// me data-wallpaper ke hisaab se) — koi bahari/copyrighted image nahi.
// Gallery wali apni photo: Cloudinary configured ho to wahan upload
// hokar URL profile settings me save hota hai (sab devices par sync);
// configured na ho to photo sirf is device par IndexedDB me rehti hai
// aur UI me ye baat saaf likhi aati hai.
//
// Fonts Google Fonts se lazy-load hote hain (sirf chuna hua), system
// fallback ke saath. Devanagari ke liye fallback stack me "Noto Sans
// Devanagari" hamesha rehta hai, taaki Hindi UI kabhi toote nahi.

import {
  state, $, $$, esc, toast, openModal, friendlyError, icon,
  setLocalImageOverride,
} from "./core.js";
import { t } from "./i18n.js";
import { reportError } from "./safety.js";
import { uploadMedia, validateFile, isMediaConfigured } from "./media.js";

// ---------- Wallpapers (10 built-in + theme default + apni photo) ----------
// nameKey = Hinglish key, i18n dictionary me English/Hindi anuvaad hai.
export const WALLPAPERS = [
  { id: "none", nameKey: "Theme default" },
  { id: "midnight", nameKey: "Midnight gradient" },
  { id: "ocean", nameKey: "Samundar ki lehrein" },
  { id: "sunset", nameKey: "Sunset rang" },
  { id: "forest", nameKey: "Jungle hara" },
  { id: "galaxy", nameKey: "Galaxy taare" },
  { id: "geometric", nameKey: "Geometric shapes" },
  { id: "dots", nameKey: "Dots minimal" },
  { id: "paper", nameKey: "Paper halka" },
  { id: "neon", nameKey: "Neon grid" },
  { id: "floral", nameKey: "Phool-patti" },
  { id: "custom", nameKey: "Meri gallery photo" },
];
const WALLPAPER_IDS = new Set(WALLPAPERS.map((w) => w.id));
export const normalizeWallpaper = (v) => (WALLPAPER_IDS.has(v) ? v : "none");

// ---------- Fonts (default Simple + 15 alag style) ----------
// nameKey English proper naam hai (font ka asal naam + style), taaki
// i18n dictionary me entry na ho to bhi t() fallback sahi dikhe.
const DEVANAGARI = '"Noto Sans Devanagari", "Mangal", sans-serif';
export const FONTS = [
  { id: "simple", nameKey: "Simple (default)", family: null,
    stack: `"Segoe UI", system-ui, -apple-system, Roboto, "Noto Sans", ${DEVANAGARI}` },
  { id: "rounded", nameKey: "Gol-mol friendly", family: "Nunito:wght@400;700;800",
    stack: `"Nunito", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "serif", nameKey: "Elegant serif", family: "Playfair+Display:wght@500;700;800",
    stack: `"Playfair Display", ${DEVANAGARI}, Georgia, "Times New Roman", serif` },
  { id: "handwritten", nameKey: "Haath ki likhai", family: "Caveat:wght@500;700",
    stack: `"Caveat", "Segoe Script", cursive, ${DEVANAGARI}` },
  { id: "typewriter", nameKey: "Typewriter", family: "Space+Mono:wght@400;700",
    stack: `"Space Mono", ui-monospace, Consolas, monospace, ${DEVANAGARI}` },
  { id: "display", nameKey: "Bold display", family: "Baloo+2:wght@500;700;800",
    stack: `"Baloo 2", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "poppins", nameKey: "Poppins clean", family: "Poppins:wght@400;600;700",
    stack: `"Poppins", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "inter", nameKey: "Inter modern", family: "Inter:wght@400;600;700",
    stack: `"Inter", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "lora", nameKey: "Lora reading serif", family: "Lora:wght@400;600;700",
    stack: `"Lora", ${DEVANAGARI}, Georgia, "Times New Roman", serif` },
  { id: "dancing-script", nameKey: "Dancing Script script",
    family: "Dancing+Script:wght@500;700",
    stack: `"Dancing Script", "Segoe Script", cursive, ${DEVANAGARI}` },
  { id: "oswald", nameKey: "Oswald condensed", family: "Oswald:wght@400;500;700",
    stack: `"Oswald", "Arial Narrow", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "rubik", nameKey: "Rubik soft corners", family: "Rubik:wght@400;500;700",
    stack: `"Rubik", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "merriweather", nameKey: "Merriweather book serif",
    family: "Merriweather:wght@400;700;900",
    stack: `"Merriweather", ${DEVANAGARI}, Georgia, "Times New Roman", serif` },
  { id: "pacifico", nameKey: "Pacifico display script", family: "Pacifico",
    stack: `"Pacifico", "Segoe Script", cursive, ${DEVANAGARI}` },
  { id: "quicksand", nameKey: "Quicksand soft rounded",
    family: "Quicksand:wght@400;500;700",
    stack: `"Quicksand", "Segoe UI", system-ui, ${DEVANAGARI}` },
  { id: "jetbrains-mono", nameKey: "JetBrains Mono code",
    family: "JetBrains+Mono:wght@400;700",
    stack: `"JetBrains Mono", ui-monospace, Consolas, monospace, ${DEVANAGARI}` },
];
const FONT_IDS = new Set(FONTS.map((f) => f.id));
export const normalizeFont = (v) => (FONT_IDS.has(v) ? v : "simple");

// Font size: 0.9x chhota, 1x normal, 1.15x bada, 1.3x sabse bada.
// CSS me har font-size calc(... * var(--font-scale)) hai, isliye
// poori app ka text ek saath badhta/ghatta hai; input 16px se
// neeche nahi jata (iOS auto-zoom na ho).
export const FONT_SIZES = [0.9, 1, 1.15, 1.3];
export const normalizeFontSize = (v) =>
  FONT_SIZES.includes(Number(v)) ? Number(v) : 1;
export const fontSizeLabel = (v) => `${normalizeFontSize(v)}x`;

export function applyFontSize(v) {
  const size = normalizeFontSize(v);
  document.documentElement.style.setProperty("--font-scale", String(size));
  document.documentElement.dataset.fontSize = String(size);
  try { localStorage.setItem("yari-font-size", String(size)); } catch (_) { /* ignore */ }
  return size;
}

const loadedFonts = new Set();
export function loadFont(id) {
  const font = FONTS.find((f) => f.id === normalizeFont(id));
  if (!font?.family || loadedFonts.has(font.id)) return;
  loadedFonts.add(font.id);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${font.family}&display=swap`;
  // Font load fail (offline) ho to yaad hata do — agli baar
  // online hone par phir koshish hogi, hamesha fallback nahi.
  link.onerror = () => { loadedFonts.delete(font.id); link.remove(); };
  document.head.appendChild(link);
}

export function applyFont(id) {
  const font = FONTS.find((f) => f.id === normalizeFont(id)) || FONTS[0];
  loadFont(font.id);
  document.documentElement.dataset.font = font.id;
  document.documentElement.style.setProperty("--font", font.stack);
  try { localStorage.setItem("yari-font", font.id); } catch (_) { /* ignore */ }
  return font.id;
}

// ---------- Device-local image store (IndexedDB) ----------
// Cloudinary na ho to gallery photo yahin rehti hai (sirf is device).
const IDB_NAME = "yari-appearance";
const IDB_STORE = "images";

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbOp(mode, fn) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, mode);
    const req = fn(tx.objectStore(IDB_STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}
export const localImageSet = (key, blob) => idbOp("readwrite", (s) => s.put(blob, key));
export const localImageGet = (key) => idbOp("readonly", (s) => s.get(key));
export const localImageDelete = (key) => idbOp("readwrite", (s) => s.delete(key));
export async function clearLocalImages() {
  try { await idbOp("readwrite", (s) => s.clear()); } catch (_) { /* ignore */ }
}

const objectUrls = new Map();
async function localImageUrl(key) {
  if (objectUrls.has(key)) return objectUrls.get(key);
  try {
    const blob = await localImageGet(key);
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    objectUrls.set(key, url);
    return url;
  } catch (_) { return ""; }
}
function forgetLocalImage(key) {
  const url = objectUrls.get(key);
  if (url) URL.revokeObjectURL(url);
  objectUrls.delete(key);
}

// ---------- Wallpaper apply ----------
// appearance = settings.appearance { wallpaper, wallpaperUrl, font, fontSize }
export async function applyAppearance(appearance = {}) {
  // Settings se bina await/catch bulaya jata hai — ye kabhi
  // throw nahi karega. Har kadam alag try me hai: ek fail ho
  // (jaise wallpaper photo) to baaki (font/size/accent) lag
  // jayein, aur galti safety.js ke dedupe wale raaste se
  // ek baar dikhe, baar-baar nahi.
  try { return await applyAppearanceInner(appearance || {}); }
  catch (err) { reportError(err); return "none"; }
}

async function applyAppearanceInner(appearance = {}) {
  try { applyFont(appearance.font); } catch (err) { reportError(err); }
  const bright = Math.min(150, Math.max(40, Number(appearance.wallpaperBrightness) || 100));
  document.documentElement.style.setProperty("--wallpaper-brightness", String(bright / 100));
  if (/^#[0-9a-f]{6}$/i.test(appearance.accentColor || "")) {
    document.documentElement.style.setProperty("--accent-custom", appearance.accentColor);
    document.documentElement.dataset.customAccent = "1";
  } else {
    document.documentElement.style.removeProperty("--accent-custom");
    delete document.documentElement.dataset.customAccent;
  }
  applyFontSize(appearance.fontSize);
  const wp = normalizeWallpaper(appearance.wallpaper);
  const root = document.documentElement;
  root.dataset.wallpaper = wp;
  if (wp === "custom") {
    // Pehle account wala URL (Cloudinary), warna is device wali photo.
    let url = appearance.wallpaperUrl || "";
    if (!url) url = await localImageUrl("chat-wallpaper");
    if (url) {
      root.style.setProperty("--chat-wallpaper-image", `url("${url.replaceAll('"', "%22")}")`);
      return wp;
    }
    // Dusre device par set ki gayi device-only photo yahan nahi hai —
    // theme default dikhao, picker me note milega.
    root.dataset.wallpaper = "none";
    root.style.removeProperty("--chat-wallpaper-image");
    return "none";
  }
  root.style.removeProperty("--chat-wallpaper-image");
  return wp;
}

// ---------- Crop tool ----------
// Photo choose karke crop preview: drag se position, slider se zoom.
// aspect = width/height (avatar 1, cover 3, wallpaper 9/16).
// Return: cropped Blob ya null (cancel).
// Profile/cover par halki compression: outW se zyada bada nahi
// (profile ~800px, cover ~1600px), JPEG quality 0.85 — quality
// lagbhag waisi hi rehti hai, file halki ho jati hai. Chhoti photo
// ko bada (upscale) kabhi nahi karte. Chat/post/story media is
// raaste se nahi jata — wo original quality hi rehta hai.
export function cropImage(file, { aspect = 1, round = false, outW = 1024,
  title, quality = 0.92, format = "image/webp" } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    const srcUrl = URL.createObjectURL(file);
    // Promise har raaste par settle hoga — Done/Cancel ke alawa
    // phone back aur backdrop tap par bhi (onClose). Pehle back
    // dabane par modal band ho jata tha lekin promise kabhi
    // resolve nahi hota tha, aur caller (wallpaper/profile/edit)
    // hamesha ke liye atka rehta tha.
    let settled = false;
    const settle = (blob) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(srcUrl);
      resolve(blob);
    };
    img.onload = () => {
      const { root, close } = openModal(`
        <div class="modal-title">${esc(title || t("Photo set karo"))}</div>
        <p class="muted" style="line-height:1.55;margin-bottom:12px">
          ${t("Photo ko ungli/mouse se ghaseet kar sahi jagah rakho, neeche slider se bada-chhota karo.")}
        </p>
        <div class="crop-frame ${round ? "round" : ""}" data-crop-frame
             style="aspect-ratio:${aspect} / 1;width:min(100%, calc(52dvh * ${aspect}))">
          <img data-crop-img alt="" draggable="false" />
        </div>
        <div class="field" style="margin-top:14px">
          <label>${t("Zoom")}</label>
          <input type="range" min="1" max="3" step="0.01" value="1" data-crop-zoom
                 style="width:100%;min-height:44px" aria-label="${esc(t("Zoom"))}" />
        </div>
        <button class="btn btn-primary btn-block" data-crop-done>${t("Ye photo lagao")}</button>
        <button class="btn btn-ghost btn-block" data-crop-cancel style="margin-top:10px">${t("Cancel")}</button>`,
      { onClose: () => settle(null) }); // back/backdrop = cancel
      const frame = $("[data-crop-frame]", root);
      const imgEl = $("[data-crop-img]", root);
      imgEl.src = srcUrl;
      let zoom = 1, offX = 0.5, offY = 0.5; // off = center ki position (0..1)
      const layout = () => {
        const fw = frame.clientWidth, fh = frame.clientHeight;
        const scale = Math.max(fw / img.naturalWidth, fh / img.naturalHeight) * zoom;
        const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
        const x = Math.min(0, Math.max(fw - w, fw / 2 - w * offX));
        const y = Math.min(0, Math.max(fh - h, fh / 2 - h * offY));
        imgEl.style.width = w + "px";
        imgEl.style.height = h + "px";
        imgEl.style.transform = `translate(${x}px, ${y}px)`;
        return { fw, fh, scale, x, y };
      };
      requestAnimationFrame(layout);
      $("[data-crop-zoom]", root).oninput = (e) => { zoom = Number(e.target.value); layout(); };
      let drag = null;
      frame.addEventListener("pointerdown", (e) => {
        drag = { x: e.clientX, y: e.clientY, offX, offY };
        frame.setPointerCapture(e.pointerId);
      });
      frame.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const { fw, fh, scale } = layout();
        offX = Math.min(1, Math.max(0, drag.offX - (e.clientX - drag.x) / (img.naturalWidth * scale)));
        offY = Math.min(1, Math.max(0, drag.offY - (e.clientY - drag.y) / (img.naturalHeight * scale)));
        layout();
      });
      frame.addEventListener("pointerup", () => { drag = null; });
      frame.addEventListener("pointercancel", () => { drag = null; });
      const finish = (blob) => {
        if (settled) return;
        settled = true; // close() ka onClose ab null nahi bhejega
        close();
        URL.revokeObjectURL(srcUrl);
        resolve(blob);
      };
      $("[data-crop-cancel]", root).onclick = () => finish(null);
      $("[data-crop-done]", root).onclick = () => {
        const { fw, fh, scale, x, y } = layout();
        // Resize cap: asal crop se bada output kabhi nahi (upscale
        // se quality nahi badhti, file hi bhari hoti hai).
        const cropSrcW = fw / scale;
        const finalW = Math.max(1, Math.min(outW, Math.round(cropSrcW)));
        const finalH = Math.max(1, Math.round(finalW / aspect));
        const canvas = document.createElement("canvas");
        canvas.width = finalW; canvas.height = finalH;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        if (format === "image/jpeg") {
          ctx.fillStyle = "#ffffff"; // transparent PNG ka peeche safed
          ctx.fillRect(0, 0, finalW, finalH);
        }
        ctx.drawImage(img, -x / scale, -y / scale, fw / scale, fh / scale,
          0, 0, finalW, finalH);
        canvas.toBlob((blob) => finish(blob), format, quality);
      };
    };
    img.onerror = () => {
      toast(t("Ye photo khul nahi payi. Dusri photo try karo."), true);
      settle(null);
    };
    img.src = srcUrl;
  });
}

// Gallery se photo lo, crop karo, phir:
//  - Cloudinary configured: upload karke URL return { url, local:false }
//  - warna: is device par IndexedDB me save { url:"", local:true }
// localKey = "chat-wallpaper" | "profile-photo" | "profile-cover"
export async function pickGalleryPhoto({ aspect, round, outW, title,
  localKey, folder, quality, format, maxInputBytes }) {
  const file = await new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.className = "hidden";
    input.onchange = () => resolve(input.files?.[0] || null);
    // Gallery band karke wapas aana bhi cancel hai — promise atke nahi.
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;
  // Har gallery photo par size + type ki sakht jaanch, crop se
  // PEHLE — behad badi ya galat type ki file phone ko slow bhi
  // karti hai aur upload bhi bhari hota hai.
  const inputCap = maxInputBytes || 25 * 1024 * 1024;
  if (file.size > inputCap) {
    throw new Error(t("Photo bahut badi hai. {limit} se chhoti photo choose karo.",
      { limit: `${Math.round(inputCap / 1024 / 1024)} MB` }));
  }
  validateFile(file, "photo");
  const blob = await cropImage(file, { aspect, round, outW, title, quality, format });
  if (!blob) return null;
  if (blob.size > 10 * 1024 * 1024) {
    throw new Error(t("Photo bahut badi hai. {limit} se chhoti photo choose karo.",
      { limit: "10 MB" }));
  }
  const ext = blob.type === "image/jpeg" ? "jpg" : "webp";
  const cropped = new File([blob], `yari-photo.${ext}`,
    { type: blob.type || format || "image/webp" });
  if (isMediaConfigured) {
    const up = await uploadMedia(cropped, { kind: "photo", folder: folder || "yari/appearance" });
    // Purani device-local copy ab zaroori nahi.
    forgetLocalImage(localKey);
    localImageDelete(localKey).catch(() => {});
    return { url: up.url, publicId: up.publicId, local: false };
  }
  await localImageSet(localKey, blob);
  forgetLocalImage(localKey);
  const url = await localImageUrl(localKey);
  return { url, local: true };
}

// Login ke baad is device par save profile photo/cover ko display ke
// liye load karo (Cloudinary na ho tabhi kaam aata hai; URL wali photo
// profile doc se hi dikhti hai aur wahi pehle rehti hai).
export async function loadLocalProfileImages(uid) {
  if (!uid) return;
  const [photo, cover] = await Promise.all([
    localImageUrl(`profile-photo-${uid}`),
    localImageUrl(`profile-cover-${uid}`),
  ]);
  setLocalImageOverride(uid, { photo, cover });
}

// ---------- Pickers (Settings + chat info dono se khulte hain) ----------
// deps: { uid, getSettings, updateSettings, refresh }
export function openWallpaperPicker(deps) {
  // Gallery photo wallpaper sirf blue tick walon ke liye hai
  // (owner, v2.1.0). Built-in wallpaper sabke liye hain.
  const verified = deps.verified ?? (state.profile?.verified === true);
  const appearance = deps.getSettings().appearance || {};
  const current = normalizeWallpaper(appearance.wallpaper);
  const { root, close } = openModal(`
    <div class="modal-title">${icon("image")} ${t("Chat wallpaper")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:14px">
      ${t("Chat ke peeche ye wallpaper dikhega. Pasand account me save rehti hai — dusre phone par bhi yahi milega.")}
    </p>
    <div class="wallpaper-grid">
      ${WALLPAPERS.filter((w) => w.id !== "custom").map((w) => `
        <button class="wallpaper-card ${w.id === current ? "on" : ""}" data-wp="${w.id}"
                aria-pressed="${w.id === current}">
          <span class="wallpaper-thumb" data-wallpaper="${w.id}">
            <i class="wp-bubble them"></i><i class="wp-bubble me"></i>
          </span>
          <b>${esc(t(w.nameKey))}</b>
          ${w.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
        </button>`).join("")}
      <button class="wallpaper-card ${current === "custom" && verified ? "on" : ""}${verified ? "" : " locked"}" data-wp-custom
              aria-pressed="${current === "custom" && verified}">
        <span class="wallpaper-thumb" data-wallpaper="custom" data-custom-thumb>
          <i class="wp-bubble them"></i><i class="wp-bubble me"></i>
        </span>
        <b>${esc(t("Meri gallery photo"))}</b>
        ${verified
          ? (current === "custom" ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : "")
          : `<span class="theme-check">${icon("lock")} ${esc(t("Sirf blue tick ke liye"))}</span>`}
      </button>
    </div>
    <p class="muted small" style="line-height:1.55;margin-top:12px">
      ${!verified
        ? t("Apne phone ki gallery se photo lagana sirf blue tick walon ke liye hai. Upar wale wallpaper sabke liye hain.")
        : isMediaConfigured
        ? t("Gallery photo upload hokar aapke account me save hogi, sab devices par dikhegi.")
        : t("Abhi media storage connect nahi hai, isliye gallery photo sirf is device par save hogi.")}
    </p>
    ${current === "custom" ? `
    <button class="btn btn-ghost btn-block" data-wp-remove style="margin-top:10px;color:var(--danger)">
      ${t("Gallery photo hatao")}</button>` : ""}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Band karo")}</button>`);

  // Custom thumbnail par asal photo dikhao (ho to).
  (async () => {
    const url = appearance.wallpaperUrl || await localImageUrl("chat-wallpaper");
    const thumb = $("[data-custom-thumb]", root);
    if (url && thumb?.isConnected) {
      thumb.style.backgroundImage = `url("${url.replaceAll('"', "%22")}")`;
      thumb.style.backgroundSize = "cover";
      thumb.style.backgroundPosition = "center";
    }
  })();

  $$("[data-wp]", root).forEach((b) => b.onclick = async () => {
    await deps.updateSettings(deps.uid, {
      appearance: { wallpaper: b.dataset.wp },
    });
    close();
    deps.refresh?.();
    toast(t("Wallpaper lag gaya!"));
  });
  $("[data-wp-custom]", root).onclick = async () => {
    if (!verified) {
      toast(t("Gallery photo wallpaper sirf blue tick walon ke liye hai."), true);
      return;
    }
    try {
      // Asal phone gallery khulta hai (image picker), phir crop.
      // Sirf preset nahi hai — apni photo choose hoti hai.
      const picked = await pickGalleryPhoto({
        aspect: 9 / 16, outW: 1080, localKey: "chat-wallpaper",
        folder: "yari/wallpapers", title: t("Wallpaper photo set karo"),
      });
      if (!picked) {
        // Crop/gallery cancel ya back — wallpaper picker (parent)
        // wapas kholo, user seedha Settings par na gir jaye.
        openWallpaperPicker(deps);
        return;
      }
      await deps.updateSettings(deps.uid, {
        appearance: {
          wallpaper: "custom",
          wallpaperUrl: picked.local ? "" : picked.url,
        },
      });
      close();
      deps.refresh?.();
      toast(picked.local
        ? t("Wallpaper lag gaya — ye photo sirf is device par save hai.")
        : t("Wallpaper lag gaya!"));
    } catch (err) {
      toast(friendlyError(err), true);
      openWallpaperPicker(deps); // parent wapas, atakna band
    }
  };
  const removeBtn = $("[data-wp-remove]", root);
  if (removeBtn) removeBtn.onclick = async () => {
    forgetLocalImage("chat-wallpaper");
    await localImageDelete("chat-wallpaper").catch(() => {});
    await deps.updateSettings(deps.uid, {
      appearance: { wallpaper: "none", wallpaperUrl: "" },
    });
    close();
    deps.refresh?.();
    toast(t("Gallery photo hat gayi."));
  };
}

export function openFontPicker(deps) {
  const current = normalizeFont(deps.getSettings().appearance?.font);
  const currentSize = normalizeFontSize(deps.getSettings().appearance?.fontSize);
  loadFont(current); // abhi wala font preview me turant dikhe
  const { root, close } = openModal(`
    <div class="modal-title">${icon("edit")} ${t("Font choose karo")}</div>
    <p class="muted" style="line-height:1.55;margin-bottom:10px">
      ${t("Poori app aur chat messages isi font me dikhenge. Pasand account me save rehti hai.")}
    </p>
    <div class="field"><label>${t("Font ka size")}</label>
      <div class="font-size-row" role="group" aria-label="${esc(t("Font ka size"))}">
        ${FONT_SIZES.map((size) => `
          <button type="button" class="font-size-btn ${size === currentSize ? "on" : ""}"
            data-font-size="${size}" aria-pressed="${size === currentSize}"
            style="font-size:calc(15px * ${size})">${size}x</button>`).join("")}
      </div>
      <p class="muted small" style="line-height:1.5">
        ${t("Size badalne par poori app ka text bada/chhota ho jayega. 1x normal hai.")}</p>
    </div>
    ${FONTS.map((f) => `
      <button class="setting-row" data-font-pick="${f.id}" aria-pressed="${f.id === current}">
        <span class="grow">
          <b>${esc(t(f.nameKey))}</b><br>
          <span class="font-preview" style="font-family:${esc(f.stack)}">
            ${esc(t("Namaste dost! Kaise ho?"))} AaBbCc 123</span>
        </span>
        ${f.id === current ? `<span class="theme-check">✓ ${t("Abhi ye hai")}</span>` : ""}
      </button>`).join("")}
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  // Lazy preview: 16 fonts ek saath load karna heavy hai, isliye har
  // font tabhi load hota hai jab uski row screen ke paas aati hai
  // (rootMargin se thoda pehle, taaki scroll par preview taiyaar
  // mile; tab tak preview fallback stack me dikhta hai aur
  // display=swap se asli font me badal jata hai).
  const pickBtns = $$("[data-font-pick]", root);
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        loadFont(entry.target.dataset.fontPick);
        io.unobserve(entry.target);
      });
    }, { rootMargin: "240px 0px" });
    pickBtns.forEach((b) => io.observe(b));
    $("[data-close-modal]", root)?.addEventListener(
      "click", () => io.disconnect(), { once: true });
    pickBtns.forEach((b) => b.addEventListener(
      "click", () => io.disconnect(), { once: true }));
  } else {
    FONTS.forEach((f) => loadFont(f.id)); // purana browser: sab load
  }
  // Size tap par modal band NAHI hota — turant lagta hai, user
  // dekh kar doosra size bhi try kar sakta hai.
  $$("[data-font-size]", root).forEach((b) => b.onclick = async () => {
    const size = normalizeFontSize(b.dataset.fontSize);
    await deps.updateSettings(deps.uid, { appearance: { fontSize: size } });
    $$("[data-font-size]", root).forEach((x) => {
      const on = normalizeFontSize(x.dataset.fontSize) === size;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", String(on));
    });
    toast(t("Font size {size} ho gaya!", { size: fontSizeLabel(size) }));
  });
  $$("[data-font-pick]", root).forEach((b) => b.onclick = async () => {
    await deps.updateSettings(deps.uid, {
      appearance: { font: b.dataset.fontPick },
    });
    close();
    deps.refresh?.();
    toast(t("Font badal gaya!"));
  });
}

export const wallpaperName = (id) =>
  t(WALLPAPERS.find((w) => w.id === normalizeWallpaper(id))?.nameKey || "Theme default");
export const fontName = (id) =>
  t(FONTS.find((f) => f.id === normalizeFont(id))?.nameKey || "Simple (default)");
