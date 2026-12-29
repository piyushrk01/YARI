# YARI — A Private Social App for Friends

**YARI** is a social networking and messaging web app built for a small,
closed circle of friends: private and group chat, photos, voice
messages, a friends-only feed, and 24-hour stories. It runs in the browser
as an installable Progressive Web App (PWA) — no app store required — and
can be added to a phone's home screen like a native app.

- **Platform:** Progressive Web App (PWA) — Chrome and modern mobile browsers
- **Hosting:** Any static host (for example GitHub Pages); no build step
- **Backend:** Firebase Authentication + Cloud Firestore
- **Media:** Cloudinary — stored and downloadable in original quality
- **Data model:** Local-first — data lives on the user's device first, then syncs
- **Current version:** 3.0.9

> This repository contains **only code and the website**. User data —
> chats, photos, passwords — is never stored in this repo.

---

## What is YARI?

On large public social networks, anyone can find and watch you. YARI is the
opposite: a **closed, private circle** containing only the people you have
accepted as friends. There are no public strangers by default — just
friends, their chats, their photos, and their stories.

| Part | Role |
|---|---|
| **Browser PWA** (this repo) | The whole app — screens, chat UI, feed, stories, admin panel. Served as static files. |
| **The user's device** | Local cache of chats, messages, and viewed photos (IndexedDB). Old chats open offline. |
| **Firebase** | Login and real-time sync (Firestore), so messages reach a friend's phone. |
| **Cloudinary** | The **original** photo/voice/file and story video. Previews are lightweight; downloads are always the original file. |

---

## Features

### Accounts — three ways to sign in

All three work fully, and settings (language, theme, privacy) are saved and
restored identically across them:

1. **Username + password** — name, a **unique username**, an **email
   (required)**, and a password of your choice (letters, numbers, symbols —
   anything, minimum **6 characters**, a Firebase requirement). The same
   email and password are linked to the account, so email + password login
   also works afterwards.
2. **Email + password** — a real email account, with a **password-reset
   email** available from the login screen.
3. **Google sign-in** — one tap with a Google account (popup, with a
   redirect fallback where popups do not open).

- **Email is required for every user**, new or old. It is saved in the
  private state document (`users/{uid}/private/state`, readable only by
  the owner and admin — never in the public profile), and one email can
  belong to only one
  account (enforced with an `emails/{emailLower}` reservation document).
  First-time email/Google users pick a unique username and name, then go
  straight into the app.
- **Existing users without an email** on their profile see a mandatory
  "Add your email" screen after login; the app does not open until it is
  saved (logout is the only way out). For older username accounts the app
  also tries to link the email and password so email login works; if
  linking is not possible (for example the email already belongs to
  another login account), the email is still saved and the app clearly
  says email login will not work.
- **Device limit:** one account can be used on at most **3 devices** at a
  time (**the admin is exempt**). A fourth device gets a clear message —
  log out elsewhere or free a slot under Settings → **My devices**; a
  removed device is logged out with a message. Logging out frees the slot,
  and devices inactive for 30+ days stop counting. The Admin Panel can
  view and reset a user's devices.
- Usernames are unique case-insensitively (`Alex` and `alex` are the same
  username), whichever sign-in method is used.
- Login is remembered on the device; the password can be changed in
  Settings and reset by email from the login screen (Google accounts have
  no password).
- Profile photo, cover photo, **bio**, and **about/status** text. Photos
  are picked from the **gallery** with a crop preview (drag + zoom) —
  circular for the profile photo, wide for the cover — by tapping the
  cover/photo (camera button) or via Edit profile. Only profile/cover
  photos are lightly compressed (profile max ~800px, cover max ~1600px,
  JPEG quality 0.85) so they load fast; chat/post/story media stays
  original quality. With Cloudinary configured, the photo is saved to the
  account and visible to friends; without it, the photo stays on that
  device only (the app says so clearly).
- **Pronouns and social media links:** Edit profile has one
  highlighted "Bio and social links" card — bio, pronouns, then the
  "Other social media links" section (an empty link row is shown up
  front, and the profile's "Bio + social links" button opens Edit
  profile scrolled straight to that card). Choose the
  platform (Instagram, GitHub, Facebook, YouTube, X, LinkedIn,
  Telegram, WhatsApp, Snapchat, Spotify, or a generic website), paste
  the link below it, up to 5 links. On save, each link gets that
  platform's small icon automatically; the platform is also detected
  from the link's domain, so an `instagram.com/...` link always gets
  the Instagram icon. Links show on the profile as icon + handle and
  open in a new tab. On a private profile, non-friends do not see the
  bio, pronouns, or social links (same as the about text). Only
  `https://` links are accepted (`https://` is added automatically if
  missing); dangerous schemes such as `javascript:` are blocked.
- **Profile layout:** left-aligned professional header — avatar overlapping
  the cover on the left with compact, tappable **Friends / Posts** counts
  beside it (Friends opens the friends list, Posts scrolls to your
  posts), then name, username/pronouns, small public/private and online
  chips, about, bio, and social links, all left-aligned. The joined date
  is not in the header; it is shown at the very end of Settings.
- **Logo tap refresh:** tapping the YARI logo in the header refreshes
  fast without reloading the page — data re-syncs, the current tab
  re-renders, and the view scrolls to the top.
- **Refresh restore:** refreshing reopens the same tab/chat/profile you
  were on (the route is remembered on the device and in the URL hash,
  e.g. `#/chat/...`). Logout clears it, and a different account never
  restores someone else's route.

### Themes and dynamic UI

A phone-first design with **9 themes** (Settings, or the palette button):

| Theme | Type |
|---|---|
| Midnight | Dark |
| AMOLED Black | Dark (pure black, battery friendly) |
| Ocean | Dark |
| Sunset | Dark |
| Forest | Dark |
| Pearl | Light |
| Rose | Light |
| Glass | Dark (frosted glass over a colour gradient, adjustable transparency) |
| Flow | Dark (colours smoothly flow; off with reduced motion) |

Animated gradient accents, a rotating story ring, smooth tab/chat/modal
transitions, and message entrance animations — all driven by the theme's
accent colors, using transform/opacity only, and fully respecting
`prefers-reduced-motion`. The choice is saved on the device and in the
account.

### Chat wallpapers and fonts

- **10 built-in chat wallpapers** (Midnight gradient, Ocean waves, Sunset,
  Forest, Galaxy, Geometric, Dots minimal, Paper light, Neon grid, Floral)
  plus the theme default — Settings → **Chat wallpaper** or chat info,
  with live previews. All are code-generated gradients/patterns, no
  external images, with a readability scrim behind messages.
- **Your own gallery photo as wallpaper**, cropped (drag + zoom). With
  Cloudinary configured it syncs to all your devices; without it, it stays
  on that device (noted in the UI).
- **16 font styles:** Simple (default), Rounded friendly (Nunito), Elegant
  serif (Playfair Display), Handwritten (Caveat), Typewriter (Space Mono),
  Bold display (Baloo 2), Poppins, Inter, Lora, Dancing Script, Oswald,
  Rubik, Merriweather, Pacifico, Quicksand and JetBrains Mono.
  Settings → **Font**, with previews that load as you scroll; the whole
  app and chat messages use it. Only the chosen/previewed font loads from
  Google Fonts, always with a Devanagari fallback.
