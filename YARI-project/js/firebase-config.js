// ============================================================
// YARI — Firebase configuration
// ------------------------------------------------------------
// Piyush: Firebase Console se apne project ki config yahan paste karo.
// Firebase Console > Project settings > Your apps > Web app > SDK setup
// Step-by-step guide README.md me hai.
// Note: Ye web config public hoti hai (secret nahi hai) — asal security
// firestore.rules aur storage.rules se aati hai.
// ============================================================

export const firebaseConfig = {
  apiKey: "PASTE_YOUR_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT.appspot.com",
  messagingSenderId: "PASTE_YOUR_SENDER_ID",
  appId: "PASTE_YOUR_APP_ID",
};

// Jab tak upar placeholder values hain, app setup screen dikhayega.
export const isPlaceholderConfig =
  !firebaseConfig.apiKey ||
  firebaseConfig.apiKey.startsWith("PASTE_") ||
  firebaseConfig.projectId.startsWith("PASTE_");
