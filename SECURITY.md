# YARI — Security Plan and Review Status

Status: **pre-launch. Do not treat this as a professional security
audit.** This document records the security requirements, the risks
found in a code/rules review, what was fixed in code, and the open
items that need an independent professional review before a public
launch beyond a small friends circle.

No secrets or personal details are recorded here. Public web config
values (Firebase web API key, media cloud name, unsigned upload
preset) are identifiers the browser must know; they are not secrets,
and security must come from rules and server-side checks, not from
hiding them.

## 1. Assets to protect

1. User accounts (login, password reset, session, devices).
2. Private chats and groups (text, media, membership).
3. Media files (photos, videos, voice, documents, stories).
4. The database (profiles, posts, stories, reports, settings).
5. Administrative access (who is admin, what admin can do).
6. Service availability (abuse, spam, cost).

## 2. Security requirements

- Only signed-in users can read app data; nothing is world-readable
  except the static site files themselves.
- A user can only modify their own profile, and can never grant
  themselves privileges (admin, verified badge, un-ban).
- Chat/group data is readable only by members (and admin).
- Private settings, blocked lists, starred messages and chat
  preferences are readable only by the owner (and admin).
- Reports are readable only by admin; the reported user is never
  told who reported them or who acted.
- Admin identity must not leak through data other users can read.
- User-supplied text must never execute as code in another user's
  browser (XSS), and user-supplied links must never use dangerous
  URL schemes.
- Media links must not be guessable secrets; download permission is
  a product rule, not a security boundary, and must be described
  honestly as such.
- Abuse (spam, oversized documents, fake
  notifications) must be limited by rules, not only by the UI.
- Deleted/expired content must actually leave the database on the
  documented schedule (stories 24 h, chat retention 1–15 days).

## 3. Current architecture (summary)

- Static PWA on GitHub Pages; Firebase Auth + Firestore; media
  on a Cloudinary account via unsigned uploads; no custom server.
- Firestore rules are the main authorization layer. The admin panel
  is lazy-loaded only for admins, but hiding UI is not security —
  rules enforce admin-only actions.
- Local-first cache on each device (Firestore persistent cache).

## 4. Risks found and fixed in code (v1.6.0 review)

| Area | Finding | Fix |
|---|---|---|
| Group membership | Any member could remove other members or rewrite the admin list via a direct database write | Rules: members can only be added, or you remove yourself; only group admins remove others or change admins; `createdBy`/`type` immutable |
| Messages | A non-sender member could change another member's message media/type; sender could rewrite identity fields | Rules: sender/media/type/timestamp immutable; non-sender may only touch reactions/read/deleted-for/viewed/poll/keep flags |
| Posts | Author could change audience/media after posting; others could rewrite the whole likes list | Rules: author/audience/media immutable; likes/comment count change by at most one |
| Document size | No size limits — one account could write huge documents and abuse the database | Rules: text/name/bio/note size caps on profiles, messages, posts, comments, stories, notifications, reports, announcements |
| Media URLs | A crafted document could point media at an arbitrary external URL (tracking, dangerous schemes on download) | Rules: media URLs must be empty or on the media CDN domain (profile photo may also be the Google avatar domain) |
| Notifications | Any signed-in user could create fake notifications of any type/content | Rules: fixed type list, size caps, cannot notify yourself, `read` must start false |
| Friend requests | Request document id was not tied to sender/recipient | Rules: id must be `sender_recipient` |
| Blue tick | Request could carry a spoofed username; 7-day retry after rejection was UI-only | Rules: username must match the real profile, timestamps must be server time, retry blocked for 7 days in rules; approve/remove now atomic (batch) |
| Invite codes | Group invite codes used a non-cryptographic random source and were 8 chars | Crypto-random 12-char codes |
| Browser hardening | No Content-Security-Policy | CSP meta tag (self + Firebase/Google Fonts/media CDN only) and `referrer: no-referrer` |

Already in place before this review: `esc()` escaping on all
user text rendered via `innerHTML` (spot-checked across chat, feed,
profile, admin, notifications), social-link URL validation
(dangerous schemes and embedded passwords rejected, re-validated on
render), username/email list queries blocked (single get only),
announcements cannot carry the admin uid, verified/banned flags
admin-only, banned users cannot create content, story/post
visibility enforced in rules, view-once not forwardable/star-able.


## v2.0.0 review additions

