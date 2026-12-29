// YARI transactional email provider (free plan).
// Firebase Spark cannot send arbitrary account emails from this static
// app, and the Firebase Trigger Email extension needs a billing plan.
// EmailJS free tier is the supported no-server route. Fill these three
// public identifiers after creating the YARI service/template described
// in EMAIL-SETUP.md. Never put a private key or mailbox password here.
export const EMAILJS_PUBLIC_KEY = "";
export const EMAILJS_SERVICE_ID = "";
export const EMAILJS_TEMPLATE_ID = "";
export const EMAIL_FROM_NAME = "YARI";
