# YARI — Doston ke liye private social app

**YARI ek private, friends-only social aur chatting web app hai** — chat,
photo, video, groups, feed aur stories, sirf aapke apne doston ke circle ke
liye. Ye browser (Chrome) me chalta hai, phone ki home screen par app jaisa
shortcut ban jata hai, aur koi app store se download karne ki zaroorat nahi
hai.

> **YARI** is a private social networking and messaging web app for a small
> circle of friends. It runs in the browser as an installable PWA, keeps each
> user's data on their own device first (local-first), and syncs through
> Firebase so messages reach friends in real time.

- **Platform:** Progressive Web App (PWA) — Chrome / modern mobile browsers
- **Hosting:** GitHub Pages (static site, no build step)
- **Backend:** Firebase Authentication + Cloud Firestore + Firebase Storage
- **Data model:** Local-first — data pehle user ke device par, phir sync

---

## YARI kya hai? (What is YARI?)

Bade public social networks par har koi aapko dekh sakta hai. YARI uska
ulta hai: ek **band, private circle** jahan sirf wahi log hain jinhe aapne
friend request accept karke joda hai. Koi public profile nahi, koi
ajnabee nahi — bas dost, unki chat, unki photos aur unki stories.

App teen hisson se banta hai:

| Hissa | Kaam |
|---|---|
| **Browser PWA** (ye repo) | Poora app — screens, chat UI, feed, stories. GitHub Pages se serve hota hai. |
| **User ka device** | Chats, messages aur dekhi hui photos ka local cache (IndexedDB). Offline bhi purani chat khulti hai. |
| **Firebase** | Login, real-time sync aur media storage — taaki message dusre dost ke phone tak pahunche. |

GitHub par **sirf code aur website** rehti hai. Users ka data (chat, photo,
password) kabhi is repo me nahi jata.

---

## Features

### Account
- Naam + **unique username** + apna password (letters, numbers, symbols —
  kuch bhi chalega, bas kam se kam **6 characters**; ye Firebase ki shart hai)
- Ek username sirf ek hi user le sakta hai. Case ka farq bhi nahi chalta —
  `Aarav` aur `aarav` ek hi username maana jata hai, aur dusra account
  banane par saaf error milta hai: *"Ye username pehle se liya hua hai"*
- Login device par yaad rehta hai; password Settings se badla ja sakta hai

### Doston ka circle
- Naam ya username se user search, friend request bhejna / accept / reject
- Friends list, online status aur last seen (privacy settings ke hisaab se)
- Kisi ko bhi block / unblock karna

### Private chat (1-to-1)
- Real-time text messages with timestamps, typing indicator, read ticks (✓✓)
- **Photo, video aur file** (PDF, documents, audio) bhejna aur receive karna
- Reply, emoji reactions, message edit, delete (mere liye / sabke liye), pin
- Chat ke andar search, unread count, draft auto-save
- Upload limits (free plan ke hisaab se): photo **15 MB** tak ki chalegi
  aur bhejne se pehle device par khud compress ho jati hai, video
  **20 MB**, file **10 MB** — chhote video bhejne ki aadat rakhein

### Group chat
- Private groups — naam, photo aur description ke saath
- Members add/remove, multiple admins, announcements pin karna
- Group me bhi photo/video, reactions aur replies; mute aur leave options

### Feed aur stories
- **Friends-only feed:** text / photo / video posts, like, comment aur
  comment replies; post ko kisi dost ko chat me share karna
- **Stories:** photo, video ya text status jo **24 ghante** me khud gayab
  ho jata hai; kisne dekha ye dikhta hai, story par private reply bhi hota hai

### Notifications aur profile
- App ke andar notifications — naye messages, friend requests, likes, comments
- Profile aur cover photo, bio, friends count, apni posts
- Dark / light mode, privacy settings (last seen, search me dikhna),
  blocked users ki list

### Local-first data (device par data)
- Chats, messages, profiles aur dekhi hui photos **user ke apne device par
  save** rehte hain — bina internet ke bhi app khulta hai aur purani chat
  padhi ja sakti hai
- Offline bheja gaya message queue me rehta hai aur internet aate hi khud
  sync ho jata hai