- **Font size:** 0.9x / 1x / 1.15x / 1.3x in Settings → **Font**,
  applied across the whole app and persisted like other settings.
- Wallpaper and font preferences persist with the rest of your settings,
  on device and account.

### Language and settings that always persist

- The **default language is English**. Users can switch to **English /
  हिन्दी (Hindi, Devanagari) / Hinglish (Roman Hindi)** in Settings or on
  the login screen — the entire app (chat, feed, settings, admin panel,
  dates and times) follows.
- **Settings always persist:** language, theme, privacy (public/private
  profile, last seen, appearing in search), notification preferences, and
  chat preferences (Enter to send, read receipts, disappearing-message
  default, chat retention default, media auto-download) are saved **on the
  device and in the account**. Log out and in any number of times, or log
  in on another phone — the same settings are there. The most recently
  changed copy wins.
- "Clear local data on this device" removes cache/drafts but keeps
  language/theme preferences on the device.

### The friends circle

- Search users by name or username; send, accept, or reject friend requests.
- Friends list with **online / last seen**. Presence is fast: while the
  app is on screen it sends a heartbeat every 10 seconds, and closing or
  backgrounding the app marks the user offline immediately (if the app is
  killed and that write cannot go through, a heartbeat older than
  18 seconds also counts as offline). The Settings → Privacy
  "Show last seen" toggle controls it: ON means everyone can see your
  online/last-seen status, OFF means nobody else can (you always see your
  own status). With it OFF, no presence data is written to the public
  profile at all.
- **Block / unblock** anyone.

### Chat (private and group)

- Real-time text messages, typing indicator, read ticks, unread counts.
- **Photos in original quality** (up to 3 at a time; video is not allowed in chat) — no compression. The receiver
  gets a preview plus an **"Original download"** link for the untouched file.
- **Captions** on photos, and a **view-once** option (opens once,
  then never again, with no download link; screenshots still cannot be
  prevented in a browser).
- **Voice messages** — tap the mic, speak, send; they play inside the chat.
- **Documents/files** (PDF, zip, anything) with their original filename.
- **Polls** — a question with up to 6 options, live results for everyone.
- Reply, emoji reactions, edit, delete (for me / for everyone), pin,
  **star**, and **forward** to another chat or group.
- Chat list: **search, pin chat, archive, mute, mark unread, clear/delete
  chat (for me only)**.
- **Disappearing messages** per chat: off / 24 hours / 7 days.
- **Chat retention (automatic deletion):** messages in every chat are
  auto-deleted after **1 / 3 / 7 (default) / 15 days**. There is
  deliberately **no "never delete" option** (15 days maximum). Set per chat in chat info
  (in groups, only a group admin can change it); the default for new
  chats lives in Settings → Chat. **Starred and pinned messages are never
  auto-deleted.** Twenty-four hours before deletion, a warning banner in
  the chat shows the **exact date and time**, with a **PDF download**
  button (save the whole chat as PDF) or "Let it delete". Shortening the
  retention gives old messages a 24-hour grace period. Where a
  disappearing timer and retention both apply, the shorter one wins.
  Expired messages are deleted from Firestore when the chat is opened
  (the security rules enforce the same, including starred/pinned
  protection).
- **Chat PDF export** from chat info: names, dates/times, messages, photo
  previews with original-download links, via the browser's "Save as PDF".
- **Media auto-download** (Settings → Chat, off by default): incoming
  photos save to the device automatically, with a "Wi-Fi only"
  option. Honestly noted in the UI: browsers sometimes block downloads
  without a tap, and files may land in the Download folder rather than
  the gallery.
- In-chat search and auto-saved drafts.

Media limits: photo **25 MB**, document **25 MB**, voice **10 MB**.
Video uploads are allowed only in stories (see below).

### Groups

- Name, photo, **description**, add/remove members, multiple admins.
- **Invite link / code** — an admin creates a link; friends join by
  opening it or entering the 8-character code. Nobody can enter without
  the correct code (enforced by the security rules).
- Polls, voice and photos — all chat features; mute, leave, and
  group deletion for admins.

### Feed and stories

- **Feed:** photo posts with **1–3 photos** (original quality, with
  download links), likes, comments with replies, and sharing inside the
  app or to other apps with a copyable post link. Video and text-only
  posts are not allowed. Each
  post is **Public** (all signed-in users) or **Friends only** — chosen in
  the composer, defaulting from your profile privacy.
