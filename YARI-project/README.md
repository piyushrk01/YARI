# YARI — Doston ke liye private app

**YARI** ek private social/chatting web app hai doston ke liye. Ye **Chrome me
khulta hai**, koi bhi link se aa sakta hai, **home screen par shortcut (app jaisa
icon)** bana sakta hai, aur Muse ya kisi aur app ki zaroorat nahi hai.

- **Hosting:** GitHub Pages (free) — public repo `piyushrk01/YARI` hi poora
  project hai, site yahan khulegi: https://piyushrk01.github.io/YARI/
- **Data:** local-first — har user ka data pehle **uske apne device par**
  save hota hai, Firebase se sirf sync hota hai (neeche "Data kahan save
  hota hai?" padho)
- **Backend (sync ke liye):** Firebase (Auth + Firestore + Storage) —
  free tier se shuru
- **Koi build step nahi:** seedha HTML/CSS/JavaScript hai

---

## Features

- **Account:** naam + **unique username** + **apna password** (kuch bhi rakho —
  letters, numbers, symbols; bas kam se kam **6 characters**, ye Firebase ki
  shart hai. Sirf 4-digit wali pabandi nahi hai)
- **Unique username guarantee:** ek username sirf ek hi banda le sakta hai.
  `Piyush` aur `piyush` bhi ek hi maane jayenge — dusra try karega to saaf
  error milega: *"Ye username pehle se liya hua hai"*
- **Dost:** naam/username se search, friend request bhejo/accept/reject,
  block/unblock, online/last seen
- **Private chat:** real-time message, photo, video, file (PDF waghera),
  reply, reaction, edit, delete (mere liye / sabke liye), pin, typing
  indicator, read ticks (✓✓), unread count, chat me search, draft save
- **Group chat:** group banao, photo/naam/description, members add/remove,
  multiple admin, mute, group chhodo/delete karo
- **Feed:** sirf doston ko dikhne wali posts (text/photo/video), like,
  comment + comment reply, post dost ko chat me share karo
- **Stories:** photo/video/text, 24 ghante me khud gayab, kisne dekhi ye
  bhi dikhta hai, story par private reply
- **Notifications:** app ke andar — message, friend request, like, comment
- **Profile/Settings:** profile + cover photo, bio, dark/light mode,
  privacy (last seen, search me dikhna), password badlo, blocked list
- **PWA:** home screen shortcut, app jaisa full-screen khulta hai,
  app shell offline bhi khul jata hai
- **Local-first data:** chat/messages/profiles aur dekhi hui photos
  user ke **apne device par save** rehte hain — bina internet ke purani
  chat padh sakte ho, offline bheja message queue me reh kar internet
  aate hi khud sync ho jata hai. Profile → **"Mera data is device par"**
  me device par kitni jagah use ho rahi hai dekh sakte ho, apna data
  **JSON file me download** kar sakte ho, aur **device se local data
  saaf** bhi kar sakte ho (account/chats server par rehte hain, dobara
  login par wapas aa jate hain)

**Limit:** photo 10 MB, video 50 MB, file 25 MB tak.

---

## Data kahan save hota hai? (sabse zaroori baat)

Teen jagah hain, teeno ka kaam alag hai:

1. **GitHub = sirf code + website.** Repo `piyushrk01/YARI` **public**
   hai aur site GitHub Pages se chalti hai
   (https://piyushrk01.github.io/YARI/). **Users ka data GitHub me
   bilkul NAHI rakha jata** — public repo me rakha data duniya ko
   dikh jayega, isliye chat/photo kabhi repo me nahi jayegi.
2. **Har user ka apna device = data ki pehli jagah (local-first).**
   Chats, messages, profiles, posts device ke browser storage
   (IndexedDB cache) me save rehte hain, dekhi hui photos bhi device
   par cache hoti hain. Isiliye bina internet ke bhi app khulta hai aur
   purani chat padh sakte ho; offline likha message queue me rehta hai
   aur internet aate hi khud bhej diya jata hai. Login bhi device par
   yaad rehta hai.
3. **Firebase = private sync/backend.** Sirf device par data rakhne se
   message dusre dost ke phone tak **kabhi nahi pahunchega** — uske
   liye beech me ek server chahiye hi chahiye. Wahi kaam Firebase
   karta hai: message/photo dost tak pahunchana, dusre phone par login
   karne par data wapas lana, aur username unique rakhna. Firebase par
   data security rules se band hai — sirf chat ke members hi messages
   padh sakte hain (seemayein neeche "Security" me saaf likhi hain).

Seedhi baat: **code GitHub par, data pehle tumhare phone par, aur
doston tak pahunchane ke liye Firebase se sync.** Yahi sabse sahi aur
surakshit tareeka hai is app ke liye.

---

## Setup — Piyush ko sirf ye karna hai (ek baar)

> Kul milakar ~15 minute ka kaam hai. Do hisse hain: **(A) Firebase** aur
> **(B) GitHub**. Dono free hain.

### A. Firebase setup

1. [console.firebase.google.com](https://console.firebase.google.com) par jao,
   Google account se login karo, **"Add project"** dabao.
   - Project ka naam: `yari` (ya jo chaho)
   - Google Analytics: **off** kar sakte ho, zaroorat nahi hai.
2. Left menu me **Build → Authentication → Get started**.
   - **Sign-in method** tab me **Email/Password** enable karo aur Save karo.
   - (YARI me login username se hota hai; andar hi andar username ek internal
     email `username@yari.local` ban jata hai — isliye ye on karna zaroori hai.
     Users ko ye kabhi dikhta nahi.)
3. **Build → Firestore Database → Create database**.
   - Location: `asia-south1 (Mumbai)` choose karo (India ke paas = fast).
   - Mode: **Production mode** choose karo (rules hum khud dalenge, step 6).
4. **Build → Storage → Get started**.
   - Location wahi rakho, Production mode.
   - ⚠️ Note: kuch naye Firebase projects me Storage on karne ke liye
     **Blaze (pay-as-you-go) plan** maang sakta hai. Blaze me bhi free quota
     milta hai aur chhote use par bill ₹0 aata hai, lekin card lagana pad
     sakta hai. Agar card nahi lagana, to bina Storage ke photo/video upload
     kaam nahi karega (chat text chalega). Firebase Console jo dikhaye,
     wahi final hai — plan ki shartein samay ke saath badalti hain.
5. **Project settings (gear icon) → Your apps → Web app (`</>`)** add karo.
   - Nickname: `yari-web`. "Firebase Hosting" wala checkbox **mat** lagao.
   - Jo `firebaseConfig` code dikhe, uski values copy karo aur is project ki
     **`js/firebase-config.js`** file me placeholder values ki jagah paste
     kar do. File me saaf likha hai kahan kya dalna hai.
   - Ye config secret nahi hoti — website par public rehti hai. Asli security
     neeche wale rules se aati hai.
6. **Rules publish karo** (bahut zaroori — bina iske data safe nahi hoga):
   - **Firestore Database → Rules** tab: wahan ka purana text hata kar is
     project ki **`firestore.rules`** file ka poora text paste karo → **Publish**.
   - **Storage → Rules** tab: waisa hi **`storage.rules`** ka text paste karo
     → **Publish**.
7. **Authentication → Settings → Authorized domains** me ye domain add
   karo: `piyushrk01.github.io` (GitHub Pages wala). Bhool gaye to login
   par error aayega, tab aa kar add kar dena.

### B. GitHub setup

Repo pehle se bana hai aur **public** hai: **`piyushrk01/YARI`**
(https://github.com/piyushrk01/YARI). Public isiliye rakha hai taaki
GitHub Pages free me chale — repo me sirf code hai, users ka data kabhi
repo me nahi jata (upar "Data kahan save hota hai?" padho).

1. Is project ka code us repo me dalo. Sabse asaan: project ki zip
   extract karke GitHub par repo kholo → **Add file → Upload files** →
   folder ke **andar ki saari files/folders** drag karke **Commit
   changes** dabao. Git se karna ho to project folder me:
   ```bash
   git init
   git add .
   git commit -m "YARI first version"
   git branch -M main
   git remote add origin https://github.com/piyushrk01/YARI.git
   git push -u origin main
   ```
   Note: PNG icons (`icons/icon-*.png`) repo me commit **nahi** hote — ye
   binary files hain aur `.gitignore` me hain. Deploy ke samay GitHub
   Actions khud `tools/generate_icons.py` chala kar icons bana deta hai,
   to live site par PWA icon/shortcut sab kaam karega. Sirf
   `icons/logo.svg` commit hota hai.
2. Repo me **Settings → Pages** jao.
   - **Build and deployment → Source: GitHub Actions** choose karo.
   - Is project me `.github/workflows/pages.yml` pehle se hai — har baar
     `main` par push hote hi site khud deploy ho jayegi.
3. Repo ke **Actions** tab me deploy complete hone do (1-2 minute).
   Phir site is pate par khulegi:
   `https://piyushrk01.github.io/YARI/`
4. Upar wala domain **Firebase Authorized domains** me add karna mat bhoolna
   (step A.7).

> **Repo public kyun hai:** GitHub Pages free plan par sirf public repo
> se chalta hai, isiliye `piyushrk01/YARI` public rakha hai. Isse code
> sabko dikhta hai, lekin doston ka chat/photo data repo me hota hi
> nahi — wo har user ke device par aur Firebase (private, rules se
> band) me rehta hai. Firebase config file bhi public hoti hai, wo
> secret nahi hai; asli security rules se aati hai.

> **"Chrome par search karke khule" wali baat:** Google search me nayi site
> turant nahi aati, aur `yari` naam se pehle se bahut kuch hai. Asli tareeka
> yahi hai: **link doston ko WhatsApp par bhejo**, wo ek baar khol kar
> **home screen shortcut** bana lein — phir YARI unke phone par app ki tarah
> rahega, search karne ki zaroorat hi nahi padegi.

### Pehle test khud karo

1. Site kholo → **Account banao** (apna username + password).
2. Dusre browser/phone (ya Chrome incognito) me dusra account banao.
3. Ek se friend request bhejo, dusre se accept karo.
4. Chat me message, photo, video bhej kar dekho. Group, post, story bhi try karo.
5. Wahi username dobara banane ki koshish karo — error aana chahiye.
6. **Offline test:** chat khol kar phone ka internet band (airplane mode)
   karo — purani chat dikhni chahiye. Ek message likh kar bhejo, phir
   internet on karo — message khud chala jana chahiye.
7. Profile → **"Mera data is device par"** me data download karke dekho,
   aur device data saaf karke dobara login karke dekho ki sab wapas aata hai.

---

## Doston ke liye guide (ye unhe bhej sakte ho)

> **YARI** hamari apni private app hai — chat, photo, video, groups, stories.
>
> 1. Ye link Chrome me kholo: https://piyushrk01.github.io/YARI/
> 2. **Account banao** — apna naam, ek unique username aur apna password rakho
>    (password kam se kam 6 characters ka ho, kuch bhi chalega).
> 3. **Shortcut banao:** Chrome me upar right **⋮ menu → "Add to Home screen"**
>    / **"Install app"** dabao. Home screen par YARI ka icon aa jayega.
> 4. **Dost tab** me doston ko username se search karke friend request bhejo.
> 5. Request accept hote hi chat, photo, video sab chalega.
>
> Password yaad rakhna — bhool gaye to admin se reset karwana padega.

---

## Kharcha (free tier)

- **GitHub Pages:** public repo `piyushrk01/YARI` par bilkul free.
- **Firebase Spark (free) plan:** chhote dost-circle ke liye kaafi hai —
  roz ke hazaron reads/writes aur kuch GB storage free quota me aata hai.
- Sabse pehle **video storage** bharta hai. 50 MB ki limit isiliye hai;
  doston ko bolo chhote video bhejein.
- Limit cross hone par app ruk sakta hai (bill khud nahi katega jab tak
  Blaze plan na lo). Firebase Console me **Usage** dekhte raho.
- Exact free quota samay ke saath badalta hai — Firebase ki pricing page par
  current numbers check kar lena.

---

## Security — saaf-saaf baatein

- **Data device par + Firebase par, GitHub par kabhi nahi.** Public repo
  me sirf code hai. Har user ke device par uski chat/photos ka cache
  rehta hai — isiliye phone kisi aur ke haath lage to khula hua YARI
  dikh sakta hai; phone lock rakho, aur shared phone par Profile →
  "Device se local data saaf karo" karke logout kar do.
- **End-to-end encrypted nahi hai.** Data Firebase par rules ke saath surakshit
  hai — sirf chat ke members hi messages padh sakte hain — lekin project
  admin (Piyush) Firebase Console se database dekh sakta hai. Ye baat app ke
  Settings → "YARI ke baare me" me bhi likhi hai.
- **Password** Firebase Auth sambhalta hai (hash hokar rehta hai, koi dekh
  nahi sakta, admin bhi nahi). Password bhoolne par email recovery nahi hai
  kyunki login username se hota hai; admin Firebase Console →
  Authentication → user → "Reset password" / naya password set kar sakta hai.
- **Rules ki seemayein (honest list):**
  - Feed/story ki photo-video ka download link jiske paas ho, wo use khol
    sakta hai (app me post sirf doston ko dikhti hai, lekin link share ho
    jaye to rukawat nahi hai). Chat media par membership check lagta hai.
  - Group ke members ko hatana app sirf admin ko deta hai, lekin rules
    level par koi bhi member conversation document update kar sakta hai
    (jaise last-message/unread ke liye zaroori hai). Bharosemand doston ke
    circle ke liye theek hai; bade public app ke liye Cloud Functions
    chahiye honge.
  - Naya dost banne par purani posts/stories use nahi dikhengi (audience
    post ke samay tay hoti hai). Nayi posts dikhengi.
  - Story 24 ghante baad app me chhup jati hai, lekin database se khud
    delete nahi hoti (uske liye scheduled Cloud Function chahiye). Kabhi
    kabhi Console se purani stories saaf kar sakte ho.
  - Background push notification aur voice/video call is version me nahi
    hai. Notification app khulne par / app ke andar turant dikhta hai.

---

## Project structure

```
yari/
├── index.html                  # app shell (splash, auth, views)
├── manifest.webmanifest        # PWA: naam, icon, standalone mode
├── sw.js                       # service worker (offline shell + dekhi photos ka device cache)
├── css/
│   └── styles.css              # poora design (dark/light)
├── js/
│   ├── firebase-config.js      # ← YAHAN apni Firebase config dalo
│   ├── firebase-init.js        # Firebase SDK (CDN) setup
│   ├── app.js                  # bootstrap + setup screen
│   ├── main.js                 # navigation, data subscriptions
│   ├── core.js                 # shared state, utilities, icons
│   ├── auth.js                 # signup/login (unique username)
│   ├── friends.js              # search, requests, block
│   ├── chat.js                 # private + group chat, media
│   ├── social.js               # home, feed, stories
│   ├── notifications.js        # notification center
│   ├── local-data.js           # device data: usage, download, saaf karo
│   └── profile.js              # profile + settings
├── icons/
│   └── logo.svg                # logo (PNG icons deploy par bante hain, commit nahi hote)
├── tools/
│   └── generate_icons.py       # PWA PNG icons banata hai (sirf Python stdlib)
├── firestore.rules             # Firestore security rules
├── storage.rules               # Storage security rules
├── firebase.json               # Firebase CLI config (optional)
└── .github/workflows/pages.yml # GitHub Pages auto-deploy
```

## Data model (Firestore)

| Collection | Kya hai |
|---|---|
| `users/{uid}` | profile: naam, username, bio, photo, cover, blocked, privacy, lastSeen |
| `usernames/{usernameLower}` | unique username ki reservation |
| `friendRequests/{id}` | from, to, status |
| `friendships/{uid1_uid2}` | dono doston ke uid |
| `conversations/{id}` | DM/group: members, admins, lastMessage, unread, pinned |
| `conversations/{id}/messages/{id}` | message: text/media, reply, reactions, readBy |
| `conversations/{id}/typing/{uid}` | typing indicator |
| `posts/{id}` + `comments` | feed post (audience = author + dost), like, comment |
| `stories/{id}` | story + viewers + 24h expiry |
| `notifications/{id}` | in-app notifications |

Storage paths: `users/{uid}/…`, `conversations/{convId}/…`,
`posts/{uid}/…`, `stories/{uid}/…`

---

## Local me chalana (testing)

```bash
cd yari
python3 tools/generate_icons.py   # pehle PNG icons banao (repo me commit nahi hote)
python3 -m http.server 8000
# browser me http://localhost:8000 kholo
```

Config placeholder hogi to setup screen dikhegi. Asli config dalne ke baad
localhost ko bhi Firebase Authorized domains me add karna pad sakta hai
(`localhost` aam taur par pehle se hota hai).

## Aage kya jod sakte hain

- Background push notifications (Firebase Cloud Messaging)
- Voice/video calling (WebRTC)
- Story auto-delete (scheduled Cloud Function)
- Custom domain (jaise `yari.tumharidomain.in`) GitHub Pages par
- Android APK (isi web app ko wrap karke, ya Flutter version)
