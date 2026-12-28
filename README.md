# YARI — Doston ke liye private social app

**YARI ek social aur chatting web app hai** — chat,
photo, video, voice message, groups, feed aur stories, sirf aapke apne
doston ke circle ke liye. Ye browser (Chrome) me chalta hai, phone ki home
screen par app jaisa shortcut ban jata hai, aur koi app store se download
karne ki zaroorat nahi hai.

> **YARI** is a social networking and messaging web app for a small
> circle of friends. It runs in the browser as an installable PWA, keeps each
> user's data on their own device first (local-first), and syncs through
> Firebase so messages reach friends in real time. Media is stored on
> Cloudinary in original quality with an original-download link.

- **Platform:** Progressive Web App (PWA) — Chrome / modern mobile browsers
- **Hosting:** GitHub Pages (static site, no build step)
- **Backend:** Firebase Authentication + Cloud Firestore (free Spark plan)
- **Media:** Cloudinary (free plan) — original quality, koi compression nahi
- **Data model:** Local-first — data pehle user ke device par, phir sync
- **Admin:** App owner ke liye poora Admin Panel (neeche dekhein)

---

## YARI kya hai? (What is YARI?)

Bade public social networks par har koi aapko dekh sakta hai. YARI uska
ulta hai: ek **band, private circle** jahan sirf wahi log hain jinhe aapne
friend request accept karke joda hai. Koi public profile nahi, koi
ajnabee nahi — bas dost, unki chat, unki photos aur unki stories.

| Hissa | Kaam |
|---|---|
| **Browser PWA** (ye repo) | Poora app — screens, chat UI, feed, stories, admin panel. GitHub Pages se serve hota hai. |
| **User ka device** | Chats, messages aur dekhi hui photos ka local cache (IndexedDB). Offline bhi purani chat khulti hai. |
| **Firebase** | Login aur real-time sync (Firestore) — taaki message dusre dost ke phone tak pahunche. |
| **Cloudinary** | Photo/video/voice/file ki **original file** — preview halki dikhti hai, download hamesha original quality me hota hai. |

GitHub par **sirf code aur website** rehti hai. Users ka data (chat, photo,
password) kabhi is repo me nahi jata.

---

## Features

### Account — teen login tareeke
Teeno tareeke poori tarah kaam karte hain, aur settings (language/theme/
privacy) teeno par ek jaise save/restore hoti hain:

1. **Username + password** — naam + **unique username** + **email
   (zaroori)** + apna password (letters, numbers, symbols — kuch bhi
   chalega, bas kam se kam **6 characters**; ye Firebase ki shart hai).
   Wahi email+password account se link bhi ho jata hai, isliye baad me
   email+password se bhi login ho sakta hai
2. **Email + password** — asal email se account; password bhool jao to
   login screen se **reset email** bhej sakte ho
3. **Google se login** — ek tap me Google account se sign in
   (popup, aur jahan popup na khule wahan redirect fallback)

- **Email har user ke liye zaroori hai** — naya account ho ya purana.
  Har signup me asli email liya jata hai aur `users/{uid}.email` me
  save hota hai; ek email sirf ek hi account par reh sakta hai
  (`emails/{emailLower}` reservation document se). Email/Google se
  pehli baar aane par email prefill hota hai aur **unique username +
  naam** choose karna hota hai; uske baad seedha app khulta hai
- **Purane users** jinki profile me email nahi hai, unhe login ke baad
  mandatory "Apna email jodo" screen aati hai — bina email save kiye
  app nahi khulta (sirf logout ho sakta hai). Username wale purane
  account par email+password link bhi try hota hai taaki email login
  bhi chale; link na ho paye (jaise email pehle se kisi login account
  par ho) to email profile me save ho jata hai aur app saaf bata deta
  hai ki email login nahi chalega
- **Device limit:** ek account zyada se zyada **3 devices** par chal
  sakta hai (**admin par koi limit nahi**). Chauthi device par saaf
  message aata hai — dusri device se logout karke ya Settings →
  **Meri devices** se koi device hata kar slot free karo; hatayi gayi
  device par message ke saath logout ho jata hai. Logout par slot
  free ho jata hai; 30 din se purani inactive device count nahi hoti.
  Admin Panel se kisi user ki devices dekh/reset bhi sakte hain
- Ek username sirf ek hi user le sakta hai; `Aarav` aur `aarav` ek hi
  username maana jata hai — chahe login kisi bhi tareeke se ho
- Login device par yaad rehta hai; password Settings se badla ja sakta hai.
  Password bhool jao to login screen ke Email tab se reset email bhej
  sakte ho (Google login par password hota hi nahi)
- Profile photo, cover photo, **bio** aur **about/status** text.
  Photo/cover **gallery se** lagti hai, crop preview (drag + zoom) ke
  saath — gol crop profile photo ke liye, chauda crop cover ke liye.
  Profile page par cover ya photo par tap karke (camera button) bhi
  badal sakte hain, Edit profile se bhi. Sirf profile/cover photo
  halki si compress hoti hai (profile max ~800px, cover max ~1600px,
  JPEG quality 0.85) taaki jaldi load ho — chat/post/story media
  original quality hi rehta hai. Cloudinary configured ho to photo
  account me save hokar sab doston ko dikhti hai; configured na ho to
  photo sirf usi device par rehti hai (app me ye baat saaf likhi aati hai)