- Profile → **"Mera data is device par"** me har user dekh sakta hai ki
  device par kitni jagah use ho rahi hai, apna data **JSON file me
  download** kar sakta hai, aur chahe to **device se local data saaf** bhi
  kar sakta hai (account aur chats server par rehte hain, dobara login par
  wapas sync ho jate hain)

---

## Kaise kaam karta hai? (How it works)

```
┌─────────────────────┐        ┌──────────────────────────┐
│  User ka phone /    │        │  Firebase (private       │
│  browser (PWA)      │◄──────►│  backend)                │
│                     │  sync  │  • Authentication        │
│  • App screens      │        │  • Cloud Firestore       │
│  • Local cache      │        │    (messages, posts, …)  │
│    (IndexedDB)      │        │  • Firebase Storage      │
│  • Dekhi hui photos │        │    (photo / video / file)│
└─────────────────────┘        └──────────────────────────┘
            ▲
            │  sirf code + website
┌─────────────────────┐
│  GitHub Pages       │   Is repo ka code yahan host hota hai.
│  (static hosting)   │   User data yahan kabhi nahi jata.
└─────────────────────┘
```

1. User browser me app kholta hai. GitHub Pages sirf HTML/CSS/JavaScript
   bhejta hai — iske baad app seedha Firebase se baat karta hai.
2. Login **username + password** se hota hai. Andar hi andar username ek
   internal email (`username@yari.local`) me badal kar Firebase
   Authentication use hota hai; users ko ye kabhi dikhta nahi, aur unka
   asli email kahin istemal nahi hota.
3. Messages, posts aur stories Cloud Firestore me rehte hain aur
   **security rules** se band hain — sirf chat ke members hi us chat ke
   messages padh sakte hain, feed/stories sirf doston ko dikhti hain.
4. Photo, video aur files Firebase Storage me upload hoti hain.
5. Har device par Firestore ka **offline cache (IndexedDB)** chalta hai,
   isiliye data pehle device par save hota hai, offline padha ja sakta hai,
   aur connection wapas aane par apne aap sync ho jata hai.

---

## Data aur privacy

Seedhi aur sachhi baatein:

- **Code GitHub par, data device par + Firebase par.** Is public repo me
  sirf app ka code hai. Kisi user ki chat, photo ya password repo me
  kabhi nahi jata.
- **Data pehle user ke apne device par** save hota hai (local-first).
  Sirf device par rakhne se message dusre dost ke phone tak kabhi nahi
  pahunchega, dusre phone par login bhi nahi hoga, aur username unique
  bhi nahi reh payega — isiliye delivery aur account ke liye Firebase
  sync zaruri hai.
- **End-to-end encrypted nahi hai.** Data Firebase par security rules ke
  saath surakshit hai, lekin jo vyakti Firebase project ka admin hai, wo
  Firebase Console se database dekh sakta hai. Ye baat app ke
  Settings → "YARI ke baare me" me bhi likhi hai. YARI bharosemand doston
  ke chhote circle ke liye bana hai.
- **Password** Firebase Authentication sambhalta hai (hash hokar rehta
  hai — koi use dekh nahi sakta, admin bhi nahi). Login username se hota
  hai, isliye email se password recovery nahi hai; password bhool jane
  par project admin Firebase Console se reset kar sakta hai.
- Device par cache rehta hai, isliye phone kisi aur ke haath lage to
  khula hua YARI dikh sakta hai. Phone lock rakhein; shared device par
  "Device se local data saaf karo" karke logout kar dein.

---

## App kaise use karein (for users)

1. App ka link Chrome me kholein:
   `https://<your-username>.github.io/YARI/`
   (asli link is baat par nirbhar hai ki app kis GitHub account se host
   ho raha hai)
2. **Account banao** — apna naam, ek unique username aur password rakhein
   (kam se kam 6 characters).
3. **Home-screen shortcut banayein:** Chrome me upar right **⋮ menu →
   "Add to Home screen" / "Install app"**. Home screen par YARI ka icon
   aa jayega aur app full-screen, app ki tarah khulega.
4. **Dost tab** me doston ko username se search karke friend request
   bhejein. Request accept hote hi chat, photo, video sab chalega.
5. Password yaad rakhein — bhool jane par app admin se reset karwana
   padega.

> Note: Nayi website Google search me turant nahi aati. Sabse asaan
> tareeka hai link doston ko bhej dena aur unse ek baar shortcut banwa
> lena — phir search karne ki zaroorat hi nahi padti.

