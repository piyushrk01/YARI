// YARI — Blue tick (verified badge) request flow.
//
// User Profile/Settings se request bhejta hai (chhota note optional:
// kyun chahiye). Request verificationRequests/{uid} me rehti hai —
// ek user ki ek hi request document, isliye pending request dobara
// nahi banti; status wahin dikhta hai (Pending / Approved /
// Rejected). Reject hone par kuch din baad dobara bhej sakte ho.
//
// Approve sirf admin karta hai (Admin Panel ka Blue tick tab):
// users/{uid}.verified = true. Rules me verified field sirf admin
// badal sakta hai — user khud ko tick nahi de sakta. Admin ka apna
// tick bhi normal UI me aam user jaisa hi dikhta hai; is flow se
// admin ki pehchan kahin leak nahi hoti.

import {
  db, doc, getDoc, setDoc, updateDoc, serverTimestamp,
} from "./firebase-init.js";
import { getSettings, updateSettings } from "./settings.js";
import {
  state, $, esc, toast, openModal, friendlyError, icon, toMillis,
  verifiedBadge, bindAutoGrow,
} from "./core.js";
import { t } from "./i18n.js";
import { syncSnowfall } from "./snowfall.js";

// Reject ke baad dobara request bhejne se pehle itne din rukna hai.
export const VERIFY_RETRY_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

// Apni request ki haalat: null (kabhi bheji nahi) ya
// { status: "pending"|"approved"|"rejected", note, createdAt,
//   reviewedAt }. Rules abhi publish na hue hon to getDoc
// permission-denied dega — use "request nahi hai" hi maano taaki
// app atke nahi; bhejne par saaf error dikhega.
export async function myVerificationRequest() {
  if (!state.user) return null;
  try {
    const snap = await getDoc(doc(db, "verificationRequests", state.user.uid));
    return snap.exists() ? snap.data() : null;
  } catch (_) {
    return null;
  }
}

// Dobara kab bhej sakte ho (ms). 0 = abhi bhej sakte ho.
export function verifyRetryAt(req) {
  if (!req || req.status !== "rejected") return 0;
  const reviewed = toMillis(req.reviewedAt) || toMillis(req.createdAt);
  if (!reviewed) return 0;
  const at = reviewed + VERIFY_RETRY_DAYS * DAY_MS;
  return at > Date.now() ? at : 0;
}