- **Post download permission (the user's choice):** for every post, choose
  who may download the original photos — **Friends only / Anyone /
  No one**. Chosen in the composer; the default comes from Settings →
  Privacy (**"Who can download my posts?"**) and persists on device and
  account. Changing it from a post's **three-dot menu** also makes it the
  default for new posts. Older posts without the field count as
  friends-only. Your own posts are always downloadable by you. **The
  admin can download every post/story/media — but only from the Admin
  Panel** (original-download links there for posts, stories, and chat
  messages, whatever the permission). In the normal feed/story/chat the
  admin is bound by the same permission as everyone else — deliberately,
  so no user can tell who the admin is. This restriction is app-level
  (it shows/hides the button); anyone holding the direct Cloudinary link
  can open the file.
- **Public / private profile (the user's choice):** Settings → Privacy.
  The **profile photo is always visible to everyone**, friend or not. On a
  public profile, any signed-in user can see the cover, about, and public
  posts; on a private profile, non-friends see only photo, name, and
  username (locked notice + friend-request button). Default: **Private**.
  Changing the profile choice does not alter old posts — only the default
  for new ones.
- **Phone back button / swipe-back:** the app does not close. Back first
  closes an open modal/picker, then goes from chat room to chat list, then
  to the previous tab, then Home. Only back on Home exits (installed PWA
  and Chrome tab alike).
- **Stories:** photo, video, or text — after **24 hours** the story
  document is deleted from the Firestore database automatically (a
  cleanup sweep on app load removes expired stories). Photo stories show for **7 seconds**; video
  stories are **15 seconds maximum** and must be **under 100 MB**
  (longer/larger videos are rejected with a clear message — trim and
  resend; photo max 15 MB). Stories last **24 hours for everyone**,
  including verified accounts.
  **Long-press** holds a story paused; releasing resumes. Left/right tap
  goes to the previous/next story. Viewers list, private reply, and
  original download live in the story's **three-dot menu** (delete too,
  on your own story).
- **Story privacy (Settings → Privacy):** two separate choices — **who
  can view my stories** (Friends only / Anyone (public) / Only me
  (private)) and **who can download my stories** (Friends only / Anyone /
  No one). Both default to **Friends only**, persist on device and
  account, and apply to new stories. Changing them from a live story's
  three-dot menu also sets the default for new stories. Viewing is
  enforced by the Firestore rules (public = any signed-in user, friends =
  audience only, private = author only). Download restriction is
  app-level: anyone with the direct Cloudinary link can open the file, so
  "No one" means no download button in the app (your own story is always
  downloadable by you).
- **Weekly post limit:** at most **10 posts** in any rolling 7 days
  (20 for verified accounts), each with 1–3 photos. It
  applies to everyone, including the admin. The composer shows how many
  remain; at the limit, a clear message gives the exact date/time when
  posting opens again. This is an **app-level** restriction — Firestore
  rules cannot enforce a count query — but it is a firm limit for normal
  users and keeps the backend light.
- **Report** any post, message, or story — the complaint goes straight to
  the admin.

### Notifications

- In-app notifications for messages, friend requests, likes, and comments.
  Like/comment notifications open the exact post (comments open for
  comment notifications).
- **Phone (system) notifications:** turn them on in Settings →
  Notifications → "Phone notifications". While the app is open — even
  in a background tab — a new message or friend request then appears
  as a real phone notification (Notification API + service worker),
  tapping it opens the right chat/page, and the home-screen app icon
  shows an unread badge where the browser supports it. Notification
  type preferences and blocked users are respected. This is **not**
  background push: if the app is fully closed, nothing arrives (see
  Known limitations and the FCM steps below).
- The admin's **announcement** appears as a banner for everyone.

### Local-first data

- Chats and messages are saved **on the user's own device** first
  (Firestore's persistent cache). Old chats read fine offline; a message
  sent offline queues and syncs when the connection returns.
- Settings (gear icon) → **"My data on this device"**: how much space is used, export
  your data as JSON (including original media links), and clear local
  data with logout.

---

## Admin Panel (for the app owner)

The app owner gets **full control**. The Admin Panel is visible only to
the admin, who gets a shield icon in the top header that opens it
directly. The shield is rendered only on the admin's own screen —
other users never see it (keep that in mind during screen shares). In the normal UI the admin is exactly like a normal user:
private profiles are locked for them too, download permissions bind them
too, and they cannot open or delete other people's chats/posts from
normal screens — all power lives inside the panel. Real enforcement comes
from the Firestore security rules, not from hiding UI.

The admin can:

- **Stats:** compact, tappable counts for users, chats/groups, posts,
  stories, and open reports — tapping one opens that section. The
  section tab strip keeps its scroll position, so the selected tab
  stays in view.
- **Storage dashboard:** the panel's **Storage** tab shows backend
  usage estimates and counts for the admin only. Nothing of this
  appears in the normal UI.
- **Users:** list and search all users; **restrict (ban)** or unban
  anyone. A restricted user can log in but cannot send messages, posts,
  or stories, and sees an "Account restricted" screen. This is enforced
  **at the rules level** and cannot be bypassed from the app.
- **Delete a user profile** (the username is freed too; the login account
  itself is deleted separately in Firebase Console → Authentication).
- **Reports:** read user complaints, delete the reported content,
  restrict the reported user, mark reports resolved.
- **Announcements:** send a banner message to all users, or delete it.
- **All chats:** read every private chat and group, delete individual
  messages, delete whole chats/groups.
- **Posts / stories:** view all of them and delete any.

### Becoming the admin (one-time setup)

1. First create your **normal account** in the app (sign up and log in
   with username + password) — the admin is a user first.
2. In the [Firebase Console](https://console.firebase.google.com), open
   your project → **Firestore Database** → **Start collection** →
   Collection ID: `admins`.
3. Use **your UID** as the Document ID. Find it under Console →
   **Authentication → Users**, next to your username account
   (`username@yari.local`). Add one field, e.g. `role` = `owner` (string).
4. Refresh the app — a shield icon appears in the top header
   (only on the admin's own screen) and opens the Admin Panel.

> **Important:** whoever has an `admins/{uid}` document can see and delete
> **everything**, including all private chats. Make only the app owner an
> admin. Users are told this plainly in the app's About section.

---

## How it works

- **Login:** a username is mapped internally to an internal email
  (`username@yari.local`) for Firebase Authentication, and the user's real
  email + password are **linked** to the same account — so both username
  and email login work, and password-reset email can be sent.
- **Unique username and email:** Firestore reservation documents
  (`usernames/{username}`, `emails/{emailLower}`) created in transactions;
  the rules require both the email and its reservation when a profile is
  created.
- **Device sessions:** `users/{uid}/devices/{deviceId}` documents (label,
  firstSeen, lastSeen heartbeat roughly every 10 minutes). At login the
  app counts active devices and blocks entry beyond 3; the admin is exempt.
- **Sync:** Firestore real-time listeners. A post/story's audience (author
  + friends at that time) is stored on the document. Rules: a public
  post/story can be read by any signed-in user, a friends one only by its
  audience, a private story only by its author (the app merges two
  rules-compatible queries — audience + public).
- **Media:** files upload **in original quality** straight from the
  browser to Cloudinary (unsigned upload preset). The Firestore document
  stores only the link (`mediaUrl`), `mediaPublicId`, original filename,
  and size. On screen, a Cloudinary URL transformation shows a light
  preview; "Original download" uses the `fl_attachment` transformation to
  deliver the untouched file — **no quality loss**.
- **Voice:** the browser's `MediaRecorder` records from the microphone;
  the file goes to Cloudinary and plays back in the chat.
- **Poll votes / reactions / read ticks:** stored as maps/arrays inside
  the message document — no extra collections.
- **Pins, archive, starred, blocked, settings:** kept in the user's
  **private state** (`users/{uid}/private/state`) — readable only by the
  user (and the admin), never exposed to other users through the raw
  profile document. On login, older profile fields migrate and scrub
  themselves automatically.
- **Disappearing messages and retention:** messages carry an expiry; when
  it passes, the app hides the message and deletes it (the rules allow
  deleting expired messages; starred/pinned are protected in the rules
  too). There is no server job, so hard deletion happens when a member
  opens the chat — until then the message is invisible to everyone.
- **Offline:** Firestore persistent cache (IndexedDB) plus a service
  worker (app shell and viewed photos). Story video/voice always stream from
  the network.

---

## Data and privacy

- **This repo contains only code.** No chat, photo, or password ever
  enters it.
- **Data is saved on the device first**, but also syncs through Firebase
  (Firestore) so it can reach friends. Device-only storage cannot deliver
  a message to another phone.
- **There is no end-to-end encryption.** The rules stop other users, but
  **the app admin and the Firebase project owner can inspect the
  database**. The app tells users this plainly.
- **Media lives at a public Cloudinary URL** — anyone with the link can
  open the file, YARI user or not. Links are hard to guess (random public
  IDs), but send very private material thoughtfully. View-once offers no
  download link, but screenshots and screen recording cannot be prevented
  in a browser. For the same reason, story/post **download** preferences
  ("friends only" / "no one") are app-level (they show/hide the button);
  the direct link is not stopped by rules. Story **viewing** preferences
  are genuinely enforced by the rules. The admin always gets an original
  download for any media **inside the Admin Panel**; in the normal UI the
  same permission as everyone else applies.
- **Public post / public profile** means all signed-in YARI users can see
  it (not people without an account). A private profile's cover/about and
  friends-only posts are closed by the Firestore rules as well — only the
  audience can read them. The profile photo is visible to everyone by
  design.
- Passwords are stored hashed by Firebase Auth; neither the app nor the
  admin can see them.

---

## Using the app (for users)

1. Open the YARI link in Chrome.
2. **Create an account** — name, unique username, email, your password.
3. In the **Friends** tab, search friends by username and send requests.
4. Once a request is accepted, chat, photos, and voice all work.
5. Install it on your phone: tap **Install YARI app** on the login screen
   or Home tab — the phone's install dialog opens in one tap. If no
   button shows, use Settings (gear icon) → Account → **Install YARI app**, or the
   Chrome menu (⋮) → **Add to Home screen / Install app**. YARI then
   opens like a real app.
6. Change the theme from Settings (gear icon) → Theme.

---

## Self-hosting your own copy

### Step 1 — Get the code into your account
Fork this repository, or upload the files to a new GitHub repository of
your own.

### Step 2 — Create a Firebase project
1. Create a new project in the
   [Firebase Console](https://console.firebase.google.com) (Analytics can
   stay off).
2. **Authentication → Get started → Sign-in method → Email/Password**: on.
   Enable **Google** too if you want Google sign-in.
3. **Authentication → Settings → Authorized domains**: add your hosting
   domain (for example `yourname.github.io`).
4. **Firestore Database → Create database** — Production mode, a region
   near you (for India, `asia-south1`, Mumbai).
5. In Firestore → **Rules**, paste the full contents of this repo's
   `firestore.rules` and **Publish**.
6. Project settings → **Your apps → Web app**: add one, copy the config
   into `js/firebase-config.js`.
7. **You do not need Firebase Storage** — media goes to Cloudinary
   (Step 3). `storage.rules` only matters if you later enable Firebase
   Storage; it is unused otherwise.

### Step 3 — Cloudinary setup (media)
1. Create an account at [cloudinary.com](https://cloudinary.com).
2. Note the **Cloud name** from the dashboard.
3. **Settings (gear) → Upload → Upload presets → Add upload preset**:
   - **Signing mode: Unsigned** (required)
   - Note the preset name (for example `your_unsigned_preset`)
   - **Folder:** `yari` works well
   - For safety, set a **maximum file size** and allowed formats
     (photo/video/audio/document) on the preset — the unsigned preset name
     is visible in the browser, so these limits are the real protection.
4. Fill in both values in `js/media-config.js`:
   ```js
   export const CLOUDINARY_CLOUD_NAME = "your-cloud-name";
   export const CLOUDINARY_UPLOAD_PRESET = "your_unsigned_preset";
   ```
5. While these are placeholders, **text chat works** and sending media
   shows a clear "media setup pending" message.

### Step 4 — Turn on GitHub Pages
Repository → **Settings → Pages → Deploy from a branch → `main` / root**.
Within a few minutes the site is live at
`https://yourname.github.io/REPO/`.

### Step 5 — Become the admin and test
Follow **"Becoming the admin"** above. Then test with two accounts (a
second browser or incognito): sign-up, duplicate-username rejection,
friend request, text/photo/voice chat, a poll, a group invite link,
a feed post, a story, an announcement, a report, and restricting a test
user to see the restricted screen.

### Keeping the backend light
- Presence heartbeat runs only while the app is on screen; typing is
  throttled, listeners are capped, and chat retention plus story
  expiry keep old data from piling up.
- Story video is the heaviest media — the 15-second / under-100 MB
  limit keeps uploads sensible.
- **Stories** are deleted from Firestore after 24 hours by a cleanup
  sweep when the app loads / the story list arrives (the rules let any
  signed-in user delete an expired story; no server job needed). The
  media **file** may remain on Cloudinary — unsigned uploads cannot
  delete files. Once the document is gone, the link appears nowhere
  in the app. Story limits are strict (photo 15 MB, video 15 seconds /
  under 100 MB), and story video plays as a light compressed stream (720px,
  q_auto) while the original file remains for download. Old story
  files can be cleaned up occasionally from the Cloudinary dashboard.

---

## Tech stack

- Vanilla HTML/CSS/JavaScript (ES modules), **no build step**
- Firebase JS SDK 10.14.1 (CDN) — Auth + Firestore (persistent local cache)
- Cloudinary unsigned uploads (direct from the browser, with progress)
- PWA: manifest + service worker (offline shell, photo cache)
- Hosting: any static host (GitHub Pages works well)

## Project structure

```
index.html                  App shell + anti theme-flash script
css/styles.css              Full design + 9 themes (CSS variables)
js/app.js                   Bootstrap, setup screen, keyboard-safe viewport
js/main.js                  Auth state, subscriptions, navigation, banners,
                            restricted screen, invite-link handling
js/core.js                  Shared state, helpers, icons, toast/modal,
                            chat prefs, starred, report modal, data normalizers
js/auth.js                  Sign-up/login/logout (unique username, required email)
js/devices.js               3-device limit (admin exempt), device sessions
js/chat.js                  Chat list/room, voice, polls, view-once, forward,
                            disappearing, retention, PDF export, group invites
js/friends.js               Search, friend requests, block/unblock
js/social.js                Home, feed, stories, post limits
js/verification.js          Blue tick request flow (user side)
js/social-links.js          Bio social media links: platform icons,
                            domain detection, link validation
js/notifications.js         In-app notification center
js/profile.js               Profile, settings, theme picker, password
js/admin.js                 Admin Panel (lazy-loaded only for admin login)
js/private-state.js         Private user state (settings/blocked/starred/prefs)
js/media.js                 Cloudinary upload, preview/download URLs
js/media-config.js          Cloudinary cloud name + upload preset
js/themes.js                The 9 themes and apply logic
js/appearance.js            Chat wallpapers, fonts, gallery photo crop,
                            device-local photo store (IndexedDB)
js/i18n.js                  Language system: English (default) / Hindi / Hinglish
js/settings.js              Settings that always persist (device + account)
js/local-data.js            Device data: usage, export, clear
js/install.js               One-click PWA install prompt + instructions
js/history.js               In-app back navigation (modal → chat → tab → Home)
js/version.js               App version (semver) + build date
js/update.js                Smooth update banner (reload only on user tap)
js/safety.js                Error safety net (never a blank screen)
version.json                Live version check (never cached)
scripts/backup-release.sh   Creates a backup zip of a release
scripts/health-check.sh     Verifies the live site and version
js/firebase-config.js       Your Firebase project config
js/firebase-init.js         Firebase SDK setup (local-first cache)
firestore.rules             Firestore security rules (admin/ban/report/…)
storage.rules               Only relevant if Firebase Storage is enabled
sw.js                       Service worker (offline cache)
manifest.webmanifest        PWA manifest
icons/                      App icons
```

## Data model (Firestore)

| Collection | Contents |
|---|---|
| `users/{uid}` | Public profile: name, username, **email (required)** + emailLower, bio, about, pronouns, `socialLinks` (up to 5 `{platform, url}`), photo/cover URL, **banned**, privacy mirror (only profileVisibility/showLastSeen/discoverable), `online` + lastSeen presence (only while last-seen is on) |
| `users/{uid}/private/state` | **Private** (self + admin only): `settings` (language/theme/privacy/notifications/chat preferences + `appearance`: wallpaper/font), `blocked`, `starredMessages`, `chatPrefs` (pin/archive/clear), private lastSeen |
| `usernames/{usernameLower}` | Unique username reservation |
| `emails/{emailLower}` | Unique email reservation (uid, email) — one email, one account |
| `users/{uid}/devices/{deviceId}` | Device session: label, firstSeen, lastSeen (3-device limit, admin exempt) |
| `admins/{uid}` | Proof of admin status (created in the Console) |
| `friendRequests/{from_to}` | Pending friend requests |
| `friendships/{uidA_uidB}` | A friendship (both uids, sorted) |
| `conversations/{id}` | DM/group: members, admins, name, description, photo, inviteCode, disappearAfterSec, retentionDays, lastMessage, unread, pinnedMessage, mutedBy |
| `conversations/{id}/messages/{id}` | Message: text/type, mediaUrl + mediaPublicId + fileName/fileSize, voice duration, poll (question/options/votes), viewOnce/viewedBy, replyTo, reactions, readBy, expiresAt, keepForever (starred/pinned) |
| `conversations/{id}/typing/{uid}` | Typing indicator |
| `inviteCodes/{code}` | Group invite code → convId |
| `posts/{id}` + `comments` | Feed post (audience, **visibility: public/friends** — older posts without the field are friends-only, **download: public/friends/none** — older posts are friends-only, likes) and comments/replies (comments follow the parent post's visibility) |
| `stories/{id}` | 24-hour story (audience, viewers, expiresAt, **visibility: public/friends/private**, **download: public/friends/none**, video duration; deleted by sweep after 24h) |
| `notifications/{id}` | In-app notifications |
| `reports/{id}` | User reports (admin reads only) |
| `verificationRequests/{uid}` | Blue tick request: note, status (pending/approved/rejected), reviewedAt — self create/read, admin reviews; `users/{uid}.verified` is admin-only |
| `announcements/{id}` | Admin banner messages — only `text` + `createdAt`, **no createdBy** (admin identity stays hidden) |

---

## Local development

```bash
# Any static server works, for example:
python3 -m http.server 8000
# Open http://localhost:8000 in the browser
```

The Firebase config must be real, and `localhost` must be in Authorized
domains (it is by default). Without Cloudinary values, text chat works
and media shows a setup-pending message.

---

## Known limitations (stated plainly)

- **No voice/video calling.** Browser calling (WebRTC) needs a TURN
  server, which is not reliably available in the current setup, so no
  half-working call button was added. Voice **messages** (record and
  send) work fully.
- **No background push while the app is fully closed.** Phone
  notifications work while the app is open or in a background tab
  (Settings → Notifications). True push needs Firebase Cloud
  Messaging plus something on a server to send it — the current
  static setup has no server. To add it later: (1) Firebase Console →
  Project settings → Cloud Messaging → generate a Web Push (VAPID)
  key pair; (2) add `firebase-messaging.js` + a
  `firebase-messaging-sw.js` service worker and store each user's
  FCM token in Firestore (private state); (3) send pushes from a
  trusted server — a Cloud Function or any
  small backend holding the FCM server credentials — triggered when
  a notification document is created; (4) never put server
  credentials in this repo. Until then, no fake push is shown.
- **No end-to-end encryption; the admin can see everything** (see
  "Data and privacy").
- **Media links are public** — anyone with the Cloudinary link can open
  the file. View-once cannot stop screenshots.
- **Password recovery:** every account has an email, so reset email works
  — except an older account whose email could not be linked (the email
  already belonged to another login account); there, username login still
  works and the admin must reset the password in the Console. Google
  accounts have no password.
- **One email, two methods:** if the same email is used first with
  email + password and then with Google (or the reverse), Firebase
  sometimes blocks the second method and asks for the first — the app
  explains this clearly. Linking Google with email/password is not
  implemented; username accounts do get email + password linked.
- **The device limit and weekly post limit are app-level:** they are
  enforced through session documents, login checks, and composer checks.
  A technical user using Firestore directly is still bound by the rules
  to their own data — enough for a friends circle, not bank-grade
  security.
- **Deleting a user** in the app removes the profile only; the login
  account is deleted in the Console, and old messages/posts are removed
  by the admin separately.
- **Disappearing/retention messages** are hard-deleted when a member opens
  the chat (there is no server job); until then they are invisible.
- **Story media files** do not remove themselves from Cloudinary after
  24 hours.
- A chat loads the **latest 150 messages** first; **Load older
  messages** at the top fetches earlier ones in batches. PDF export
  includes the messages loaded so far.

## Security notes

- Real protection comes from **firestore.rules**: non-admins only touch
  their own data, the admin can do everything, a banned user cannot
  create anything new, reports are admin-only, and joining a group
  without the correct invite code is impossible.
- **The admin's identity is hidden.** The `admins/{uid}` document can be
  read only by the admin themself; announcements carry no `createdBy`
  (the rules allow only `text` + `createdAt`, and older documents are
  scrubbed on admin login); **listing** `usernames`/`emails` is blocked
  (single `get` only, list is admin-only); there is no admin button or
  marker in the header; in the normal UI the admin gets no special pass
  on private profiles, downloads, or chats — power exists only inside
  the Admin Panel, and the `admin.js` code itself is lazy-loaded only on
  admin login (it never downloads to a normal user's phone and is not in
  the service-worker shell). The trade-off is explicit: "the admin can
  download everything" is fulfilled through the panel — in feed/story/
  chat the admin follows the same download permission as everyone,
  otherwise that very button would reveal them.
- **Private data is private.** Settings, the blocked list, starred
  messages, and chat preferences live in `users/{uid}/private/state`
  (self + admin only). The profile document is readable by every
  signed-in user (for search/photos), so it holds only public fields.
  **One remaining limit:** the email stays on the profile document (for
  the admin panel/search) — other users never see it in the UI, but a
  technical user reading the raw document could. Making email fully
  private would require splitting the profile into public/private
  documents, a large change on a live app, deliberately not done yet.
  With last-seen off, the public `lastSeen`/`online` fields are never
  written (and are scrubbed if they exist), so presence cannot leak
  through the raw profile document.
- **Download permission is app-level** (posts/stories): it shows/hides
  the button, but anyone with the direct Cloudinary link can open the
  file. Viewing preferences (post/story visibility) are genuinely
  enforced by the rules.
- The Firebase web config and the Cloudinary cloud name / unsigned
  preset are **not secrets** — they are visible in the browser by design.
  Always set size and format limits on the Cloudinary preset, or anyone
  who learns the preset name can upload files to your Cloudinary account.
- If you change the rules, remember to **Publish** them in the Firebase
  Console — editing the file in this repo does not change live rules.
  Until new rules are published, the app keeps working the old way
  (for example, a failed private-state write falls back to a legacy
  field and migration scrubs it later) — but real protection starts
  only once the rules are published.

## Updates and rollback (smooth updates, a way back if needed)

Users are never force-updated: a new version downloads in the
background, a banner appears ("A new version is available — Refresh"),
and reload happens only when the user taps. There is never an automatic
reload while someone is typing a chat, and reload keeps settings,
drafts, and offline chats (localStorage/IndexedDB) safe. If the new
version fails to download or install, the old version keeps running
without trouble — a half-finished update never goes live (the service
worker's shell cache is atomic). If a JavaScript error occurs, the app
never shows a blank screen: a friendly message with a Refresh button
appears, with one automatic reload at boot (loop-protected).

### Release checklist (before every update)

1. Test locally: open the app, log in, chat, post, story — all working.
   `node --check` on all JS; i18n keys in all three languages.
2. Bump the version in both `js/version.js` and `version.json` (semver +
   build date). The version shows under Settings → Account.
3. Bump `SHELL_CACHE` in `sw.js`. If you added a JS file, add it to the
   SHELL list too.
4. Make a backup: `scripts/backup-release.sh` creates a version-named
   zip in the releases folder.
5. If the rules changed, publish the Firestore rules **first** (the old
   app must keep working with the new rules — keep new fields optional),
   then upload the files. JS-only change: upload directly.
6. Upload the files to GitHub, keeping the folder structure identical.
7. Verify: run `scripts/health-check.sh` — live files must return 200
   and the live version must match the local version. Then open the app
   on a phone and check the update banner/refresh and the main flows.

### Rollback (if an update causes trouble)

1. Easiest: in the GitHub repository, open **Commits** and **Revert** the
   bad commit (or re-upload the files from the last good commit). The
   backup zip has the same files.
2. Do not move the version backwards — raise it one patch in
   `js/version.js` + `version.json` (for example 1.3.2) and bump
   `SHELL_CACHE` again, so users get the "new version" banner and land
   on the good code.
3. If the rules changed too, re-publish the old rules in the Firebase
   Console (the backup zip's `firestore.rules`).
4. Verify with `scripts/health-check.sh` that the live version and files
   are correct, then test on a phone.
5. User data does not die in a rollback: chats/posts are in Firestore,
   settings/drafts on devices — only code goes back.

### Backward-compatibility rules (when adding a field)

- A new data field is always **optional**; older documents will not have it.
- Give it a default in the `js/core.js` normalizers
  (`normalizeConversation`, `normalizePost`, `normalizeStory`,
  `normalizeMessage`) — loaded data passes through them.
- Read new fields in the UI with `?.` or `|| default`; use `asArray()`
  for array fields.
- Keep the field optional in the Firestore rules (requiring it would stop
  an older cached app from sending posts/messages).
- To remove a field, first stop writing it in one release, then stop
  reading it in the next — never both at once.

## Version 1.4.0 notes

- Profile Friends/Posts stats sit fully below the cover photo.
- Font size choices (0.9x–1.3x) in Settings → Font.
- Admin stats are compact and clickable; admin tabs keep their scroll
  position; admin lists are searchable; storage figures are labelled
  as estimates.
- A full-app refinement pass: loading vs empty states, larger tap
  targets, group search and archived groups, older-message loading,
  post editing and visibility changes after posting, notification
  deep-links to posts, group invite-code regeneration/disable, and
  fixes for view-once forwarding, blocked-user sending, duplicate
  sends, and poll/reaction races.

## Version 1.4.1 notes

- Chat photos and videos now show as small thumbnails (about
  240px wide) in the chat and in the before-sending preview;
  tapping one opens it full-screen with double-tap/pinch zoom,
  drag to pan, swipe down or the close button to close, and the
  original-download button where download is allowed. Feed/post
  and story media sizes are unchanged, and view-once behaviour
  is unchanged.

## Version 1.5.0 notes

- Two new themes (8 in total): **Glass** — frosted-glass cards,
  header, bottom nav and chat bubbles over a colour gradient
  (blur only on large surfaces, for phone performance); and
  **Flow** — background and accent colours smoothly flow
  (fully off when the device asks for reduced motion).
- Auto-growing text boxes: the chat composer, post composer and
  comment box grow as you type (up to about 6 lines, then they
  scroll inside) and shrink back after sending. No manual drag.
- **Blue tick (verified badge):** users request one from
  Settings (gear icon) → Account → Blue tick, with an optional short note.
  One request per user; the status (Pending / Approved /
  Rejected) shows in the same place, and a rejected user can
  ask again after 7 days. The admin approves or rejects from
  the Admin Panel's Blue tick tab (and can remove a tick).
  Approval sets `users/{uid}.verified`, and the blue badge then
  shows next to the name on profiles, chat lists and headers,
  feed posts and comments, search/friends and group members.
  Firestore rules make `verified` admin-only, so nobody can
  give themself a tick. **Publish the updated
  `firestore.rules`** for this feature to work.

## Version 1.5.1 notes

- The profile page is now a clean, card-free layout: full-width
  cover, avatar, name, username, bio, social links, stats and
  posts separated by light dividers.
- All settings moved off the profile into a dedicated Settings
  page, opened from the gear icon in the top header (language,
  theme, font, wallpaper, privacy, notifications, chat, account,
  devices, blue tick, logout, version and joined date). The
  Profile tab now shows only the profile.
- Admins also get a shield icon in the header that opens the
  Admin Panel directly; it is rendered only on the admin's own
  screen and never for other users.

## Version 1.7.0 notes

- Fixed a whole-page blink caused by the bottom navigation: the
  header/nav DOM is no longer rebuilt on every data update, the icon
  bounce runs once per tab change, badge pop only when the count
  grows, and the active-tab gradient no longer repaints forever.
- Glass theme transparency slider (20-90%, with presets) in the
  theme picker and Settings; saved on the device and in the account.
- New **AMOLED Black** theme (9 in total) with a pure-black
  background.
- 10 more fonts (16 options including the default), lazy-loaded
  with previews that load as you scroll.
- Full final audit fixes: posting/profile-post queries and media
  delete-for-everyone rules, blocking now hides the blocked user's
  chats/notifications/badges, post visibility changes, DM-info
  privacy, comment listener leak, password change for email/Google
  accounts, profile old-post actions, update service-worker race,
  tab switch while typing, crop cancel, shared-device settings
  isolation, deleted users in search, view-once photos no longer
  kept in the service-worker cache, and admin chat deletion also
  removing its messages. **Firestore rules must be republished**
  for the rules fixes to take effect.

## Version 1.8.0 notes

- Fixed the stuck screen after changing a setting or posting:
  the render guard no longer defers refreshes indefinitely while
  an input is focused or a post photo is chosen, explicit
  refreshes render immediately, settings apply on the device
  instantly with account sync in the background, and a slow
  post acknowledgement no longer blocks the composer.
- Opening another user's profile (from Friends search, the feed
  or anywhere else) now opens a full-screen profile page with a
  back button instead of a card/modal; refresh restores it.
- Posts can hide their like/comment counts: choose Public or
  Hide in the composer (or later from the post's menu). Hidden
  counts are not shown to other users; the author still sees
  them and the Admin Panel always shows them. Old posts default
  to public counts. **Firestore rules must be republished** for
  the new `hideCounts` field.
- Card-free feed: posts are a divider-separated list with
  full-width photos; lists, empty states and admin items are
  flat in every theme too.
- All 9 themes checked for compatibility (contrast, header/nav,
  inputs, bubbles, modals); **AMOLED Black is now the default
  theme** for new users and the login screen. A saved theme
  choice is kept.
- Faster startup: the app shell is served cache-first with
  background revalidation, the first screen renders as soon as
  the profile arrives (private state, settings reconcile and
  the device check run in parallel in the background), and all
  16 fonts are recognised by the anti-flash script.
- Header icons are uniformly sized and aligned, and the YARI
  logo mark is transparent so it blends into every theme (the
  app icon itself is unchanged).

## Version 1.9.0 notes

- Smaller, cleaner camera badge on the profile photo (it no longer
  covers the photo); the cover camera button is smaller too.
- Header icons no longer sit inside circles — clean icons with even
  spacing in every theme (the 44px tap target is unchanged; the
  active page is shown by colour only).
- The header logo icon is gone: only a stylish gradient "YARI"
  wordmark remains, following the theme colours. Tapping it still
  fast-refreshes. The app icon is unchanged.
- Like/comment/share on another user's profile posts are now real
  working buttons (like toggles, comments open and can be posted),
  with the same hidden-count rule as the feed.
- Stories load faster: a small blurred preview appears instantly,
  the photo itself is a lighter 720px preview, the next story is
  preloaded, and the first unseen stories warm up in idle time
  after the story ring renders (touching a ring also preloads).
- Phone (system) notifications + app-icon unread badge (see
  Notifications above). No Firestore rules change in this version.

## Version 2.0.0 notes

- **Security hardening:** only the owner admin (role `owner`) can
  create or remove other admins, and the owner document cannot be
  deleted or demoted from the app. The Admin Panel now asks for the
  password/Google confirmation again when opened (then stays
  unlocked for 30 minutes). Username/email reservations can no
  longer be squatted without a matching profile. Members can only
  change their own reaction/read/vote on a message, only their own
  like on a post, and only add themselves to story viewers.
  Notification documents can only be marked read by the recipient.
  Admin actions are written to an admin-only audit log.
- **Blue tick extra features (10):** own name in the header instead
  of YARI; chat wallpaper brightness slider in the chat three-dot
  menu; double weekly post limit (20 posts / 6 videos); 30-second
  story video and 48-hour stories; login on 5 devices; exclusive
  Royal Gold theme; pin a post on the profile; Featured post at
  the top of the feed; custom accent colour; custom tick colour.
  Server-side rules enforce the story limits and the verified-only
  profile fields.
- **Admin powers:** a new Powers tab (maintenance mode banner,
  one-click spam cleanup, backup JSON export, audit log, inactive
  users, panel lock) plus per-user actions (message from admin,
  freeze read-only, password-reset email, change username, export
  user data), pin any post for everyone, feature any story, lock a
  group, and disable all invite links of a group.
- **Chat:** the emoji button is removed (the phone keyboard has
  emojis); smoother message/feed animations, presence pulse and
  composer focus polish. **Feed:** download and report now live
  inside the post three-dot menu; posts can be saved privately.
- Firestore rules changed in this version — publish them with the
  release or the new protections/features will not be live.

## Version 2.1.0 notes

- Blue tick members can turn on slow falling snow over the app
  (Settings → Blue tick), and can set a chat wallpaper photo from
  their phone gallery with a brightness slider in the chat
  three-dot menu. Built-in wallpapers remain available to everyone.
- Cleaner chat look: grouped bubbles with a small tail, coloured
  sender name and username inside group bubbles, centred date
  chip, time and ticks inside the bubble, pill composer with a
  separate round mic/send button, and a light pattern over the
  wallpaper. Inspired by familiar chat apps, not a copy.
- The blue tick header name is no longer clipped; the font is
  unchanged and long names shrink slightly so the full name shows.
- The Admin Panel confirmation now lasts until the app is closed
  instead of asking again and again while the app stays open.
  Closing/reopening the app locks it again.
- Fixed chat back navigation: back from a chat returns to the
  chat list instead of closing the app.
- Stronger passwords for new/changed passwords: at least 8
  characters with letters and numbers, common/leaked-style
  passwords and passwords containing your name/username/email are
  refused. Repeated wrong logins on a device get a growing
  cooldown, and password-reset emails are rate-limited per device.
  Existing passwords keep working; the stronger rule applies when
  a password is set or changed.
- The Content Security Policy no longer allows inline scripts.

## Version 2.1.1 notes

- Passwords are never stored by the app: they go only to Firebase
  Authentication, which keeps them as salted scrypt hashes. Nobody
  can read or recover a password — not other users, not the admin,
  not the owner. A forgotten password can only be reset by email.
- Google sign-in users must now also create a strong password
  (first login, and existing Google users on their next login)
  before the app opens; logging out remains possible. The password
  is linked to the same account, so email + password login works
  alongside Google. Users who already have a password are not
  asked again.
- The strong-password rule (at least 8 characters, letters and
  numbers, no common/leaked passwords, nothing containing your
  name/username/email) now applies everywhere a password is set:
  sign-up, Google password creation, adding an email login, and
  changing a password — each with a live strength meter. Password
  reset sets the new password on Firebase's hosted page, so the
  app cannot meter it there; Firebase's own minimum applies.

## Version 2.4.0 notes

- Chat redesign: clean DM-style bubbles with grouping (avatar on
  the last message of a group, tail on the first), gradient own
  bubbles, reaction chips attached under the bubble, Edited/Seen
  labels, reply quotes, and a composer pill with camera, attach,
  photo and emoji tools plus a round mic/send button.
- WhatsApp-level chat actions: long-press reaction bar, swipe to
  reply, message menu (reply, copy, forward, star, pin, info,
  select, download, edit, report, delete), select-multiple with
  bulk copy/star/forward/delete, message info with seen times,
  voice-note waveform player, typing bubble and header typing
  state, group online count, search highlighting, and a
  scroll-to-bottom button with an unread count.
- Feed redesign: clean post header, full-bleed rounded media,
  large action bar, double-tap to like with a heart animation,
  caption with author name, and comment preview.
- Icon/button contrast in every theme: icon buttons sit on a
  visible chip with a border in the header, bottom navigation,
  composer, post actions, stories and settings.
- Repeated error popups fixed: a failing background listener no
  longer toasts on every retry (once per session per error code,
  silent slow retry for missing-index fallbacks), and the same
  error toast is shown at most once a minute.
- Profile details (about, bio, cover, social links, pronouns)
  now live in a friend-readable document, so friends can see a
  private profile's details while non-friends cannot. Admin
  username changes, old email reservation cleanup, name search
  beyond prefixes (search grams), correct visible post counts,
  server-backed friend suggestions, and disappearing/starred
  message queries that no longer stall the chat.
- Publishing the updated Firestore rules is required for this
  release, before the app files. Composite indexes needed:
  messages (expiresAt, createdAt) for disappearing messages, and
  the feed/story/notification indexes from 2.3.0. Until an index
  exists the app degrades quietly instead of showing popups.

## Version 2.3.0 notes

- Full audit-fix release: private-profile details moved out of the
  public profile document, group consent and server-side blocking,
  notifications bound to real events, write cooldowns in rules,
  invite codes admin-only with expiry and use limits, device slots
  enforced in rules, email verification and self account deletion.
- Chat: incremental rendering, safe clickable links, atomic sends,
  deeper search, correct read ticks and older-message paging.
- Feed: ordered queries with pagination, on-demand profile loading,
  global search, correct post counts and comment cleanup.
- Accessibility and looks: WCAG-AA button/link contrast, modal
  focus trap, labelled fields, larger touch targets, desktop layout.
- Service worker updates are atomic per version; media cache is
  cleared on logout. Dead code and unused strings removed.
- Publishing the updated Firestore rules is required for this
  release. Composite indexes for ordered feed/story/notification
  queries should be created in the Firebase console; the app falls
  back gracefully until they exist.

## Version 2.2.0 notes

- Accounts whose password predates the strong-password rule get a
  gentle in-app reminder with **Change now** / **Do it later**
  (later snoozes it for 7 days). A password hash cannot reveal
  whether the password itself is weak, so the reminder is based on
  account age and a private flag that is set once the password is
  changed under the new rule.
- Forgot password is available from both login tabs (username and
  email): enter the account email and a reset link is sent. The
  reply is identical whether or not the account exists, and reset
  emails are rate-limited per device.
- Upload size checks now run before cropping for every gallery
  photo (profile, cover, wallpaper), with a clear message for
  oversized files.
- Notifications: grouped rows in the notification centre, per-chat
  mute respected for badge/sound/phone alerts, optional sound and
  vibration, actor photo on phone notifications, tap opens the
  right chat/page, and read notifications can be cleared.
  Reminders and notifications use the language each user selected.
- Three more languages: **Maithili, Bhojpuri and Russian** — six in
  total (English default, Hindi, Hinglish, Maithili, Bhojpuri,
  Russian), each lazy-loaded only when chosen.
- Public docs and UI no longer state backend capacity or plan
  quotas; usage figures live only inside the admin panel.

## Roadmap ideas

- Background push (Firebase Cloud Messaging)
- Voice/video calling (with a TURN server)
- Server-side auto-delete of story/disappearing media

## License

No open-source license has been chosen yet. Reading the code and hosting
your own copy for your friends circle is fine; for anything beyond that,
ask the repository owner.

## Version 2.4.1 notes

- Fixed chat bubbles blending into the background (custom-accent gradient fallback; every theme now has a clearly separated own/other bubble).
- Reaction emoji taps now apply immediately with an optimistic chip.
- Removed the large in-chat "Download original" button; download stays in the long-press menu, with a small icon on photo/video.
- Larger header wordmark and a cleaner recording pill.

## Version 2.7.0 notes

- Admin Panel unlock fixed for accounts whose password credential uses a different email than the linked profile email; Google confirmation is offered when available.
- Long-pressing a chat photo opens reactions without also opening the image. Long-press no longer opens the browser copy/search menu outside text fields.
- Header search pill removed; the name/logo is slightly larger and bolder. Long-pressing it opens the verified header-name setting.
- Video uploads are blocked in posts, chat and profile areas. Posts require 1–3 photos. Video remains allowed only in stories: maximum 15 seconds, under 100 MB, and every story lasts 24 hours.
- Posts can be shared to other apps or by copying a direct post link; friends-only links still require login and permission.

## Version 2.6.1 notes

- Header and bottom-navigation icons no longer sit in circles/chips; clean plain icons stay visible in every theme, the header is compact with a search pill filling the middle, and the header name is sized to avoid clipping.

## Version 2.6.0 notes

- Deep-audit fixes: chat history loading for older messages, security rules hardening, admin identity protection, voice/upload room binding, error-toast dedupe, opaque chat sheet, composer/reaction polish, theme/language mixing, avatar fallbacks, story dialog, video duration, search/settings and speed improvements.

## Version 2.5.0 notes

- Error handling: raw SDK/browser errors no longer leak to the UI;
  repeated/offline error popups are deduplicated; unhandled
  promise rejections fixed across chat, feed, auth and updates.
- Speed: non-English dictionaries are no longer precached (the
  chosen one is cached on first use); profile/settings and other
  non-first-screen modules lazy-load with idle prefetch; refresh
  serves the cached shell immediately.
- Chat polish: double-tap to react, smoother scroll with
  auto-loading older messages, typing/seen refinements, voice
  seek, grouped bubbles with theme-correct tails, media time
  overlay, floating composer pill.

## Version 2.9.0 notes

- Native "Choose file" controls are hidden everywhere; story, group-photo and other pickers use a styled in-app file picker showing the chosen file name.
- @mentions work in chat, posts, stories and comments: typing @ shows user suggestions, tapping a mention opens that profile, and mentioned users get a notification.
- Settings → Privacy controls who can mention you: everyone, friends only, or no one.
- Links in chat, posts, stories and comments are clickable and open safely in a new tab.

## Version 2.9.1 notes

- Chat send fix: a legacy private-state or conversation document can no longer block the whole message batch with permission-denied. Rate-limit-only and preview/unread-only updates skip re-validating legacy fields, and the client retries the message alone if the full batch is denied. Rules publish required.

## Version 3.0.2 notes

- Story visibility fix: an old private/expired story can no longer poison the whole stories query, so friends reliably see new stories. Story/post creation also refreshes the friend list first, so a story posted right after opening the app still reaches friends. Rules publish required.
- Password reminder banner now stops for good after the password is set/changed, and banner/popup text always wraps in clean full-width lines.
- Admin Panel unlock uses the freshest account session after reload; header name, cover placeholder, story preview and profile buttons got layout fixes.

## Version 3.0.2 notes

- Chat send works with older cached clients and new rules together; message batch uses fewer rule document accesses.
- New app versions now apply automatically once, so an old cached client cannot stay mismatched with new rules.

## Version 3.0.3 notes

- Popups are compact and single at a time; the same success/error message is not repeated after an action, and generic error popups are limited to once in five minutes.
- Retention warning text always uses full-width lines with actions below it, and the same expiry warning does not return after PDF download or dismissal.
- Admin module is cached atomically with the app shell and retries once with a fresh versioned import, so an old phone cache cannot leave the Admin Panel on a generic error screen.

## Version 3.0.4 notes

- Admin unlock on phones: proper form (keyboard Go/autofill), error shown above the button with its code, no autofocus covering the button, trailing-space password retry, and the app version shown on the lock screen so a stale cached client is visible.

## Version 3.0.5 notes

- Photo/file send shows the message bubble instantly with a local preview and upload percentage; uploads run in parallel in the background and each message is sent as soon as its own upload finishes. The uploaded file remains original quality; only the on-screen preview is compressed.
- Liking a post no longer re-renders the feed: the heart and count update in place, so the post does not blink and open comments stay open.
- Comment section layout aligned: consistent avatar/bubble/input/button sizing, shallower reply indent, and the opened section scrolls into view without a keyboard jump.

## Version 3.0.6 notes

- Story visibility permanent fix: a friends story now reaches friends even if the audience list captured at posting time missed someone — the app also loads friends' stories directly by author and repairs the audience of your own active stories. Private stories remain author-only. Rules publish required (publish rules before/with this version).
- Snowfall on/off switch is now visible in Settings under Language, theme and look (blue tick feature), and takes effect immediately.

## Version 3.0.7 notes

- Admin Panel on phones: import, re-authentication, render, tab-data and listener failures now show their stage and error code instead of only a generic message. If panel data fails, the panel shell stays open with the error and a retry action; a render failure after a correct password no longer looks like a password failure. No rules change.

## Version 3.0.8 notes

- Stuck old version permanent fix: an update now waits for the new service worker to finish installing before reloading (previously a slow phone could reload mid-install, keep the old shell, and then show no update banner for an hour). If the live version is still newer after an update attempt, the app unregisters the service worker, clears its caches and reloads fresh from the network (guarded to once per version per 5 minutes, so no reload loop). The service worker script and shell files are never taken from the HTTP cache. No rules change.

## Version 3.0.9 notes

- The chat composer emoji button and emoji panel were removed; message reactions remain available from the message menu.
- Professional YARI account emails are queued only for important events: blue tick approved/removed, account restricted/frozen/restored, a post removed through YARI, or a custom message written in the Admin Panel. Routine activity never creates email, and the sender identity is YARI.
- Password reset and email verification return users to YARI. Their sender name and wording are Firebase Authentication templates; see `EMAIL-SETUP.md`.
- Firebase Spark cannot send arbitrary account email from a static app. Important emails are stored in an admin-only outbox and sent through the free EmailJS sender after the one-time setup in `EMAIL-SETUP.md`; until then they remain `pending_setup` and are not falsely reported as sent. Rules publish required.