- Admin creation/removal is now owner-only in rules
  (`admins/{uid}.role == "owner"`); the owner document cannot be
  deleted or demoted from the app, only from the Firebase Console.
  The Admin Panel additionally re-authenticates (password or
  Google) when opened, unlocking for 30 minutes.
- Reservation squatting closed: a username reservation can only be
  created in the same transaction as a profile using that username.
- Field-level write tightening: message reactions/read receipts/
  poll votes, post likes and story viewers can only be changed for
  oneself; notification recipients can only flip `read`; device
  session documents are shape-checked; private-state lists are
  size-capped; conversation creation is size/type checked; a locked
  group accepts messages only from group admins (or app admin).
- New collections: `appConfig` (maintenance flag, signed-in read,
  admin write, shape-checked) and `adminAudit` (admin-only read and
  create, shape-checked) for an admin action log.
- Verified-only data (header name, tick colour, pinned post,
  featured post, longer stories) is enforced in rules against the
  profile `verified` flag, which only admin can change. A frozen
  (read-only) account is enforced like a banned one for creating
  content, and users cannot unfreeze themselves.
- Still open (unchanged): no end-to-end encryption, unsigned media
  upload abuse without a server, App Check / API-key restrictions,
  independent professional rules review before public launch.


## v2.1.0 review additions

### "SQL injection" — why it does not apply here, and what does

YARI has no SQL database and builds no SQL query strings.
Data lives in Cloud Firestore (a NoSQL document database) and is
reached through the Firebase SDK, which sends structured,
parameterised requests — user text is always data, never query
syntax. Classic SQL injection therefore has nothing to inject
into. The equivalent real risks for this architecture are:
Firestore security-rules mistakes (authorization), cross-site
scripting (XSS) in rendered user content, credential stuffing /
password guessing, session theft, and abuse of the unsigned
media-upload preset. The controls below address those; they do
not make the app "unhackable", and the open risks in section 5
still apply.

### Password guessing / cracking

- Passwords are verified by Firebase Authentication and stored
  by Google as salted hashes; the app never stores a password.
- New and changed passwords must be at least 8 characters with
  both letters and numbers. A built-in list of common and
  leaked-style passwords (including local name patterns) is
  refused, as are repeated/sequence passwords and passwords
  containing the user's name, username, or email prefix.
  Existing accounts are not forced to change a weaker password
  at login (to avoid lockouts); the rule applies on change.
- Login lockout on the device: after 5 wrong-password attempts
  for the same username/email, further attempts wait 30 seconds,
  doubling each time up to 15 minutes. A correct login clears
  the counter. Only a hash of the identifier is kept locally.
  Honest limit: this is a per-device control and can be bypassed
  from another device/browser; Firebase Auth's own server-side
  throttling is the stronger layer, and App Check (section 5)
  would strengthen it further.
- Password-reset emails are limited to 3 per hour per email on
  the same device, on top of Firebase's own limits.
- Device/session checks remain: at most 3 signed-in devices per
  account (5 for blue tick members), removable from Settings,
  and the Admin Panel needs a fresh confirmation after the app
  is closed (it no longer re-asks while the app stays open;
  the unlock lives only in page memory, never in storage).

### XSS and CSP

- User content is escaped (`esc()`) before insertion into HTML,
  including the new group sender name/username in chat bubbles.
  Social links are re-normalised on render and dangerous schemes
  (`javascript:`, `data:`, embedded passwords) are rejected.
- The three inline scripts were moved to `js/early.js`, so the
  Content Security Policy `script-src` no longer contains
  `'unsafe-inline'`; `object-src 'none'` was added. `style-src`
  still allows inline styles because the UI uses inline style
  attributes; scripts are the higher-risk surface and are now
  restricted to the app origin and Firebase's CDN.

### Rules audit (v2.1.0)

`firestore.rules` was re-read end to end. No rule change was
needed for v2.1.0: admin creation/removal stays owner-only,
`verified`/`banned`/`frozen` cannot be self-changed, private
state (email, settings, blocked list) stays self+admin only,
invite codes cannot be retargeted, group/message/post/story
writes stay field-checked, and media URLs stay restricted to
the media CDN. Cosmetic blue-tick features added in v2.1.0
(snowfall, gallery wallpaper, brightness) live in the user's own
private settings; they grant no data access, so they are gated
in the app and display layer rather than in rules (a rules gate
there could break settings saves for accounts that set a custom
wallpaper before the feature became blue-tick-only).