- **Refresh restore:** page refresh karne par wahi tab/chat/profile
  khulta hai jahan the (route device par aur URL hash me yaad rehta
  hai, jaise `#/chat/...`). Logout par ye saaf ho jata hai; dusra
  account login kare to purana route restore nahi hota

### Themes (naya UI)
Phone-first naya design, **6 themes** — Settings ya upar palette button se
badlein. Choice device par aur account me dono jagah save hoti hai:

| Theme | Type |
|---|---|
| Midnight (gehra baingani) | Dark |
| Ocean (samundar neela) | Dark |
| Sunset (shaam ke rang) | Dark |
| Forest (hara bhara) | Dark |
| Pearl (saaf halka) | Light |
| Rose (gulabi halka) | Light |

### Chat wallpaper aur fonts
- **10 built-in chat wallpapers** — Midnight gradient, Samundar ki
  lehrein, Sunset rang, Jungle hara, Galaxy taare, Geometric shapes,
  Dots minimal, Paper halka, Neon grid, Phool-patti — plus theme
  default. Settings → **Chat wallpaper** ya chat info se badlein, live
  preview ke saath. Sab code se bane gradients/patterns hain, koi
  bahari image nahi. Upar halki parat (scrim) rehti hai taaki messages
  har theme me saaf padhe jayein
- **Apni gallery photo wallpaper:** gallery se photo choose karke crop
  (drag + zoom) karke chat ke peeche lagayein. Cloudinary configured ho
  to photo account me save hokar sab devices par sync hoti hai;
  configured na ho to sirf usi device par rehti hai (UI me note aata hai)
- **6 font style:** Simple (default), Gol-mol friendly (Nunito),
  Elegant serif (Playfair Display), Haath ki likhai (Caveat),
  Typewriter (Space Mono), Bold display (Baloo 2). Settings → **Font**
  se preview dekh kar choose karein; poori app aur chat messages usi
  font me dikhte hain. Sirf chuna hua font Google Fonts se load hota
  hai, Hindi (Devanagari) ke liye fallback hamesha rehta hai
- Wallpaper aur font ki pasand bhi settings ke saath device + account
  dono me save rehti hai

### Language (bhasha) aur settings jo hamesha save rehti hain
- App ki **default language English** hai. Settings se (ya login screen
  se hi) **English / हिन्दी (Hindi, Devanagari) / Hinglish (Roman Hindi)**
  me se koi bhi language choose kar sakte hain — poora app (chat, feed,
  settings, admin panel, dates/times) usi language me ho jata hai
- **Settings hamesha save rehti hain:** language, theme, privacy
  (profile Public/Private, last seen / search me dikhna), notification pasand aur chat pasand
  (Enter se bhejna, read receipts, disappearing default) — ye sab
  **device par bhi** aur **account me bhi** (`users/{uid}.settings`)
  save hota hai. Kitni bhi baar logout/login karo, dusre phone par
  login karo — wahi settings milengi. Jo setting sabse haal me badli
  gayi ho, wahi jeet-ti hai
- "Device se local data saaf karo" cache/drafts hatata hai, lekin
  language/theme pasand device par rehne deta hai

### Doston ka circle
- Naam ya username se user search, friend request bhejna / accept / reject
- Friends list, **online / last seen** (privacy toggle ke saath band bhi
  kar sakte hain)
- Kisi ko bhi **block / unblock** karna

### Chat (private + group)
- Real-time text messages, typing indicator, read ticks (✓✓), unread count
- **Photo/video original quality me** — koi compression nahi. Saamne wale
  ko preview ke saath **"Original download karo"** link milta hai, jisse
  asal file bina quality khoye download hoti hai
- Photo/video ke saath **caption**, aur **ek baar dekhne wala (view once)**
  option — ek baar khulne ke baad dobara nahi khulta, download link bhi
  nahi milta (screenshot phir bhi liya ja sakta hai)
- **Voice message** — mic dabao, bolo, bhejo; chat me hi play hota hai
- **Document/file** bhejna (PDF, zip, kuch bhi) original naam ke saath
- **Poll** — sawaal + 6 tak options, vote aur live result sabko dikhta hai
- Reply, emoji reactions, edit, delete (mere liye / sabke liye), pin,
  **star**, **forward** kisi aur chat/group ko
- Chat list me **search, pin chat, archive, mute, mark unread, chat
  saaf/delete (sirf mere liye)**
- **Gayab hone wale messages** — har chat ke liye timer: band / 24 ghante /
  7 din. Time pura hone par message dono taraf se gayab ho jata hai
- **Chat retention (auto-delete, v1.2.0)** — har chat ke messages
  **1 / 3 / 7 (default) / 15 din** me auto-delete hote hain.
  **"Kabhi delete nahi" option jaan-bujh kar nahi hai** (max 15 din),
  taaki database halka rahe aur free plan par load na pade. Setting
  chat info se badalti hai (group me sirf group admin), nayi chats ka
  default Settings → Chat se. **Starred/pinned messages kabhi
  auto-delete nahi hote.** Delete se 24 ghante pehle chat me warning
  banner aata hai exact date+time ke saath, **PDF download** button ke
  saath (poori chat PDF me save karo) — ya "Delete hone do". Time
  ghataane par purane messages ko 24 ghante ki mohlat milti hai.
  Disappearing timer aur retention me jo chhota hai wahi lagta hai.
  Expired messages chat khulne par Firestore se delete hote hain
  (rules bhi yahi kehte hain; starred/pinned rules se bhi bacha hai)
