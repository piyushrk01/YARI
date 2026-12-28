// ============================================================
// YARI — Firebase configuration
// ------------------------------------------------------------
// Apne Firebase project ki config yahan paste karo.
// Firebase Console > Project settings > Your apps > Web app > SDK setup
// Step-by-step guide README.md me hai.
// Note: Ye web config public hoti hai (secret nahi hai) — asal security
// firestore.rules aur storage.rules se aati hai.
// ============================================================

export const firebaseConfig = {
  apiKey: "AIzaSyAo7riHMVlee5R43ek16pjcYzNHOdp6xF4",
  authDomain: "yari-7c81d.firebaseapp.com",
  projectId: "yari-7c81d",
  storageBucket: "yari-7c81d.firebasestorage.app",
  messagingSenderId: "31902480545",
  appId: "1:31902480545:web:b808fb7415159cdb6958e0",
};

// Jab tak upar placeholder values hain, app setup screen dikhayega.
export const isPlaceholderConfig =
  !firebaseConfig.apiKey ||
  firebaseConfig.apiKey.startsWith("PASTE_") ||
  firebaseConfig.projectId.startsWith("PASTE_");