## 5. Open risks — need decisions / professional review

These are **not fixed** and must be resolved or explicitly accepted
before public launch:

1. **No end-to-end encryption.** Chat content is readable by the
   project owner/admin (Admin Panel and Firebase Console). This is
   a product decision that must be disclosed to users plainly.
   E2EE would be a major redesign.
2. ~~Email addresses readable by any signed-in user.~~ **Fixed in
   v1.6.1:** email moved to the private state document
   (`users/{uid}/private/state`, owner + admin only). New profiles
   never write email to the public profile; rules reject adding or
   changing email there. Existing profiles are migrated and scrubbed
   on first login with the new version (private copy first, then
   public fields deleted — no data loss). Until a given user logs in
   with the new version, their old public email remains until
   scrubbed; admin can also scrub manually in the Console. The
   `emails/{emailLower}` reservation remains get-only (no listing),
   so an attacker who already knows an email can confirm it is
   registered, but cannot enumerate emails.
3. **Unsigned media uploads (partially mitigated v1.6.1).** Anyone
   who extracts the public preset can still upload directly to the
   media account, bypassing the app, and host abusive content. **This cannot be fully closed without a server**
   (signed uploads). App-side mitigations now in place: strict
   type allowlist (photo/video/voice/document only; executable,
   script, HTML and SVG rejected), file-signature sniffing before
   upload, per-device upload rate limit, rules accept media URLs
   only from the
   app's own media cloud, and rules cap `fileSize` per type.
   Owner dashboard steps (do these): Cloudinary Console → Settings
   → Upload → open the unsigned preset → set allowed formats to
   jpg,png,gif,webp,mp4,mov,webm,mp3,m4a,ogg,wav,pdf,txt,zip,doc,
   docx,xls,xlsx,ppt,pptx → set max file size (e.g. 100 MB) and
   folder restriction if offered → Settings → Security: enable
   "Strict transformations" if available → Dashboard/Usage: set
   usage alert emails → review
   the Media Library monthly for foreign uploads and delete them.
4. **Media links are public to anyone who has them.** Download
   permissions only hide buttons. Deleted/expired story media files
   can remain on the media CDN after the database document is gone.
5. **No App Check / API-key referrer restriction verified.** The
   Firebase web config is public by design; without App Check and
   HTTP-referrer restrictions, third parties can call the project
   APIs directly (rules still apply, but abuse risk rises).
   Owner steps: (a) API key — Google Cloud Console → APIs &
   Services → Credentials → the browser key → Application
   restrictions: HTTP referrers → add only the app's own domains
   (the GitHub Pages domain and localhost for testing) → API
   restrictions: limit to the Firebase APIs actually used.
   (b) App Check — Firebase Console → App Check → register the web
   app with reCAPTCHA v3 (free), add the site key to the app,
   monitor first, then enforce for Firestore/Auth. Enforcing
   without testing can lock out real users, so monitor → enforce
   in that order. Neither step is done yet.
6. **Rate limiting is partial.** Rules cap sizes and shapes, but
   there is no per-user rate limit on messages/posts/requests
   (Firestore rules alone cannot count recent writes cheaply).
   Post limits (10/week) are app-level only. Spam/abuse at scale
   needs server-side enforcement.
7. **Admin is a single point of total control.** One admin account
   can read/delete everything; there is no audit log of admin
   actions, no second-admin approval, and no MFA requirement
   enforced by the app. Admin account compromise = full compromise.
   The app URL/repo name also makes the owner guessable; a custom
   domain or separate admin username is an owner decision.