- **Chat PDF export** — chat info se poori chat PDF me (naam,
  date-time, messages, photo preview + original download link).
  Browser ke "Save as PDF" se file banti hai
- **Media auto-download (Settings → Chat, default band)** — ON ho to
  aayi photo/video khud device me save hoti hai, "sirf Wi-Fi par"
  option ke saath. Sach ye hai: browser kabhi-kabhi bina tap ke
  download rok deta hai, aur file gallery ki jagah Download folder
  me ja sakti hai
- Chat ke andar search, draft auto-save

Media limits (free plan ke hisaab se): photo **25 MB**, video **100 MB**,
document **25 MB**, voice **10 MB**. Original quality jaati hai, isliye
bade video soch-samajh kar bhejein — free storage/bandwidth jaldi bharta hai.

### Groups
- Naam, photo, **description**, members add/remove, multiple admins
- **Invite link / code** — admin link banata hai, dost link kholkar ya
  8-akshar code likhkar khud group join kar leta hai. Bina sahi code
  jaane koi group me nahi ghus sakta (rules check karte hain)
- Group me poll, voice, photo/video — sab chat features; mute, leave,
  admin ke liye group delete

### Feed aur stories
- **Feed:** text / photo / video posts (original quality, download link
  ke saath), like, comment + replies, post dost ko share. Har post
  **Public** (sab logged-in users) ya **Sirf dost** ho sakti hai —
  composer me choice milti hai, default aapki profile privacy se aata hai
- **Post download permission (user ke haath me):** har post ke liye
  choose karo ki photo/video original download kaun kar sakta hai —
  **Sirf dost / Koi bhi / Koi bhi nahi**. Composer me choice milti hai,
  default Settings → Privacy (**"Post kaun download kar sakta hai?"**)
  se aata hai aur device + account me save rehta hai. Lagi hui post ko
  uske **three-dot menu** se badalne par wahi choice nayi posts ka
  default bhi ban jati hai. Purani post (bina field ke) = sirf dost.
  Khud ki post hamesha download hogi. **Admin har post/story/media
  download kar sakta hai — lekin sirf Admin Panel se** (panel me
  posts, stories aur chat messages par original download link hai,
  permission kuch bhi ho). Normal feed/story/chat me admin ko bhi
  wahi permission lagti hai jo sabko lagti hai — ye jaan-bujh kar
  hai, taaki kisi user ko pata na chale admin kaun hai.
  Ye rok app-level hai (button dikhta/chhupta hai) — direct Cloudinary
  link jiske paas ho wo file khol sakta hai
- **Profile Public / Private (user ke haath me):** Settings → Privacy
  se choose karo. **Profile photo hamesha sabko dikhti hai** (dost ho ya
  na ho). Public profile par koi bhi logged-in user cover, about aur
  public posts dekh sakta hai; Private par non-friends ko sirf photo,
  naam aur username dikhta hai (locked notice + friend request button).
  Default **Private** hai. Profile choice badalne se purani posts nahi
  badalti — sirf nayi posts ka default badalta hai
- **Phone back button / swipe-back:** app band nahi hoti — pehle
  khula modal/picker band hota hai, phir chat room se chat list, phir
  pichla tab, phir Home. Sirf Home par back dabane se app band hogi
  (installed PWA aur Chrome tab dono me)
- **Stories:** photo, video ya text — **24 ghante** baad story ka
  document Firestore database se khud delete ho jata hai (app khulne
  par cleanup sweep expired stories hata deta hai, isliye backend par
  load/storage nahi badhta). Photo story **7 second** dikhti hai,
  video story **max 10 second** ki hoti hai (lambi video saaf message
  ke saath reject — trim karke bhejo; photo max 15 MB, video max
  25 MB). **Long-press** (dabaye rakho) par story ruk jati hai,
  chhodne par wahi se chalti hai; left/right tap = pichli/agli.
  Viewers list, private reply, original download — sab story ke
  **three-dot menu** me hai (apni story par delete bhi wahi se)
- **Story privacy (Settings → Privacy):** do alag options —
  **story kaun dekh sakta hai** (Sirf dost / Koi bhi (public) /
  Sirf main (private)) aur **story kaun download kar sakta hai**
  (Sirf dost / Koi bhi / Koi bhi nahi). Default dono **Sirf dost**
  hain; choice device + account me save rehti hai aur nayi stories
  par lagti hai. Lagi hui story ko viewer ke three-dot menu se
  badalne par wahi choice nayi stories ka default bhi ban jati hai.
  Dekhne ki asal suraksha Firestore rules se hai (public = koi bhi
  logged-in user, friends = sirf audience, private = sirf khud).
  Download wali rok app-level hai — media ka direct Cloudinary link
  jiske paas ho wo file khol sakta hai, isliye "koi bhi nahi" ka
  matlab hai app me download button nahi dikhega (khud ki story
  hamesha download kar sakte ho)
- **Post limit (hafta, v1.2.0)** — rolling 7 din me zyada se zyada
  **10 post**, unme zyada se zyada **3 video post** (original quality
  me hi). Sab par lagti hai, admin par bhi. Composer me bacha hua
  count dikhta hai; limit puri ho to saaf message exact date/time ke
  saath kab phir post kar sakte ho. Ye rok **app-level** hai —
  Firestore rules count query enforce nahi kar sakte, lekin aam user
  ke liye ye pakki rok hai aur backend halka rehta hai
- Kisi post/message/story par **Report** — shikayat seedha admin ko jaati hai

