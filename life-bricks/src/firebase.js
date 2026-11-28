import { initializeApp } from "firebase/app";
import { initializeFirestore } from "firebase/firestore";

// Firebase project calendar-43052 (Life Bricks places, custom bricks, event details).
// The VITE_FIREBASE_* build variables override these, but a missing one no longer
// leaves the app unable to reach Firebase. (A web app's Firebase config is not secret;
// Firestore's security rules protect the data.)
const env = import.meta.env;
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "AIzaSyAtGQHoI44yqVpmh8Ta2l2w6jjJJnL6Y3w",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "calendar-43052.firebaseapp.com",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "calendar-43052",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "calendar-43052.firebasestorage.app",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "193599147167",
  appId: env.VITE_FIREBASE_APP_ID || "1:193599147167:web:831139089beeb54989e6aa"
};

const app = initializeApp(firebaseConfig);

// Plain HTTP long-polling instead of a streaming connection, which phones and
// some networks silently block (saves then hang and lists come back empty).
export const db = initializeFirestore(app, { experimentalForceLongPolling: true });