8. **Presence heartbeat.** Frequent heartbeat writes add backend load; monitor usage as the user base grows.
9. **Account recovery limits.** Username-only legacy accounts depend
   on the linked-email flow; admin cannot delete Auth accounts from
   the panel (Console only). No in-app account deletion flow has
   been reviewed for data-erasure completeness (media CDN files,
   other users' caches, exports).
10. **No independent penetration test, no rules unit tests in CI.**
    Rules changes are reviewed by reading, not by an automated
    emulator test suite. This is the biggest process gap. Manual
    rules test checklist (run in the Firebase Rules Playground or
    emulator after every rules change): (1) signed-out read/write
    denied everywhere; (2) user cannot set own verified/banned or
    create admins doc; (3) non-member cannot read/write chat or
    messages; (4) member cannot remove others or edit others'
    messages; (5) private state readable only by owner/admin,
    email not present in public profile; (6) new profile without
    private email + reservation rejected, with email in public
    profile rejected; (7) media URL from another cloud/domain
    rejected, oversized fileSize rejected; (8) blue-tick request
    spoof/retry rules; (9) reports/announcements privacy;
    (10) banned user cannot create content.

## 6. Acceptance criteria before public launch

- [ ] Independent professional review of Firestore rules + auth
      flows, with findings resolved or formally accepted.
- [ ] Rules emulator tests covering: privilege escalation
      (verified/banned/admin), non-member chat access, group
      membership tampering, message tampering, private-state
      isolation, report/announcement privacy, blue-tick flow.
- [x] Email exposure fixed (v1.6.1 private-state split; existing
      users scrubbed on first new-version login).
- [ ] Media upload abuse mitigations enabled in the media
      dashboard (preset restrictions + alerts), or signed uploads.
- [ ] App Check enabled and API-key referrer restrictions set.
- [ ] Admin account hardened (strong password, MFA on the Google
      account, recovery options checked); admin-action audit log
      considered.
- [ ] User-facing privacy disclosure matches reality (no E2EE,
      admin can access data, media links public, retention rules).
- [ ] Abuse/rate-limit plan for growth beyond a friends circle,
      including usage monitoring and alerts.
- [ ] Account deletion and data-export flows tested end to end.

## 7. Recommendation

Safe to keep using with the current small friends circle, where the
owner is trusted and users know each other. Email exposure is fixed
in v1.6.1. **Still not ready for a public launch** until the
remaining acceptance criteria are met — especially the independent
rules review, media dashboard restrictions, and App Check.


## Push notifications (FCM) — status and exact steps

Current state (v1.9.0): system notifications use the Notification
API + service worker `showNotification` and only fire while the app
is open or in a background tab; the app-icon badge uses the Badging
API where supported. There is **no** background push when the app is
fully closed, and no fake push is presented as real.

To add true Firebase Cloud Messaging push later:

1. Firebase Console → Project settings → Cloud Messaging → Web
   configuration: generate a Web Push certificate (VAPID key pair).
   The public VAPID key may ship in client code; the private key and
   any FCM server credential must never enter this repo.
2. Add the `firebase-messaging` module and a dedicated
   `firebase-messaging-sw.js` service worker (separate from the app
   shell worker), request permission from a user tap, and store each
   device's FCM token in that user's private state
   (`users/{uid}/private/state`) — never in the public profile.
3. Send pushes only from a trusted server: a Cloud Function or
   another small backend holding the
   FCM credentials, triggered on notification-document creation.
   The sender must re-check recipient preferences/blocked state
   server-side; client-side filtering alone is not a security
   boundary once a server sends.
4. Prune dead tokens on `registration-token-not-registered` errors,
   rate-limit sends per sender, and keep payloads free of private
   message text unless the user opted in (lock-screen exposure).
5. Re-run the rules test checklist after adding token storage, and
   verify a token cannot be read or overwritten by another user.

## v2.1.1 review additions — password storage audit

### Where passwords live (audited v2.1.1)

- The app never stores a password anywhere: not in Firestore
  (no password field exists in any document), not in
  localStorage/sessionStorage/IndexedDB, not in logs or console
  output, and not in this repository. Password form fields are
  not captured into UI state, so they are not kept in memory
  across re-renders either. A repository-wide search for password
  handling confirms passwords are only passed directly to
  Firebase Authentication calls (sign-in, sign-up, link, update,
  re-authenticate).
- Firebase Authentication stores passwords server-side as salted
  scrypt hashes (Google's modified scrypt with per-user salt).
  Hashing is one-way: the original password cannot be recovered
  from the hash by anyone — not by other users, not by the app
  admin, not by the project owner, and not by the developer.
  There is no "view password" anywhere; the only remedy for a
  forgotten password is a reset email that sets a new one.
- Google sign-in users must now create a strong password on
  first login (existing Google users on their next login) before
  the app opens; only logout is offered instead. It is linked to
  the same Firebase account (`linkWithCredential`), so email +
  password login works alongside Google and the account does not
  depend on Google alone. Accounts that already have a password
  provider are never asked again. If the email already belongs
  to a different login account, linking is refused with a clear
  message rather than silently merging accounts.
- The strong-password policy (minimum 8 characters, letters and
  numbers, common/leaked list refused, name/username/email
  refused) is enforced at every in-app point where a password is
  set — sign-up, Google password creation, adding an email
  login, and password change — with a live strength meter.
  Honest limit: password reset completes on Firebase's hosted
  page, outside the app, so the meter/policy cannot run there;
  Firebase's own minimum (6 characters) applies to reset-chosen
  passwords unless a stricter password policy is configured in
  the Firebase console (Authentication → Settings → Password
  policy, where available on the plan).

## v2.2.0 review additions — password reminder, reset, uploads

- Legacy-password reminder: a hash cannot reveal password
  strength, so accounts created before the strong-password policy
  (and without the private `passwordPolicyVersion` flag) see a
  reminder with Change now / Do it later (7-day snooze in private
  state). Changing the password under the new rule sets the flag
  and ends the reminder. New accounts are flagged at creation.
- Forgot password works from both login tabs using the account
  email. The response is identical whether or not an account
  exists for that email (no account enumeration), attempts are
  counted before sending, and reset emails stay rate-limited per
  device on top of Firebase's own limits.
- Every gallery photo (profile, cover, wallpaper) is size- and
  type-checked before cropping, and the cropped result is capped
  too, so oversized uploads are refused with a clear message.
- Public documentation and normal UI no longer state backend
  capacity or plan quotas; usage estimates remain admin-panel only.

## v2.4.0 notes

- Profile details moved to `users/{uid}/details/profile`, readable
  only by the owner, an admin, friends, or anyone when the profile
  is public. Writes are owner/admin only with field caps.
- Admin username change can create the new username reservation;
  the old reservation is kept as a tombstone because username
  login uses an internal email derived from the old username.
- A user can delete their own old email reservation only when a
  new reserved email is already in place in the same write.
- `searchGrams` on the profile document enables name search
  beyond prefixes; it is capped at 220 entries and search results
  are filtered client-side, so forged grams gain nothing.
- Message `readAt` seen times: a member can only set their own
  entry, and only to the current server time.
- Disappearing-message queries are split so expired documents
  cannot stall a whole chat query; starred/pinned messages stay
  readable past the retention cutoff.

## v2.3.0 audit-fix release

- Private-profile details (about/bio/cover/social links) are kept
  out of the public profile document while the profile is private.
  Friends therefore no longer see those details on a private
  profile; a friend-readable document would need a new rules match.
- Group creation/additions require friendship; blocking is enforced
  in rules for DMs, requests, notifications, likes, comments and
  story views. Notifications must match a real event. Write
  cooldowns are enforced through private-state timestamps.
- Invite codes are group-admin only, expire within 7 days and have
  a maximum use count. Device sessions use fixed slots in rules.
- Email verification and self-service account deletion are
  available. App Check is still recommended before any wider
  launch; enable it in the Firebase console and register the web
  app. There is no end-to-end encryption, and unsigned media
  uploads cannot be fully locked down without a server.

## v2.4.1 notes

- UI-only fixes (bubble contrast, reaction tap, download button, header size, recording bar). No rules change.

## v2.7.0 notes

- Admin re-authentication now tries the account's actual password-provider emails (including the username-login email) before the linked email, and offers Google confirmation when that provider exists.
- Firestore rules block video messages and video/text-only posts. New posts require 1–3 Cloudinary image items. Story video is the only video exception: Cloudinary video URL, duration at most 15 seconds, file size under 100 MB, and expiry within 24 hours (plus the existing one-hour clock allowance) for every account.
- External post links do not bypass Firestore permissions; friends-only captions/photos are not included in external share text.

## v2.6.1 notes

- UI-only header/navigation cleanup. No rules change.

## v2.6.0 notes

- Rules hardening: banned-account re-creation bypass closed, ghost-identity writes blocked, email reservation binding, group consent/admin-only changes, fake system/notification/report binding, maintenance write gate, append-only admin audit, collection-group admin reads.
- Admin notifications no longer carry the admin uid. Residuals remain: no end-to-end encryption, unsigned media uploads, App Check and independent review pending; rules must be compile-checked in the console/emulator before publishing.

## v2.5.0 notes

- Error messages shown to users are mapped to friendly text; raw
  SDK/browser error strings are not displayed. No rules change.
- The admin module is never cached by the service worker and is
  always fetched from the network.

## v2.9.0 notes

- Mention privacy (`everyone` / `friends` / `none`) lives in the public privacy mirror so the client and Firestore rules can both enforce it. Content documents store at most five mentioned uids; rules validate each recipient's policy on create and on mention-changing edits.
- Mention notifications are bound to the real chat message, post, story or comment, require the recipient to be in that content's mentions list and able to view it, and must be sent within two minutes of creation or edit. Blocked users still cannot notify each other.
- Rich text rendering escapes user text first and only linkifies http(s)/www URLs with `rel="noopener noreferrer"`; mentions only become profile buttons for resolved users allowed by the stored mentions list.

## v2.9.1 notes

- Message-batch hardening against legacy-document poisoning: private-state updates touching only `rl*At` fields and conversation updates touching only preview/unread no longer re-validate the whole legacy document, so one stale field cannot block chat sending for an account. Rate-limit monotonicity, preview/unread checks and blocked-DM checks still apply on those paths. Client retries the message with its rate-limit write if the full batch is permission-denied.

## v2.9.3 notes

- Chat-send hardening: legacy/corrupt `rl*At` values no longer error the rate-limit check, a legacy `locked` flag on a DM (or a missing `admins` field) no longer blocks messages, blocked-list and profile/maintenance checks use single cached document accesses, and the conversation-preview path no longer duplicates the message rate-limit check. Group lock, blocked-DM, banned/frozen, ghost-profile and maintenance gates remain enforced.

## v3.0.1 notes

- Query-poison sweep: story read no longer excludes expired stories for their audience/public (client hides and sweep-deletes them; until the sweep runs, the audience could read an expired story via the API — same accepted trade-off as chat messages in v2.9.4), and comment read follows only the parent post's visibility. One legacy document can no longer deny a whole list query.
- Private-state updates touching only the password-policy flag, reminder snooze or lastSeen skip whole-document re-validation, so a legacy private document cannot block marking a strong password as set.

## v3.0.2 notes

- Message-batch rule checks were reduced (blocked list reads private state first; preview/rate-limit branches no longer repeat profile/maintenance checks). The main gate remains message creation (profile, banned/frozen, maintenance, membership, block, rate limit).
- Older clients sending `keepForever: false`, no `mentions`, or `expiresAt: null` remain accepted alongside the current client shape.

## v3.0.3 notes

- The admin module is included in the atomic app-shell cache to prevent mixed old/new code on phones. It still executes only after admin login, contains no admin identity or secret, and all admin access remains enforced by Firestore rules and password re-authentication.

## v3.0.4 notes

- Admin unlock on phones: proper form (keyboard Go/autofill), error shown above the button with its code, no autofocus covering the button, trailing-space password retry, and the app version shown on the lock screen so a stale cached client is visible.

## v3.0.5 notes

- Optimistic media bubbles are local-only until upload finishes; the pending bubble reuses the final message document id, and no media URL is written to Firestore before the upload completes. Original-quality upload behaviour is unchanged.

## v3.0.6 notes

- Story read rule: a `friends`-visibility story is readable by an actual friend (friendship document check) even when the stored audience array missed them; `private` stories remain author-only and `public` behaviour is unchanged. The client additionally queries friends' stories by author (visibility bound to `friends`, so private stories never enter that query) and the author client repairs its own active stories' audience. Rules publish required.

## v3.0.7 notes

- Admin error reporting now includes a stage and error code (import/reauth/render/data/listener) on the admin's own screen only, and the panel shell remains available when a tab's data fails. Re-authentication and Firestore rules enforcement are unchanged; no admin identity or secret is added. No rules publish required.

## v3.0.8 notes

- Update/cache recovery only: version-mismatch cache clearing removes only this app's own `yari-` caches and its service worker registration; user data, settings and login are untouched. No rules publish required.

## v3.0.9 notes

- `emailOutbox` is admin-only in Firestore rules, with an important-event type allowlist, bounded fields, append-style creation and status-only updates. Recipients cannot read the queue.
- Email templates identify the sender only as YARI and do not name an individual. Custom message text has the word "admin" replaced before queueing.
- No mailbox password or private email-provider key belongs in this repository. The EmailJS public key/service/template identifiers are public routing identifiers; restrict the EmailJS account/template to the YARI origin where the provider allows it.
- Firebase Authentication owns password-reset and verification email delivery. Template wording/sender name must be configured in Firebase Console; client code cannot change those templates. Rules publish required.