### Notifications
- App ke andar notifications — messages, friend requests, likes, comments
- Admin ka **announcement** sabko upar banner me dikhta hai

### Local-first data (device par data)
- Chats/messages pehle **user ke apne device** par save hote hain
  (Firestore ka persistent cache). Bina internet purani chat padh sakte
  hain; offline bheja message queue me rehkar internet aate hi sync ho
  jata hai
- Profile → **"Mera data is device par"**: kitni jagah use ho rahi hai,
  apna data JSON me download (media ke original links ke saath), aur
  device se local data saaf karke logout

---

## Admin Panel (app owner ke liye)

App ke owner ko **poora control** milta hai. Admin Panel sirf admin ko
dikhta hai — entry sirf **Profile → Account** ke andar hai, header me
koi shield button nahi hai (screen share/screenshot me pehchan leak
na ho). Normal UI me admin bilkul normal user jaisa hai: private
profile use bhi locked dikhti hai, download permission use bhi
lagti hai, dusron ki chat/post wo normal screen se nahi khol/delete
kar sakta — saari power sirf panel ke andar hai. Asli suraksha
Firestore rules se aati hai — sirf UI chhupana nahi hai.

Admin ye sab kar sakta hai:

- **Stats:** kul users, chats/groups, posts, stories, khuli reports ki ginti
- **Storage dashboard (v1.2.0):** panel ke **Storage** tab me backend
  ka andaza — media (Cloudinary free ~25 GB) aur database (Firestore
  free 1 GB) kitna use hua, kitna bacha, % bar ke saath; users/chats/
  messages/posts/stories/documents ki ginti; roz ki free limit
  (50,000 reads / 20,000 writes) ki jaankari aur Firebase/Cloudinary
  console ke link. **Ye estimate hai** — asal usage console me hi
  dikhta hai. Normal UI me iska kuch nahi dikhta
- **Users:** saare users ki list + search; kisi ko **restrict (ban)** ya
  unban karna — restricted user login to kar payega lekin message/post/
  story kuch nahi bhej payega, use "Account restricted hai" screen dikhegi.
  Ye rok **rules level** par hai, app se bypass nahi hoti
- **User profile delete** (username bhi free ho jata hai; login account
  Firebase Console → Authentication se alag se delete karna hota hai)
- **Reports:** users ki shikayatein dekho, content delete karo, user ko
  restrict karo, report solve mark karo
- **Announcement:** sab users ko banner sandesh bhejo / delete karo
- **Saari chats:** har private chat aur group ke messages dekho, galat
  message delete karo, poori chat/group delete karo
- **Posts / Stories:** saari posts aur stories dekho, koi bhi delete karo

### Admin kaise banein (ek baar ka setup)

1. Pehle app me **apna normal account** banao (username + password se login
   karo) — admin bhi pehle ek user hota hai.