---

## Apni copy khud host karein (self-hosting)

Aap YARI ki apni copy apne GitHub account aur apne Firebase project par
chala sakte hain. Koi build step nahi hai — ye seedha HTML/CSS/JavaScript
hai. Kul milakar lagbhag 15 minute ka setup hai, aur chhote circle ke
liye free tiers kaafi hain.

### Step 1 — Repo apne account me lein

Is repo ko **fork** karein, ya clone karke apne naye repo me push karein:

```bash
git clone https://github.com/<your-username>/YARI.git
cd YARI
```

GitHub Pages free plan par public repo se chalta hai. Repo public rakhne
se sirf code dikhta hai — users ka data repo me hota hi nahi.

### Step 2 — Firebase project banayein

1. [Firebase Console](https://console.firebase.google.com) par jaakar
   **Add project** karein (Google Analytics off rakh sakte hain).
2. **Build → Authentication → Get started**, phir **Sign-in method** me
   **Email/Password** enable karein. (Username login andar internal email
   me badalta hai, isliye ye on karna zaruri hai.)
3. **Build → Firestore Database → Create database** — apne paas ka
   location chunein (jaise `asia-south1` Mumbai) aur **Production mode**
   rakhein.
4. **Build → Storage → Get started** — wahi location, Production mode.
   > ⚠️ **Free plan wali chetaavni:** kuch naye Firebase projects me
   > Storage on karne ke liye Blaze (pay-as-you-go) plan aur card
   > maanga ja sakta hai. Agar aisa dikhe to **bina soche-samjhe card
   > mat lagayein** — pehle tay karein ki aapko paid plan chahiye ya
   > nahi. Bina Storage ke bhi text chat, dost, groups aur text
   > stories chalte rahenge; sirf photo/video/file upload nahi hoga.
   > Plan ki shartein samay ke saath badalti hain — Firebase Console
   > jo dikhaye wahi final hai.
5. **Project settings → Your apps → Web app (`</>`)** add karein
   (Firebase Hosting wala checkbox na lagayein). Jo `firebaseConfig`
   values milein, unhe is project ki **`js/firebase-config.js`** file me
   placeholder values ki jagah paste kar dein.
   > Ye web config secret nahi hoti — har website par public rehti hai.
   > Asli security neeche wale rules se aati hai.
6. **Security rules publish karein** (bahut zaruri — bina iske data
   surakshit nahi hoga):
   - Firestore Database → **Rules** tab me is project ki
     **`firestore.rules`** file ka poora text paste karke **Publish**
     karein.
   - Storage → **Rules** tab me **`storage.rules`** ka text paste karke
     **Publish** karein.
7. **Authentication → Settings → Authorized domains** me apna GitHub
   Pages domain add karein: `<your-username>.github.io`. Ye bhool jane
   par login par error aayega.

### Step 3 — GitHub Pages on karein

1. Repo me **Settings → Pages** kholein.
2. **Build and deployment → Source: GitHub Actions** chunein.
3. Is project me `.github/workflows/pages.yml` pehle se hai — `main`
   branch par har push par site khud deploy ho jati hai. Deploy ke
   samay workflow `tools/generate_icons.py` chala kar PWA ke PNG icons
   bhi bana deta hai (icons repo me commit nahi hote, sirf
   `icons/logo.svg` commit hota hai).
4. Repo ke **Actions** tab me deploy complete hone dein (1–2 minute).
   Site is pate par khulegi:
   `https://<your-username>.github.io/YARI/`

### Step 4 — Pehle khud test karein

1. Site kholkar **Account banao**.
2. Dusre browser/phone (ya Chrome incognito) me dusra account banayein.
3. Ek se friend request bhejein, dusre se accept karein.
4. Chat me message, photo aur video bhej kar dekhein; group, post aur
   story bhi try karein.
5. Wahi username dobara banane ki koshish karein — error aana chahiye.
6. **Offline test:** chat kholkar internet band karein — purani chat
   dikhni chahiye. Message bhejein, phir internet on karein — message
   khud chala jana chahiye.
7. Profile → **"Mera data is device par"** me data download aur device
   data saaf karke dobara login karke dekhein ki sab wapas aata hai.

Jab tak `js/firebase-config.js` me placeholder values hain, app toota
hua nahi dikhta — ek saaf setup screen dikhti hai jo batati hai ki
Firebase setup baaki hai.

### Free plan (Spark) par chalana

YARI is tarah banaya gaya hai ki ye Firebase ke **free Spark plan** par
chale — koi paid feature, Cloud Functions ya Blaze plan istemal nahi
hota. GitHub Pages bhi public repo par free hai.

**Free me kya milta hai (plain shabdon me):**

- **Login (Authentication):** dost-circle ke liye kaafi se zyada free hai.
- **Firestore (chat ka data):** roz ki ek seema tak documents padhna,
  likhna aur delete karna free hai, aur kul milakar lagbhag 1 GiB tak
  data store ho sakta hai. Chhote circle ki roz ki chat isme aaram se
  aa jati hai.
- **Storage (photo/video/file):** kuch GB tak media store karna aur
  roz ki seema tak download free hai. Sabse pehle yahi bharta hai,
  khaaskar bade videos se.
- Exact numbers samay ke saath badalte rehte hain, isliye yahan likhe
  numbers ko pakka vaada na samjhein — current seema Firebase ki
  pricing page par dekhein aur Console me **Usage** tab dekhte rahein.

**Quota khatm ho jaye to kya hoga?**

- Spark plan par **achanak bill nahi aata** — card hi nahi laga hota.
- Us din ki seema khatm hone par app kuch der ke liye ruk sakta hai
  (naye message/post save nahi honge) aur seema reset hone par khud
  phir chalne lagega. Purana data device cache me dikhta rahega.
- Storage bhar jaye to naye photo/video upload ruk jayenge; purani
  media delete karne se jagah khaali hogi.

**Storage wali chetaavni (zarur padhein):** kuch naye Firebase
projects me Storage on karne ke liye Blaze plan aur card maanga ja
sakta hai. Aisa dikhe to **bina tay kiye card mat lagayein**. Bina
Storage ke text chat poora chalega, sirf photo/video/file upload nahi
hoga. Agar aap sirf free rehna chahte hain, to wahi sahi raasta hai.

**Free rehne ke tips (app khud bhi madad karta hai):**

- Photo bhejne se pehle device par khud compress ho jati hai — aam
  taur par kuch sau KB me simat jati hai.
- Video **20 MB** aur file **10 MB** se badi bheji hi nahi ja sakti;
  phir bhi chhote video bhejne ki aadat rakhein.
- Chat sirf haal ke messages load karti hai, presence/typing ke
  updates kam rakhe gaye hain — taaki roz ki free seema bache.
- Kabhi-kabhi purani stories aur badi purani media saaf kar dein;
  story 24 ghante baad dikhna band ho jati hai lekin uski file
  Storage me rehti hai jab tak delete na karein.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla HTML, CSS, JavaScript (ES modules) — no framework, no build step |
| PWA | Web App Manifest + Service Worker (offline app shell, viewed-photo cache) |
| Auth | Firebase Authentication (username mapped to an internal email) |
| Database | Cloud Firestore with offline persistence (IndexedDB local cache) |
| Media storage | Firebase Storage |
| Hosting / CI | GitHub Pages + GitHub Actions |
| Icons | `tools/generate_icons.py` (pure Python standard library) |

Design: deep purple / electric blue / cyan, dark background `#101014`,
light background `#F5F7FA`, mobile-first layout with bottom navigation
(Home, Chats, Dost, Groups, Profile) aur dark/light mode.

---

## Project structure

```
YARI/
├── index.html                  # App shell (splash, auth, views)
├── manifest.webmanifest        # PWA: naam, icons, standalone mode
├── sw.js                       # Service worker (offline shell + photo cache)
├── css/
│   └── styles.css              # Poora design (dark/light)
├── js/
│   ├── firebase-config.js      # ← Apni Firebase config yahan dalo
│   ├── firebase-init.js        # Firebase SDK (CDN) + offline cache setup
│   ├── app.js                  # Bootstrap + setup screen
│   ├── main.js                 # Navigation, real-time data subscriptions
│   ├── core.js                 # Shared state, utilities, icons
│   ├── auth.js                 # Signup/login (unique username)
│   ├── friends.js              # Search, friend requests, block
│   ├── chat.js                 # Private + group chat, media sharing
│   ├── social.js               # Home, feed, stories
│   ├── notifications.js        # In-app notification center
│   ├── local-data.js           # Device data: usage, download, clear
│   └── profile.js              # Profile + settings
├── icons/
│   └── logo.svg                # Logo (PNG icons deploy par bante hain)
├── tools/
│   └── generate_icons.py       # PWA PNG icons banata hai (Python stdlib)
├── firestore.rules             # Firestore security rules
├── storage.rules               # Storage security rules
├── firebase.json               # Firebase CLI config (optional)
└── .github/workflows/pages.yml # GitHub Pages auto-deploy
```

---

## Data model (Firestore)

| Collection | Kya hai |
|---|---|
| `users/{uid}` | Profile: naam, username, bio, photo, cover, blocked list, privacy, last seen |
| `usernames/{usernameLower}` | Unique username ki reservation |
| `friendRequests/{id}` | Friend request: from, to, status |
| `friendships/{uid1_uid2}` | Do doston ke uid |
| `conversations/{id}` | DM/group: members, admins, last message, unread, pinned |
| `conversations/{id}/messages/{id}` | Message: text/media, reply, reactions, read-by |
| `conversations/{id}/typing/{uid}` | Typing indicator |
| `posts/{id}` + `comments` | Feed post (audience = author + dost), likes, comments |
| `stories/{id}` | Story, viewers, 24-hour expiry |
| `notifications/{id}` | In-app notifications |

Firebase Storage paths: `users/{uid}/…`, `conversations/{convId}/…`,
`posts/{uid}/…`, `stories/{uid}/…`

---

## Local development

```bash
cd YARI
python3 tools/generate_icons.py   # PWA PNG icons banayein (repo me commit nahi hote)
python3 -m http.server 8000
# Browser me http://localhost:8000 kholein
```

Agar `js/firebase-config.js` me placeholder values hain to setup screen
dikhegi. Asli config dalne ke baad `localhost` ko Firebase Authorized
domains me add karna pad sakta hai (aam taur par ye pehle se hota hai).

---

## Known limitations

Imandaari se, is version ki seemayein:

- **End-to-end encryption nahi hai** (upar "Data aur privacy" dekhein).
- **Background push notifications nahi hain** — notification app khulne
  par aur app ke andar turant dikhta hai.
- **Voice/video calling nahi hai.**
- **Password recovery email se nahi hoti** — login username se hai;
  bhoolne par project admin Firebase Console se reset karta hai.
- Feed/story ki photo-video ka download link jiske paas ho, wo use khol
  sakta hai (app me post sirf doston ko dikhti hai, lekin link share ho
  jaye to rukawat nahi hai). Chat media par membership check lagta hai.
- Group members ko hatana app sirf admin ko deta hai, lekin rules level
  par koi bhi member conversation document update kar sakta hai (last
  message / unread jaise updates ke liye ye zaruri hai). Bharosemand
  chhote circle ke liye theek hai; bade public app ke liye Cloud
  Functions chahiye honge.
- Naya dost banne par use purani posts/stories nahi dikhengi (audience
  post ke samay tay hoti hai); nayi posts dikhengi.
- Story 24 ghante baad app me chhup jati hai, lekin database se khud
  delete nahi hoti (uske liye scheduled Cloud Function chahiye).

---

## Security notes

- Firestore aur Storage **security rules hi asli suraksha hain** — inhe
  publish kiye bina app ko public link par na chalaye.
- `js/firebase-config.js` ki values public hoti hain; inhe secret samajh
  kar chhupane ki zaroorat nahi, lekin apne Firebase project ke rules
  hamesha sahi rakhein.
- Koi bhi asli secret (service-account key, private token) kabhi is
  repo me commit na karein. `.gitignore` aam secret files ko rokta hai.
- User ka likha hua content XSS-safe tareeke se render hota hai.

---

## Roadmap ideas

- Background push notifications (Firebase Cloud Messaging)
- Voice/video calling (WebRTC)
- Stories ka auto-delete (scheduled Cloud Function)
- Custom domain GitHub Pages par
- Android app (isi web app ko wrap karke, ya native version)

---

## License

Abhi koi open-source license chuna nahi gaya hai. Jab tak license file
na jude, is code par default copyright lagu hota hai (all rights
reserved) — apni copy host karne se pehle project owner se anumati le
lein.