export async function openVerificationModal() {
  const p = state.profile;
  const already = p?.verified === true;
  const { root, close } = openModal(`
    <div class="modal-title">${icon("shield")} ${t("Blue tick (verified badge)")}</div>
    <div data-verify-body><div class="muted">${t("Load ho raha hai…")}</div></div>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">${t("Band karo")}</button>`);
  const body = $("[data-verify-body]", root);

  const paint = async () => {
    if (!body.isConnected) return;
    if (already) {
      const accent = getSettings().appearance?.accentColor || "#7c3aed";
      body.innerHTML = `
        <div class="form-ok">${esc(p.name)}${verifiedBadge(p)}<br>
        ${t("Aapke account par blue tick laga hai. Ye naam ke saath har jagah dikhta hai — profile, chats, feed aur search me.")}</div>
        <div class="section-title">${t("Blue tick ke extra features")}</div>
        <ul class="muted small" style="line-height:1.7;margin:0 0 14px;padding-left:18px">
          <li>${t("Upar YARI ki jagah apna naam")}</li>
          <li>${t("Chat wallpaper gallery photo + brightness slider (chat ke three-dot me)")}</li>
          <li>${t("App me girti barf (snowfall) — kabhi bhi on/off")}</li>
          <li>${t("Hafte me 20 post (double limit)")}</li>
          <li>${t("5 devices par login")}</li>
          <li>${t("Royal Gold exclusive theme")}</li>
          <li>${t("Profile par post pin + feed me Featured post")}</li>
          <li>${t("Apna accent rang aur tick ka rang")}</li>
        </ul>
        <div class="field"><label>${t("Header me dikhne wala naam")}</label>
          <input class="input" data-header-name maxlength="24" value="${esc(p.headerName || "")}" placeholder="YARI" />
          <div class="hint">${t("Khaali chhodo to YARI dikhega.")}</div></div>
        <div class="row" style="gap:14px">
          <div class="field grow"><label>${t("Tick ka rang")}</label>
            <input class="input" type="color" data-badge-color value="${/^#[0-9a-f]{6}$/i.test(p.badgeColor || "") ? p.badgeColor : "#1d9bf0"}" /></div>
          <div class="field grow"><label>${t("Accent rang")}</label>
            <input class="input" type="color" data-accent-color value="${esc(accent)}" /></div>
        </div>
        <div class="setting-row" style="margin:4px 0 14px">
          <span class="grow"><b>${t("Girti barf (snowfall)")}</b><br>
          <span class="muted small">${t("App ke upar halki barf dheere-dheere giregi. Kabhi bhi band kar sakte ho.")}</span></span>
          <label class="switch"><input type="checkbox" data-snowfall-toggle ${getSettings().appearance?.snowfall !== false ? "checked" : ""} aria-label="${esc(t("Girti barf (snowfall)"))}" /><span class="track"></span></label>
        </div>
        <button class="btn btn-primary btn-block" data-verified-save>${t("Save karo")}</button>`;
      $("[data-snowfall-toggle]", body).onchange = async (e) => {
        const on = e.target.checked;
        syncSnowfall(on); // turant asar, save background me
        try {
          await updateSettings(state.user.uid, { appearance: { snowfall: on } });
        } catch (err) {
          e.target.checked = !on;
          syncSnowfall(!on);
          toast(friendlyError(err), true);
        }
      };
      $("[data-verified-save]", body).onclick = async (e) => {
        e.target.disabled = true;
        try {
          const headerName = $("[data-header-name]", body).value.trim().slice(0, 24);
          const badgeColor = $("[data-badge-color]", body).value;
          await updateDoc(doc(db, "users", state.user.uid), { headerName, badgeColor });
          const accentColor = $("[data-accent-color]", body).value;
          await updateSettings(state.user.uid, {
            appearance: {
              accentColor: /^#[0-9a-f]{6}$/i.test(accentColor)
                ? accentColor : "#7c3aed",
            } });
          if (state.profile) { state.profile.headerName = headerName; state.profile.badgeColor = badgeColor; }
          toast(t("Setting save ho gayi."));
          close(); state.refresh();
        } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
      };
      return;
    }
    const req = await myVerificationRequest();
    if (!body.isConnected) return;
    if (req?.status === "pending") {
      body.innerHTML = `
        <div class="form-ok"><b>${t("Request bhej di gayi hai — Pending")}</b><br>
        ${t("Admin ke approve karte hi aapke naam ke saath blue tick lag jayega. Tab tak dobara request bhejne ki zaroorat nahi hai.")}</div>
        ${req.note ? `<p class="muted small" style="line-height:1.55">${t("Aapka note:")} ${esc(req.note)}</p>` : ""}`;
      return;
    }
    if (req?.status === "approved") {
      // Approve ho gaya lekin profile abhi taaza nahi hua — refresh
      // par tick dikhega. Dobara request ki zaroorat nahi.
      body.innerHTML = `
        <div class="form-ok"><b>${t("Request approve ho gayi hai!")}</b><br>
        ${t("App refresh karne par aapke naam ke saath blue tick dikhne lagega.")}</div>`;
      return;
    }
    const retryAt = verifyRetryAt(req);
    if (retryAt) {
      const when = new Date(retryAt).toLocaleDateString(undefined,
        { day: "numeric", month: "short", year: "numeric" });
      body.innerHTML = `
        <div class="form-error"><b>${t("Pichli request reject ho gayi thi.")}</b><br>
        ${esc(t("Aap {date} ke baad dobara request bhej sakte ho.", { date: when }))}</div>`;
      return;
    }
    body.innerHTML = `
      <p class="muted" style="line-height:1.6;margin-bottom:14px">
        ${t("Blue tick se sabko pata chalta hai ki ye account asal hai. Request bhejo — admin approve karega to naam ke saath neela tick lag jayega.")}
      </p>
      <div class="field"><label>${t("Kyun chahiye? (optional)")}</label>
        <textarea class="input auto-grow" data-verify-note rows="1" maxlength="300"
          placeholder="${esc(t("Jaise: main creator hoon, dost mujhe aasani se pehchan sakein…"))}"></textarea>
        <div class="hint">${t("Chhota sa note likho taaki admin ko samajh aaye. Khaali bhi chhod sakte ho.")}</div>
      </div>
      <button class="btn btn-primary btn-block" data-verify-send>${icon("send")} ${t("Blue tick ke liye request bhejo")}</button>`;
    bindAutoGrow($("[data-verify-note]", body), 150);
    $("[data-verify-send]", body).onclick = async (e) => {
      const note = $("[data-verify-note]", body).value.trim().slice(0, 300);
      e.target.disabled = true;
      try {
        // Document id = apna uid: ek user ki ek hi request.
        // Status hamesha "pending" se shuru — approve/reject sirf
        // admin karega (rules bhi yahi kehte hain).
        await setDoc(doc(db, "verificationRequests", state.user.uid), {
          uid: state.user.uid,
          username: p?.username || "",
          name: p?.name || "",
          note,
          status: "pending",
          createdAt: serverTimestamp(),
          reviewedAt: null,
        });
        toast(t("Blue tick ki request bhej di gayi!"));
        paint();
      } catch (err) {
        toast(friendlyError(err), true);
        e.target.disabled = false;
      }
    };
  };
  // paint async hai — galti unhandled rejection bankar
  // baar-baar toast na bane, yahin dostana message do.
  paint().catch((err) => {
    if (body.isConnected) {
      body.innerHTML =
        `<div class="form-error">${esc(friendlyError(err))}</div>`;
    }
  });
}