2. [Firebase Console](https://console.firebase.google.com) → apna project
   → **Firestore Database** → **Start collection** → Collection ID:
   `admins`
3. Document ID me **apna UID** likho. UID kahan milega: Console →
   **Authentication → Users** me apne username wale account
   (`username@yari.local`) ke saamne User UID dikhta hai. Document me ek
   field daal do, jaise `role` = `owner` (string).
4. App refresh karo — **Profile → Account** me Admin Panel ki entry
   aa jayegi (header me jaan-bujh kar koi nishan nahi hai).

> **Dhyaan dein:** Jiske paas `admins/{uid}` document hai, wo **sab kuch**
> dekh aur delete kar sakta hai — saari private chats bhi. Admin sirf
> app owner ko hi banayein. Users ko ye baat app ke "YARI ke baare me"
> me saaf likhi bhi hai.

---

## Kaise kaam karta hai? (How it works)

- **Login:** Username ko andar hi andar ek internal email
  (`username@yari.local`) me badal kar Firebase Authentication use hota
  hai, aur user ka asli email+password usi account se **link** ho jata
  hai — isliye username aur email dono se login chalta hai aur password
  reset email bhi ja sakta hai.
- **Unique username + email:** Firestore ke `usernames/{username}` aur
  `emails/{emailLower}` reservation documents (transaction me bante
  hain); rules profile create par email + reservation dono maangte hain.
- **Device sessions:** `users/{uid}/devices/{deviceId}` documents
  (label, firstSeen, lastSeen heartbeat har ~10 minute). Login par app
  active devices gin kar 3 se zyada par entry rokta hai; admin exempt.
- **Sync:** Firestore ke real-time listeners. Posts/stories ki audience
  (author + us samay ke dost) document me save hoti hai. Rules:
  public post/story koi bhi logged-in user, friends wali sirf
  audience, private story sirf author padh sakta hai (app do
  rules-compatible queries — audience + public — merge karta hai).
- **Media:** File seedha browser se Cloudinary par **original** upload
  hoti hai (unsigned upload preset). Firestore doc me sirf link
  (`mediaUrl`), `mediaPublicId`, original filename aur size save hota
  hai. Screen par Cloudinary URL transformation se halki preview dikhti
  hai; "Original download karo" `fl_attachment` transformation se asal
  file download karata hai — **koi quality loss nahi**.
- **Voice:** Browser ka `MediaRecorder` mic se record karta hai, file
  Cloudinary par jaati hai, chat me audio player se bajti hai.
- **Poll vote / reactions / read ticks:** Message document ke andar hi
  map/array me save hote hain — alag collection nahi, free plan friendly.
- **Pin/archive/starred/blocked/settings:** User ke **private state**
  (`users/{uid}/private/state`) me — sirf khud (aur admin) padh sakta
  hai, dusre users ko raw profile doc se ye nahi milta. Login par
  purane profile fields khud migrate + scrub ho jate hain.
- **Disappearing messages:** Message par `expiresAt` lagta hai; time pura
  hone par app use chhupa deta hai aur delete karne ki koshish karta hai
  (rules expired message delete karne dete hain). Koi server job nahi hai,
  isliye delete tabhi hota hai jab koi member chat khole — tab tak message
  kisi ko dikhta bhi nahi.
- **Offline:** Firestore persistent cache (IndexedDB) + service worker
  (app shell aur dekhi hui photos). Video/voice hamesha network se chalta hai.

---

## Data aur privacy

- **GitHub repo me sirf code hai.** Chat, photo, password — kuch bhi repo
  me nahi jata.
- **Data pehle device par** save hota hai, lekin dost tak pahunchane ke
  liye Firebase (Firestore) se sync bhi hota hai. Device-only storage se
  dusre phone tak message ja hi nahi sakta.
- **End-to-end encryption nahi hai.** Rules dusre users ko rok te hain,
  lekin **app admin aur Firebase project owner database dekh sakte hain**.
  Ye baat app me users ko saaf batayi gayi hai.
- **Media Cloudinary par public URL par rehta hai** — jiske paas link ho,
  wo file khol sakta hai, chahe wo YARI user na ho. Link guess karna
  mushkil hai (random public ID), lekin bahut private cheezein soch kar
  bhejein. View-once par download link nahi milta, lekin screenshot ya
  screen recording rokna browser me possible nahi hai. Isi wajah se
  story aur post **download** ki "sirf dost / koi bhi nahi" pasand
  app-level hai (button dikhta/chhupta hai) — direct link rules se
  nahi rukta. Story **dekhne** ki pasand rules se asal me band hai.
  Admin ko har media ka original download **Admin Panel** me hamesha
  milta hai; normal UI me use bhi sab wali permission lagti hai.
- **Public post / public profile** ka matlab hai YARI ke sab logged-in
  users use dekh sakte hain (bina login wale nahi). Private profile ke
  cover/about aur friends-only posts Firestore rules se bhi band hain —
  sirf audience padh sakti hai. Profile photo jaan-bujh kar sabko
  dikhti hai.
- Password Firebase Auth ke paas surakshit (hashed) rehta hai; app ya
  admin use dekh nahi sakta.

---

## App kaise use karein (for users)

1. YARI ka link Chrome me kholo.
2. **Account banao** — naam, unique username, apna password.
3. **Dost** tab me doston ko username se search karke friend request bhejo.
4. Request accept hote hi chat, photo, video, voice — sab shuru.
5. Phone par app install karo: login screen ya Home par dikhne wale
   **Install YARI app** button ko ek tap karo — phone ka install dialog
   khul jayega. Button na dikhe to Profile → Settings → **YARI app
   install karo**, ya Chrome menu (⋮) → **Add to Home screen /
   Install app**. Phir YARI asli app ki tarah khulega.
6. Theme badalna ho to upar palette button ya Profile → Settings → Theme.

---

## Apni copy khud host karein (self-hosting)

### Step 1 — Repo apne account me lein
Is repo ko fork karein ya files apne naye GitHub repo me upload karein.

### Step 2 — Firebase project banayein (free Spark plan)
1. [Firebase Console](https://console.firebase.google.com) me naya project
   banayein (Analytics band rakh sakte hain).
2. **Authentication → Get started → Sign-in method → Email/Password** on
   karein.
3. **Authentication → Settings → Authorized domains** me apna GitHub Pages
   domain jodein (jaise `yourname.github.io`).
4. **Firestore Database → Create database** — Production mode, apne paas
   ka region (India ke liye `asia-south1` Mumbai).
5. Firestore → **Rules** tab me is repo ki `firestore.rules` ka poora
   content paste karke **Publish** karein.
6. Project settings → **Your apps → Web app** add karein, config copy
   karke `js/firebase-config.js` me paste karein.
7. **Storage banane ki zaroorat nahi hai** — free Spark plan par Firebase
   Storage ke liye Blaze (paid) chahiye, isliye media Cloudinary par
   jata hai (Step 3). `storage.rules` sirf tab kaam aayegi jab aap kabhi
   Blaze lekar Storage on karein; abhi wo unused hai.

### Step 3 — Cloudinary setup (media ke liye, free)
1. [cloudinary.com](https://cloudinary.com) par free account banayein.
2. Dashboard par **Cloud name** dikhta hai — note kar lein.
3. **Settings (gear) → Upload → Upload presets → Add upload preset**:
   - **Signing mode: Unsigned** (ye zaroori hai)
   - Preset ka naam note kar lein (jaise `yari_unsigned`)
   - **Folder:** `yari` rakh sakte hain
   - Suraksha ke liye preset me **max file size** aur allowed formats
     set kar dein (photo/video/audio/document) — unsigned preset ka naam
     browser me dikhta hai, isliye ye limits hi asal rok hain
4. `js/media-config.js` me dono values bharein:
   ```js
   export const CLOUDINARY_CLOUD_NAME = "aapka-cloud-name";
   export const CLOUDINARY_UPLOAD_PRESET = "yari_unsigned";
   ```
5. Jab tak ye placeholder hain, app me **text chat chalega** aur media
   bhejne par saaf message aayega ki media setup abhi baki hai.

### Step 4 — GitHub Pages on karein
Repo → **Settings → Pages → Deploy from a branch → `main` / root**.
Kuch minute me site `https://yourname.github.io/REPO/` par live ho jayegi.

### Step 5 — Admin banein aur test karein
Upar wale **"Admin kaise banein"** steps se khud ko admin banayein. Phir
do alag accounts (dusra browser/incognito) se test karein: signup,
duplicate username reject, friend request, text/photo/video/voice chat,
poll, group invite link, feed post, story, announcement, report, aur
kisi test user ko restrict karke dekhein ki use restricted screen dikhti hai.

### Free plan par chalana
- **Firebase Spark:** Firestore reads/writes ki roz ki limit hoti hai.
  App usi hisaab se bana hai — presence heartbeat 5 minute me ek baar,
  typing throttled, listeners par limits, online dost ko alag notification
  document nahi banta.
- **Cloudinary free:** Storage, bandwidth aur transformations ki monthly
  limit hoti hai. Original-quality video sabse zyada khata hai — doston
  ko samjhayein ki bahut bade video roz-roz na bhejein. Limit khatm hone
  par upload fail hoga, purani files/links waise hi chalte rahenge.
- **Stories** 24 ghante baad Firestore database se delete ho jati hain:
  app load / story list aane par cleanup sweep expired story documents
  hata deta hai (rules expired story ko koi bhi signed-in user delete
  karne dete hain; koi server job nahi chahiye). Lekin media **file**
  Cloudinary par reh sakti hai — unsigned upload se file delete
  possible nahi, aur free setup me server job bhi nahi hai. Document
  delete hote hi link app me kahin nahi dikhta. Quota bachane ke liye
  story par sakht limits hain (photo 15 MB, video 10 second / 25 MB)
  aur story video screen par halki compressed stream (720px, q_auto)
  me chalti hai — original file download ke liye waisi hi rehti hai.
  Cloudinary dashboard se purani story files kabhi-kabhi saaf kar
  sakte hain.

---

## Tech stack

- Vanilla HTML/CSS/JavaScript (ES modules), **koi build step nahi**
- Firebase JS SDK 10.14.1 (CDN) — Auth + Firestore (persistent local cache)
- Cloudinary unsigned upload (browser se seedha, `XMLHttpRequest` progress ke saath)
- PWA: manifest + service worker (offline shell, photo cache)
- Hosting: GitHub Pages

## Project structure

```
index.html                  App shell + theme flash rokne wala script
css/styles.css              Poora design + 6 themes (CSS variables)
js/app.js                   Bootstrap, setup screen, keyboard-safe viewport
js/main.js                  Auth state, subscriptions, navigation, banner,
                            banned screen, invite-link handling
js/core.js                  Shared state, helpers, icons, toast/modal,
                            chat prefs, starred, report modal
js/auth.js                  Signup/login/logout (unique username + mandatory email)
js/devices.js               3-device limit (admin exempt), device sessions
js/chat.js                  Chat list, chat room, voice, poll, view-once,
                            forward, disappearing, group invite
js/friends.js               Search, friend requests, block/unblock
js/social.js                Home, feed, stories
js/notifications.js         In-app notification center
js/profile.js               Profile, settings, theme picker, password
js/admin.js                 Admin Panel (sirf admin login par lazy-load)
js/private-state.js         Private user state (settings/blocked/starred/prefs)
js/media.js                 Cloudinary upload, preview/download URL
js/media-config.js          Cloudinary cloud name + upload preset
js/themes.js                6 themes ki list aur apply logic
js/appearance.js            Chat wallpapers, fonts, gallery photo crop,
                            device-local photo store (IndexedDB)
js/i18n.js                  Language system: English (default) / Hindi / Hinglish
js/version.js               App version (semver) + build date
js/update.js                Smooth update banner (reload sirf user ke tap par)
js/safety.js                Error safety net (blank screen kabhi nahi)
version.json                Live version check ke liye (kabhi cache nahi hota)
scripts/backup-release.sh   Release ka backup zip banata hai
scripts/health-check.sh     Live site + version verify karta hai
js/settings.js              Settings jo hamesha save rehti hain (device + account)
js/local-data.js            Device data: usage, export, clear
js/firebase-config.js       Apne Firebase project ki config
js/firebase-init.js         Firebase SDK setup (local-first cache)
firestore.rules             Firestore security rules (admin/ban/report…)
storage.rules               Sirf Blaze + Storage on karne par kaam aayegi
sw.js                       Service worker (offline cache)
manifest.webmanifest        PWA manifest
icons/                      App icons
```

## Data model (Firestore)

| Collection | Kya hai |
|---|---|
| `users/{uid}` | Public profile: naam, username, **email (zaroori)** + emailLower, bio, about, photo/cover URL, **banned**, privacy mirror (sirf profileVisibility/showLastSeen/discoverable), lastSeen (sirf jab last-seen on ho) |
| `users/{uid}/private/state` | **Private** (sirf khud + admin): `settings` (language/theme/privacy/notifications/chat pasand + `appearance`: wallpaper/font), `blocked`, `starredMessages`, `chatPrefs` (pin/archive/clear), private lastSeen |
| `usernames/{usernameLower}` | Unique username reservation |
| `emails/{emailLower}` | Unique email reservation (uid, email) — ek email = ek account |
| `users/{uid}/devices/{deviceId}` | Device session: label, firstSeen, lastSeen (3-device limit, admin exempt) |
| `admins/{uid}` | Admin hone ka saboot (Console se banta hai) |
| `friendRequests/{from_to}` | Pending friend requests |
| `friendships/{uidA_uidB}` | Dosti (dono uid sorted) |
| `conversations/{id}` | DM/group: members, admins, naam, description, photo, inviteCode, disappearAfterSec, lastMessage, unread, pinnedMessage, mutedBy |
| `conversations/{id}/messages/{id}` | Message: text/type, mediaUrl + mediaPublicId + fileName/fileSize, voice duration, poll (question/options/votes), viewOnce/viewedBy, replyTo, reactions, readBy, expiresAt |
| `conversations/{id}/typing/{uid}` | Typing indicator |
| `inviteCodes/{code}` | Group invite code → convId |
| `posts/{id}` + `comments` | Feed post (audience, **visibility: public/friends** — purani post bina field ke = friends, **download: public/friends/none** — purani post = friends, likes) aur comments/replies (comments parent post jaisi visibility) |
| `stories/{id}` | 24-ghante story (audience, viewers, expiresAt, **visibility: public/friends/private**, **download: public/friends/none**, video duration; 24h baad sweep se delete) |
| `notifications/{id}` | In-app notifications |
| `reports/{id}` | User reports (sirf admin padhta hai) |
| `announcements/{id}` | Admin ke banner sandesh — sirf `text` + `createdAt`, **createdBy nahi** (admin pehchan chhupi rahe) |

---

## Local development

```bash
# Koi bhi static server chalega, jaise:
python3 -m http.server 8000
# Browser me http://localhost:8000 kholein
```

Firebase config asli honi chahiye aur `localhost` Authorized domains me
hona chahiye (default hota hai). Cloudinary values bhare bina text chat
chalega, media par setup-pending message aayega.

---

## Known limitations (saaf-saaf)

- **Voice/video calling nahi hai.** Browser calling (WebRTC) ke liye
  TURN server chahiye hota hai jo free setup me bharosemand nahi milta,
  isliye aadha-adhura calling button nahi dala gaya. Voice **message**
  (record karke bhejna) poora kaam karta hai.
- **Background push notification nahi hai** — notification app ke andar
  dikhta hai, app band hone par phone par nahi aata.
- **End-to-end encryption nahi hai; admin sab dekh sakta hai** (upar
  "Data aur privacy" dekhein).
- **Media link public hai** — jiske paas Cloudinary link ho wo file khol
  sakta hai. View-once screenshot nahi rok sakta.
- **Password recovery:** har account par email hota hai, isliye reset
  email ja sakta hai — bas jis purane account ka email link nahi ho
  paya (email pehle se kisi aur login account par tha), wahan username
  login hi chalega aur password admin ko Console se reset karna padega.
  Google login par password hota hi nahi.
- **Ek email, do tareeke:** agar wahi email pehle email+password se aur
  phir Google se use ho (ya ulta), to Firebase kabhi-kabhi dusra tareeka
  rok kar pehle wale tareeke se login karne ko kehta hai — app ye saaf
  bata deta hai. Google + email-password ko ek karna (linking) abhi
  nahi hai; username account par email+password link hota hai.
- **Device limit app-level hai:** session documents aur login check se
  lagta hai; koi takneeki user Firestore ko seedha istemal kare to
  rules use apni hi devices likhne dete hain — ye dost-circle ke liye
  kaafi hai, bank-jaisi suraksha nahi.
- **User delete** app se sirf profile hatata hai; login account Console
  se delete karna hota hai. Uske purane messages/posts admin ko alag se
  hatane hote hain.
- **Disappearing message** tabhi hard-delete hota hai jab koi member chat
  khole (server job nahi hai); tab tak wo dikhta bhi nahi.
- **Stories ki media file** 24 ghante baad Cloudinary se khud nahi hatti.
- Chat me ek baar me **pichle 150 messages** load hote hain (purane
  messages server par rehte hain, scroll karke aur purane load karna
  abhi nahi hai).
- Ye chhote dost-circle ke liye hai — hazaaron users par free quotas
  (Firestore reads, Cloudinary bandwidth) jaldi khatm honge.

## Security notes

- Asli suraksha **firestore.rules** se aati hai: non-admin sirf apna data,
  admin sab kuch, banned user kuch naya nahi bana sakta, report sirf
  admin padhta hai, group join bina sahi invite code ke nahi hota.
- **Admin ki pehchan chhupi hai.** `admins/{uid}` document sirf khud/
  admin padh sakta hai; announcement me `createdBy` hota hi nahi
  (rules sirf `text` + `createdAt` allow karte hain, purane docs
  admin login par scrub ho jate hain); `usernames`/`emails` ki
  **list band** hai (sirf ek-ek `get`, list sirf admin ko); header
  me admin ka koi button/nishan nahi hai; normal UI me admin ko
  private profile/download/chat par koi khaas chhoot nahi milti —
  power sirf Admin Panel me hai, aur `admin.js` code bhi sirf admin
  login par lazy-load hota hai (normal user ke phone par download
  hi nahi hota, service-worker shell me bhi nahi hai).
  Tradeoff saaf hai: "admin sab download kar sake" wali baat panel
  se poori hoti hai — feed/story/chat me admin ko bhi sab wali
  download permission lagti hai, warna wahi button pehchan bata deta.
- **Private data private hai.** Settings, blocked list, starred
  messages aur chat prefs `users/{uid}/private/state` me hain (sirf
  khud + admin). Profile doc har logged-in user padh sakta hai
  (search/photo ke liye), isliye usme sirf public cheezein rehti
  hain. **Ek seema baki hai:** email profile doc me rehta hai (admin
  panel/search ke liye) — UI me dusre users ko nahi dikhta, lekin
  takneeki user raw doc padhkar email dekh sakta hai. Email ko
  poori tarah private karne ke liye profile ko public/private do
  docs me baantna padega, jo live app par bada badlav hai — abhi
  jaan-bujh kar nahi kiya gaya. Last-seen band ho to public
  `lastSeen` likha hi nahi jata (heartbeat private state me jata hai).
- **Download permission app-level hai** (post/story): button
  dikhta/chhupta hai, lekin media ka direct Cloudinary link jiske
  paas ho wo file khol sakta hai. Dekhne ki pasand (post/story
  visibility) rules se asal me band hai.
- Firebase web config aur Cloudinary cloud name/unsigned preset **secret
  nahi hain** — ye browser me dikhte hi hain. Cloudinary preset par size
  aur format limits zaroor lagayein, warna koi bhi preset naam jaan kar
  aapke Cloudinary par file upload kar sakta hai (aapki free limit khayegi).
- Rules badlein to Firebase Console me **Publish** karna na bhoolein —
  repo me file badalne se live rules nahi badalte. Nayi rules publish
  hone tak app purane tareeke se chalta rehta hai (private-state
  write fail ho to legacy field me likh deta hai, migration baad me
  scrub kar deti hai) — lekin asal suraksha rules publish hone par
  hi lagegi.

## Update & Rollback (update bina dikkat, dikkat aye to wapas)

User ko update kabhi zabardasti nahi milta: naya version background
me download hota hai, banner aata hai ("Naya version aa gaya hai —
Refresh karo"), aur reload sirf user ke tap par hota hai. Chat type
karte waqt auto-reload kabhi nahi hota, aur reload se settings,
drafts aur offline chat (localStorage/IndexedDB) safe rehte hain.
Naya version download/install fail ho jaye to purana version bina
dikkat chalta rehta hai — aadha update kabhi live nahi hota
(service worker ka shell cache atomic hai). Koi JS galti ho to app
blank nahi hota: dostana message + Refresh button dikhta hai, aur
boot par ek baar auto-reload hota hai (loop protection ke saath).

### Release checklist (har update se pehle)

1. Local test: app kholo, login, chat, post, story — sab chal raha ho.
   `node --check` saari JS par, i18n keys teeno language me.
2. Version bump: `js/version.js` aur `version.json` dono me naya
   version (semver) + build date. Settings → Account me version
   dikhta hai.
3. `sw.js` ka `SHELL_CACHE` bump karo (v16 → v17 …). Nayi JS file
   jodi ho to SHELL list me bhi dalo.
4. Backup banao: `scripts/backup-release.sh` — version ke naam ka
   zip `~/workspace/your_files/yari/releases/` me ban jayega.
5. Rules badli hon to order: pehle Firestore rules publish karo
   (purana app nayi rules ke saath chal sakta hai — naye fields
   optional rakho), phir files upload karo. Sirf JS badla ho to
   seedha upload.
6. GitHub par files upload karo (folder structure same rakho).
7. Verify: `scripts/health-check.sh` chalao — live files 200 aur
   live version local version se match hona chahiye. Phir phone par
   app khol kar banner/refresh aur main flows check karo.

### Rollback (update me dikkat aye to)

1. Sabse aasan: GitHub repo me **Commits** kholo, kharab commit par
   **Revert** karo (ya pichle sahi commit ki files dobara upload
   karo). Backup zip se bhi wahi files mil jayengi.
2. Rollback me version peeche mat karo — `js/version.js` +
   `version.json` me version ek patch aage badha do (jaise 1.1.1)
   aur `SHELL_CACHE` phir bump karo, taaki users ko "naya version"
   banner mile aur wo sahi code par aa jayein.
3. Rules bhi badli thi to Firebase Console me purani rules dobara
   Publish karo (backup zip ki `firestore.rules`).
4. `scripts/health-check.sh` se verify karo ki live version aur
   files sahi hain, phir phone par test karo.
5. User ka data rollback se nahi udta: chats/posts Firestore me
   hain, settings/drafts device par — code hi wapas jata hai.

### Backward compatibility ke niyam (naya field jodte waqt)

- Naya data field hamesha **optional** rakho; purane documents me
  wo field nahi hoga.
- `js/core.js` ke normalize functions (`normalizeConversation`,
  `normalizePost`, `normalizeStory`, `normalizeMessage`) me naye
  field ka default do — data load hote hi wahi se guzarta hai.
- UI me naye field ko `?.` ya `|| default` ke saath padho; array
  field ke liye `asArray()` use karo.
- Firestore rules me naya field optional rakho (required karne se
  purana cached app post/message bhejna band kar dega).
- Field hatana ho to pehle ek release me sirf likhna band karo,
  agle release me padhna band karo — ek saath dono kabhi nahi.

## Roadmap ideas

- Background push (Firebase Cloud Messaging)
- Purane messages scroll karke load karna (pagination)
- Voice/video calling (TURN server ke saath)
- Stories/disappearing media ka server-side auto-delete

## License

Abhi koi open-source license choose nahi kiya gaya hai. Code dekhna aur
apne dost-circle ke liye apni copy host karna theek hai; isse aage ke
use ke liye repo owner se poochh lein.
