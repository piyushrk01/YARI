// ============================================================
// YARI — Cloudinary media configuration
// ------------------------------------------------------------
// Photo / video / voice / file ORIGINAL quality me Cloudinary par
// upload hote hain (Firebase Storage free plan par nahi milta,
// uske liye Blaze chahiye). Yahan sirf do values bharni hain:
//
//   CLOUDINARY_CLOUD_NAME    — Cloudinary dashboard par dikhta hai
//   CLOUDINARY_UPLOAD_PRESET — Settings > Upload > Upload presets
//                              me bana hua UNSIGNED preset ka naam
//
// Jab tak ye placeholder hain, app me text chat chalega aur media
// bhejne par saaf message aayega ki media setup abhi baki hai.
// Step-by-step guide README.md me hai ("Cloudinary setup").
//
// Note: cloud name aur unsigned preset naam secret nahi hote —
// ye browser me dikhte hi hain. Asli suraksha preset ki settings
// (folder, size limit, formats) se aati hai, README me bataya hai.
// ============================================================

export const CLOUDINARY_CLOUD_NAME = "PASTE_CLOUD_NAME";
export const CLOUDINARY_UPLOAD_PRESET = "PASTE_UPLOAD_PRESET";

export const isMediaConfigured =
  !!CLOUDINARY_CLOUD_NAME &&
  !CLOUDINARY_CLOUD_NAME.startsWith("PASTE_") &&
  !!CLOUDINARY_UPLOAD_PRESET &&
  !CLOUDINARY_UPLOAD_PRESET.startsWith("PASTE_");