// Header naam par long-press: seedha naam badalne ki setting.
// Ye blue-tick feature hai; tick na ho to wahi modal khulega
// jahan request bheji ja sakti hai.
export function openHeaderNameModal() {
  const p = state.profile;
  if (p?.verified !== true) { openVerificationModal(); return; }
  const { root, close } = openModal(`
    <div class="modal-title">${icon("edit")} ${t("Header me dikhne wala naam")}</div>
    <div class="field"><label>${t("Header me dikhne wala naam")}</label>
      <input class="input" data-header-name-only maxlength="24"
        value="${esc(p.headerName || "")}" placeholder="YARI" />
      <div class="hint">${t("Khaali chhodo to YARI dikhega.")}</div></div>
    <div data-header-name-error></div>
    <button class="btn btn-primary btn-block" data-header-name-save>${t("Save karo")}</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">${t("Cancel")}</button>`);
  const input = $("[data-header-name-only]", root);
  const save = async () => {
    const btn = $("[data-header-name-save]", root);
    btn.disabled = true;
    try {
      const headerName = input.value.trim().slice(0, 24);
      await updateDoc(doc(db, "users", state.user.uid), { headerName });
      if (state.profile) state.profile.headerName = headerName;
      toast(t("Setting save ho gayi."));
      close(); state.refresh();
    } catch (err) {
      $("[data-header-name-error]", root).innerHTML =
        `<div class="form-error">${esc(friendlyError(err))}</div>`;
      btn.disabled = false;
    }
  };
  $("[data-header-name-save]", root).onclick = save;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
  });
  setTimeout(() => { input.focus(); input.select(); }, 60);
}
