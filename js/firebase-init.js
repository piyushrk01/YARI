// YARI — Firebase SDK (modular, CDN se, koi build step nahi)
// Saare Firebase functions yahan se re-export hote hain taaki baaki
// modules ko CDN URLs dobara na likhne padein.
//
// Local-first: Firestore ka persistent local cache (IndexedDB) ON hai.
// Matlab chats, messages, profiles, posts pehle user ke apne device par
// save hote hain — bina internet ke bhi purani chat padh sakte ho, aur
// offline bheja message queue me reh kar internet aate hi khud sync ho
// jata hai. Firebase server sirf dost tak message pahunchane, dusre
// phone par login aur username unique rakhne ke liye hai.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updatePassword, reauthenticateWithCredential,
  EmailAuthProvider, deleteUser, GoogleAuthProvider, signInWithPopup, reauthenticateWithPopup,
  signInWithRedirect, getRedirectResult, sendPasswordResetEmail,
  fetchSignInMethodsForEmail, linkWithCredential,
  sendEmailVerification, verifyBeforeUpdateEmail,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache,
  persistentMultipleTabManager, memoryLocalCache,
  collection, collectionGroup, doc, getDoc, getDocs, setDoc, addDoc, updateDoc,
  deleteDoc, query, where, orderBy, limit, limitToLast, endBefore, onSnapshot, serverTimestamp,
  Timestamp, arrayUnion, arrayRemove, increment, writeBatch, runTransaction,
  terminate, clearIndexedDbPersistence, getCountFromServer, enableNetwork,
  deleteField,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";

export const app = initializeApp(firebaseConfig);
// Login bhi device par yaad rehta hai (Firebase Auth ka default local
// persistence) — har baar password nahi maangta, jab tak logout na karo.
export const auth = getAuth(app);

function createDb() {
  try {
    // Device par persistent cache. Multiple-tab manager ki wajah se
    // YARI do tabs me khula ho tab bhi cache kaam karta hai (purane
    // single-tab persistence me dusri tab par error aata tha).
    const instance = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
        // Device par zyada se zyada ~100 MB chat data cache. Isse zyada
        // hone par sabse purana, kam use hua data khud saaf ho jata hai
        // (server par data waise ka waisa rehta hai).
        cacheSizeBytes: 100 * 1024 * 1024,
      }),
    });
    return { instance, persistent: true };
  } catch (err) {
    // Kuch browsers (private/incognito mode, purana browser) me
    // IndexedDB cache nahi chalta. Tab app memory cache se chalega —
    // online sab kaam karega, bas offline purani chat nahi dikhegi.
    console.warn("Device par offline cache ON nahi ho paya, memory cache use hoga:", err);
    try {
      return {
        instance: initializeFirestore(app, { localCache: memoryLocalCache() }),
        persistent: false,
      };
    } catch (_) {
      return { instance: getFirestore(app), persistent: false };
    }
  }
}

const created = createDb();
export const db = created.instance;
// Settings me user ko sach batane ke liye: device cache ON hai ya nahi.
export const offlineCacheOn = created.persistent;
// Media (photo/video/voice/file) Firebase Storage par NAHI jata —
// media Cloudinary par original quality me jata hai (js/media.js).

export {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  onAuthStateChanged, updatePassword, reauthenticateWithCredential,
  EmailAuthProvider, deleteUser, GoogleAuthProvider, signInWithPopup, reauthenticateWithPopup,
  signInWithRedirect, getRedirectResult, sendPasswordResetEmail,
  fetchSignInMethodsForEmail, linkWithCredential,
  sendEmailVerification, verifyBeforeUpdateEmail,
  collection, collectionGroup, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, limitToLast, endBefore, onSnapshot, serverTimestamp, Timestamp,
  arrayUnion, arrayRemove, increment, writeBatch, runTransaction,
  terminate, clearIndexedDbPersistence, getCountFromServer, enableNetwork,
  deleteField,
};
