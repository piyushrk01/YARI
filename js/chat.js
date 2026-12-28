// YARI — private chat + group chat (real-time Firestore listeners,
// photo/video/file upload, reply, reactions, edit/delete, pin, typing,
// read ticks, unread counts, mute).

import {
  db, collection, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  query, orderBy, limitToLast, onSnapshot, serverTimestamp, arrayUnion,
  arrayRemove, increment, writeBatch,
} from "./firebase-init.js";
import {
  state, $, $$, esc, avatarHTML, isOnline, fmtTime, fmtAgo, fmtSize, dmId,
  userName, toast, notify, openModal, confirmModal, openMediaViewer,
  friendlyError, icon, validateFile, mediaKind, uploadFile, prepareUpload,
  safeFileName,
  toMillis,
} from "./core.js";

// ---------- Conversation helpers ----------

export function convOtherUid(conv) {
  return conv.members.find((m) => m !== state.user.uid);
}
export function convTitle(conv) {
  if (conv.type === "group") return conv.name || "Group";
  const p = state.users.get(convOtherUid(conv));
  return p?.name || "Dost";
}
export function convSubtitle(conv) {
  if (conv.type === "group") return `${conv.members.length} members`;
  const p = state.users.get(convOtherUid(conv));
  if (!p) return "";
  if (isOnline(p)) return "online";
  if (p.privacy?.showLastSeen === false) return `@${p.username}`;
  return p.lastSeen ? `last seen ${fmtAgo(p.lastSeen)}` : `@${p.username}`;
}
function convAvatar(conv, size = "") {
  if (conv.type === "group") {
    if (conv.photoURL) return `<img class="avatar ${size}" src="${esc(conv.photoURL)}" alt="" />`;
    return `<div class="avatar ${size}">${esc((conv.name || "G").trim()[0]?.toUpperCase() || "G")}</div>`;
  }
  const p = state.users.get(convOtherUid(conv));
  const online = p && isOnline(p);
  return `<div class="avatar-wrap">${avatarHTML(p, size)}${online ? '<span class="online-dot"></span>' : ""}</div>`;
}

export async function ensureDM(otherUid) {
  const id = dmId(state.user.uid, otherUid);
  const ref = doc(db, "conversations", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      type: "dm", members: [state.user.uid, otherUid].sort(), admins: [],
      name: "", description: "", photoURL: "", mutedBy: [],
      createdBy: state.user.uid, createdAt: serverTimestamp(),
      lastMessage: "", lastMessageAt: serverTimestamp(), unread: {},
      pinnedMessage: null,
    });
  }
  return id;
}

export async function sendMessage(conv, { text = "", type = "text", mediaUrl = "", fileName = "", fileSize = 0, replyTo = null }) {
  const me = state.user.uid;
  const msgRef = await addDoc(collection(db, "conversations", conv.id, "messages"), {
    senderId: me, text, type, mediaUrl, fileName, fileSize,
    replyTo, reactions: {}, edited: false, deletedFor: [],
    deletedEveryone: false, readBy: [me], createdAt: serverTimestamp(),
  });
  const preview = type === "photo" ? "Photo bheji" : type === "video" ? "Video bheji"
    : type === "file" ? `File: ${fileName}` : text.slice(0, 90);
  const updates = {
    lastMessage: preview, lastMessageAt: serverTimestamp(), lastSenderId: me,
  };
  for (const member of conv.members) {
    if (member !== me) updates[`unread.${member}`] = increment(1);
  }
  await updateDoc(doc(db, "conversations", conv.id), updates);

  const muted = new Set(conv.mutedBy || []);
  for (const member of conv.members) {
    if (member === me || muted.has(member)) continue;
    // Jo dost abhi online hai use message app me turant dikhega —
    // uske liye alag notification document banana free writes ki barbadi hai.
    if (isOnline(state.users.get(member))) continue;
    const title = conv.type === "group"
      ? `${conv.name} me naya message`
      : `${state.profile.name} ka message`;
    await notify(member, "message", title, preview, conv.id);
  }
  return msgRef.id;
}

// ---------- Chat / group lists ----------

function convRow(conv) {
  const unread = conv.unread?.[state.user.uid] || 0;
  const muted = (conv.mutedBy || []).includes(state.user.uid);
  const prefix = conv.lastSenderId === state.user.uid ? "Aap: "
    : conv.type === "group" && conv.lastSenderId ? `${userName(conv.lastSenderId).split(" ")[0]}: ` : "";
  return `
  <button class="list-row" data-open-chat="${esc(conv.id)}">
    ${convAvatar(conv)}
    <span class="grow">
      <span class="list-name ellipsis" style="display:block">${esc(convTitle(conv))}${muted ? ' <span class="muted small">(mute)</span>' : ""}</span>
      <span class="list-sub ellipsis" style="display:block">${esc(prefix + (conv.lastMessage || "Chat shuru karo"))}</span>
    </span>
    <span style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">
      <span class="time-label">${esc(fmtTime(conv.lastMessageAt))}</span>
      ${unread ? `<span class="unread-pill">${unread > 99 ? "99+" : unread}</span>` : ""}
    </span>
  </button>`;
}

function sortedConvs(type) {
  return state.conversations
    .filter((c) => c.type === type)
    .sort((a, b) => toMillis(b.lastMessageAt) - toMillis(a.lastMessageAt));
}

export function renderChats(el) {
  const dms = sortedConvs("dm");
  el.innerHTML = `
    <div class="greeting">Chats</div>
    <p class="muted" style="margin-bottom:14px">Doston ke saath private baat-cheet.</p>
    ${dms.length ? `<div class="list">${dms.map(convRow).join("")}</div>`
      : `<div class="empty"><b>Abhi koi chat nahi hai.</b><br>Dost tab me jaakar kisi dost ko choose karo aur pehla message bhejo.</div>`}
    <button class="btn btn-primary btn-block" data-new-chat style="margin-top:16px">${icon("plus")} Nayi chat shuru karo</button>`;
  $$("[data-open-chat]", el).forEach((b) => b.onclick = () => openChatRoom(b.dataset.openChat));
  $("[data-new-chat]", el).onclick = () => state.navigate("friends");
}

export function renderGroups(el) {
  const groups = sortedConvs("group");
  el.innerHTML = `
    <div class="greeting">Groups</div>
    <p class="muted" style="margin-bottom:14px">Poori gang ek saath — photo, video, sab kuch.</p>
    ${groups.length ? `<div class="list">${groups.map(convRow).join("")}</div>`
      : `<div class="empty"><b>Abhi koi group nahi hai.</b><br>Neeche button dabakar pehla group banao aur doston ko add karo.</div>`}
    <button class="btn btn-primary btn-block" data-create-group style="margin-top:16px">${icon("plus")} Naya group banao</button>`;
  $$("[data-open-chat]", el).forEach((b) => b.onclick = () => openChatRoom(b.dataset.openChat));
  $("[data-create-group]", el).onclick = openCreateGroup;
}

export function openCreateGroup() {
  const friendProfiles = [...state.friends]
    .map((uid) => state.users.get(uid)).filter(Boolean);
  if (!friendProfiles.length) {
    toast("Group banane ke liye pehle kam se kam ek dost hona chahiye.", true);
    state.navigate("friends");
    return;
  }
  const selected = new Set();
  const { root, close } = openModal(`
    <div class="modal-title">Naya group banao</div>
    <div class="field"><label>Group ka naam</label>
      <input class="input" data-g-name maxlength="60" placeholder="Jaise: Apni Gang" /></div>
    <div class="field"><label>Description (optional)</label>
      <input class="input" data-g-desc maxlength="160" placeholder="Group kis liye hai?" /></div>
    <div class="field"><label>Group photo (optional)</label>
      <input class="input" type="file" accept="image/*" data-g-photo /></div>
    <div class="field"><label>Dost choose karo (<span data-g-count>0</span> selected)</label>
      <div data-g-members>
        ${friendProfiles.map((p) => `
          <button type="button" class="member-check" data-member="${esc(p.uid)}">
            <span class="checkbox"></span>${avatarHTML(p, "sm")}
            <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
          </button>`).join("")}
      </div>
    </div>
    <div data-g-error></div>
    <button class="btn btn-primary btn-block" data-g-create>Group banao</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);

  $$("[data-member]", root).forEach((btn) => {
    btn.onclick = () => {
      const uid = btn.dataset.member;
      const box = btn.querySelector(".checkbox");
      if (selected.has(uid)) { selected.delete(uid); box.classList.remove("on"); box.textContent = ""; }
      else { selected.add(uid); box.classList.add("on"); box.textContent = "✓"; }
      $("[data-g-count]", root).textContent = selected.size;
    };
  });

  $("[data-g-create]", root).onclick = async (e) => {
    const name = $("[data-g-name]", root).value.trim();
    const errBox = $("[data-g-error]", root);
    if (!name) { errBox.innerHTML = `<div class="form-error">Group ka naam likho.</div>`; return; }
    if (!selected.size) { errBox.innerHTML = `<div class="form-error">Kam se kam ek dost choose karo.</div>`; return; }
    e.target.disabled = true;
    e.target.textContent = "Group ban raha hai…";
    try {
      const members = [state.user.uid, ...selected];
      const convRef = await addDoc(collection(db, "conversations"), {
        type: "group", members, admins: [state.user.uid],
        name, description: $("[data-g-desc]", root).value.trim(), photoURL: "",
        mutedBy: [], createdBy: state.user.uid, createdAt: serverTimestamp(),
        lastMessage: "Group ban gaya", lastMessageAt: serverTimestamp(),
        unread: {}, pinnedMessage: null,
      });
      const photo = $("[data-g-photo]", root).files[0];
      if (photo) {
        validateFile(photo);
        const prepared = await prepareUpload(photo, { maxDim: 512 });
        const url = await uploadFile(
          `conversations/${convRef.id}/${state.user.uid}_${Date.now()}_${safeFileName(prepared.name)}`, prepared);
        await updateDoc(convRef, { photoURL: url });
      }
      for (const uid of selected) {
        await notify(uid, "group", "Naye group me add hue",
          `${state.profile.name} ne aapko "${name}" group me add kiya.`, convRef.id);
      }
      close();
      toast("Group ban gaya!");
      openChatRoom(convRef.id);
    } catch (err) {
      errBox.innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
      e.target.textContent = "Group banao";
    }
  };
}

// ---------- Chat room ----------

let room = null; // { convId, messages, unsubs, replyTo, editingId, actionId, search }

export function isChatOpen() { return !!room; }

export async function openChatRoom(convId) {
  closeChatRoom();
  state.activeChatId = convId;
  let conv = state.conversations.find((c) => c.id === convId);
  if (!conv) {
    try {
      const snap = await getDoc(doc(db, "conversations", convId));
      if (!snap.exists()) { toast("Ye chat nahi mili.", true); return; }
      conv = { id: snap.id, ...snap.data() };
    } catch (err) {
      toast("Ye chat khul nahi payi — shayad aap ab iske member nahi ho.", true);
      return;
    }
  }
  room = {
    convId, conv, messages: [], unsubs: [], replyTo: null,
    editingId: null, actionId: null, search: "", typingUsers: [],
    typingTimer: null, lastTypingSent: 0,
  };
  drawRoomShell();
  subscribeRoom();
  markRead(conv);
}

export function closeChatRoom() {
  if (!room) return;
  room.unsubs.forEach((u) => u());
  clearTimeout(room.typingTimer);
  clearTyping();
  room = null;
  state.activeChatId = null;
  const el = $("#chat-room");
  el.classList.add("hidden");
  el.innerHTML = "";
}

function currentConv() {
  return state.conversations.find((c) => c.id === room?.convId) || room?.conv;
}

function drawRoomShell() {
  const conv = currentConv();
  const el = $("#chat-room");
  el.classList.remove("hidden");
  const draft = localStorage.getItem(`yari-draft-${conv.id}`) || "";
  el.innerHTML = `
    <div class="chat-head">
      <button class="icon-btn back-btn" data-back aria-label="Wapas">${icon("back")}</button>
      <button class="row grow" data-info style="text-align:left;min-width:0">
        ${convAvatar(conv, "sm")}
        <span class="grow">
          <span class="list-name ellipsis" style="display:block">${esc(convTitle(conv))}</span>
          <span class="list-sub ellipsis" data-subtitle style="display:block">${esc(convSubtitle(conv))}</span>
        </span>
      </button>
      <button class="icon-btn" data-search-toggle aria-label="Chat me search">${icon("search")}</button>
      <button class="icon-btn" data-info-btn aria-label="Jaankari">${icon("dots")}</button>
    </div>
    <div data-pinned></div>
    <div class="chat-search hidden" data-search-bar>
      <input class="input" type="search" inputmode="search" enterkeyhint="search" data-search-input placeholder="Is chat me message dhundho…" />
    </div>
    <div class="messages" data-messages></div>
    <div class="typing-line" data-typing></div>
    <div data-context-bar></div>
    <div data-upload></div>
    <div class="composer-bar" data-composer>
      <button class="icon-btn attach-btn" data-attach aria-label="Photo, video ya file bhejo">${icon("plus")}</button>
      <button class="icon-btn attach-btn" data-emoji aria-label="Emoji">${icon("heart")}</button>
      <textarea data-input rows="1" autocomplete="off" autocapitalize="sentences" enterkeyhint="enter" placeholder="Message likho…">${esc(draft)}</textarea>
      <button class="send-btn" data-send aria-label="Bhejo">${icon("send")}</button>
    </div>`;

  $("[data-back]", el).onclick = () => { closeChatRoom(); state.refresh(); };
  $("[data-info]", el).onclick = openChatInfo;
  $("[data-info-btn]", el).onclick = openChatInfo;
  $("[data-search-toggle]", el).onclick = () => {
    const bar = $("[data-search-bar]", el);
    bar.classList.toggle("hidden");
    if (!bar.classList.contains("hidden")) $("[data-search-input]", el).focus();
    else { room.search = ""; renderMessages(); }
  };
  $("[data-search-input]", el).oninput = (e) => { room.search = e.target.value; renderMessages(); };
  $("[data-attach]", el).onclick = openAttachMenu;
  $("[data-emoji]", el).onclick = openEmojiPicker;

  const input = $("[data-input]", el);
  const autoGrow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 120) + "px"; };
  input.addEventListener("input", () => {
    autoGrow();
    if (!room.editingId) localStorage.setItem(`yari-draft-${conv.id}`, input.value);
    sendTyping();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.innerWidth > 760) {
      e.preventDefault();
      handleSend();
    }
  });
  $("[data-send]", el).onclick = handleSend;
  autoGrow();
  updateComposerState();
  renderPinned();
}

function updateComposerState() {
  if (!room) return;
  const conv = currentConv();
  const el = $("#chat-room");
  const composer = $("[data-composer]", el);
  if (!composer) return;
  let blockedNote = "";
  if (conv.type === "dm") {
    const other = state.users.get(convOtherUid(conv));
    if ((state.profile.blocked || []).includes(convOtherUid(conv))) {
      blockedNote = "Aapne is user ko block kiya hua hai. Message bhejne ke liye pehle unblock karo (upar naam par tap karo).";
    } else if ((other?.blocked || []).includes(state.user.uid)) {
      blockedNote = "Is user ko abhi message nahi bheja ja sakta.";
    }
  }
  if (!conv.members.includes(state.user.uid)) {
    blockedNote = "Aap ab is group ke member nahi ho.";
  }
  if (blockedNote) {
    composer.dataset.blocked = "1";
    composer.innerHTML = `<div class="muted" style="flex:1;text-align:center;padding:8px;font-size:13.5px;line-height:1.5">${esc(blockedNote)}</div>`;
  } else if (composer.dataset.blocked) {
    // Unblock ho gaya — poora composer wapas banao.
    drawRoomShell();
    renderMessages();
  }
}

function subscribeRoom() {
  const convId = room.convId;
  const msgQuery = query(
    collection(db, "conversations", convId, "messages"),
    orderBy("createdAt", "asc"), limitToLast(150));
  room.unsubs.push(onSnapshot(msgQuery, (snap) => {
    if (!room || room.convId !== convId) return;
    room.messages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderMessages();
    markMessagesRead();
  }, (err) => toast(friendlyError(err), true)));

  room.unsubs.push(onSnapshot(collection(db, "conversations", convId, "typing"), (snap) => {
    if (!room || room.convId !== convId) return;
    const now = Date.now();
    room.typingUsers = snap.docs
      .map((d) => d.data())
      .filter((t) => t.uid !== state.user.uid && now - toMillis(t.at) < 6000);
    const line = $("[data-typing]", $("#chat-room"));
    if (line) {
      line.textContent = room.typingUsers.length
        ? `${room.typingUsers.map((t) => userName(t.uid).split(" ")[0]).join(", ")} likh raha hai…`
        : "";
    }
  }, () => {}));
}

// Header/pinned taaza rakho jab conversation document badle.
export function refreshRoomHeader() {
  if (!room) return;
  const conv = currentConv();
  if (!conv) { closeChatRoom(); return; }
  const el = $("#chat-room");
  const nameEl = el.querySelector(".chat-head .list-name");
  const subEl = el.querySelector("[data-subtitle]");
  if (nameEl) nameEl.textContent = convTitle(conv);
  if (subEl) subEl.textContent = convSubtitle(conv);
  renderPinned();
  updateComposerState();
}

function renderPinned() {
  if (!room) return;
  const conv = currentConv();
  const holder = $("[data-pinned]", $("#chat-room"));
  if (!holder) return;
  if (!conv.pinnedMessage) { holder.innerHTML = ""; return; }
  holder.innerHTML = `
    <div class="pinned-bar">
      <span style="color:var(--cyan);display:flex">${icon("pin")}</span>
      <button class="grow ellipsis" data-pinned-jump style="text-align:left">
        <b>Pinned:</b> ${esc(conv.pinnedMessage.text || "Media")}
      </button>
      <button class="muted small" data-pinned-remove>Hatao</button>
    </div>`;
  $("[data-pinned-jump]", holder).onclick = () => {
    document.getElementById(`msg-${conv.pinnedMessage.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  $("[data-pinned-remove]", holder).onclick = async () => {
    try { await updateDoc(doc(db, "conversations", conv.id), { pinnedMessage: null }); }
    catch (err) { toast(friendlyError(err), true); }
  };
}

async function markRead(conv) {
  if ((conv.unread?.[state.user.uid] || 0) > 0) {
    try {
      await updateDoc(doc(db, "conversations", conv.id), { [`unread.${state.user.uid}`]: 0 });
    } catch (_) {}
  }
}

async function markMessagesRead() {
  if (!room) return;
  const me = state.user.uid;
  const unreadMsgs = room.messages.filter(
    (m) => m.senderId !== me && !(m.readBy || []).includes(me));
  const conv = currentConv();
  if (conv) markRead(conv);
  if (!unreadMsgs.length) return;
  try {
    const batch = writeBatch(db);
    unreadMsgs.slice(-100).forEach((m) => {
      batch.update(doc(db, "conversations", room.convId, "messages", m.id),
        { readBy: arrayUnion(me) });
    });
    await batch.commit();
  } catch (_) {}
}

function sendTyping() {
  if (!room) return;
  const now = Date.now();
  if (now - room.lastTypingSent > 4000) {
    room.lastTypingSent = now;
    setDoc(doc(db, "conversations", room.convId, "typing", state.user.uid), {
      uid: state.user.uid, at: serverTimestamp(),
    }).catch(() => {});
  }
  clearTimeout(room.typingTimer);
  // Typing band hone par document delete nahi karte (free writes/deletes
  // bachane ke liye) — dusri taraf 6 second purana typing khud chhup
  // jata hai. Delete sirf message bhejne / chat band karne par hota hai.
  room.typingTimer = setTimeout(() => { if (room) room.lastTypingSent = 0; }, 6000);
}
function clearTyping() {
  if (!room) return;
  deleteDoc(doc(db, "conversations", room.convId, "typing", state.user.uid)).catch(() => {});
}

function messageHTML(m, conv) {
  const me = state.user.uid;
  const mine = m.senderId === me;
  if ((m.deletedFor || []).includes(me)) return "";
  const sender = state.users.get(m.senderId);
  let body = "";
  if (m.deletedEveryone) {
    body = `<div class="bubble deleted">Ye message delete kar diya gaya</div>`;
  } else {
    let media = "";
    if (m.type === "photo" && m.mediaUrl) {
      media = `<img class="msg-media" src="${esc(m.mediaUrl)}" alt="Photo" loading="lazy" data-view-media="${esc(m.mediaUrl)}" data-media-type="photo" />`;
    } else if (m.type === "video" && m.mediaUrl) {
      media = `<video class="msg-media" src="${esc(m.mediaUrl)}" controls playsinline preload="metadata"></video>`;
    } else if (m.type === "file" && m.mediaUrl) {
      media = `<a class="file-chip" href="${esc(m.mediaUrl)}" target="_blank" rel="noopener" download>
        ${icon("file")}<span>${esc(m.fileName || "File")}<br><span class="small" style="opacity:.75">${esc(fmtSize(m.fileSize))} · Download</span></span></a>`;
    }
    const quote = m.replyTo
      ? `<span class="reply-quote"><b>${esc(userName(m.replyTo.senderId))}:</b> ${esc(m.replyTo.text || "Media")}</span>` : "";
    body = `<div class="bubble" data-bubble="${esc(m.id)}" role="button" tabindex="0">${quote}${media}${esc(m.text || "")}</div>`;
  }
  const reactions = Object.entries(m.reactions || {});
  const reactionHTML = reactions.length
    ? `<div class="reactions">${reactions.map(([uid, emoji]) =>
        `<span class="reaction-pill" title="${esc(userName(uid))}">${esc(emoji)}</span>`).join("")}</div>` : "";
  const readTick = mine
    ? ((m.readBy || []).length > 1
        ? `<span class="ticks" title="Padha gaya">✓✓</span>`
        : `<span title="Bhej diya">✓</span>`)
    : "";
  const actions = room.actionId === m.id && !m.deletedEveryone ? `
    <div class="msg-actions">
      <button data-mact="reply" data-id="${esc(m.id)}">Reply</button>
      ${["❤️", "😂", "👍", "😮", "🙏"].map((e) =>
        `<button data-mact="react" data-emoji="${e}" data-id="${esc(m.id)}" aria-label="Reaction ${e}">${e}</button>`).join("")}
      ${m.text ? `<button data-mact="copy" data-id="${esc(m.id)}">Copy</button>` : ""}
      <button data-mact="pin" data-id="${esc(m.id)}">Pin</button>
      ${m.mediaUrl ? `<button data-mact="download" data-id="${esc(m.id)}">Download</button>` : ""}
      ${mine && m.type === "text" ? `<button data-mact="edit" data-id="${esc(m.id)}">Edit</button>` : ""}
      <button data-mact="delete-me" data-id="${esc(m.id)}">Mere liye delete</button>
      ${mine ? `<button data-mact="delete-all" data-id="${esc(m.id)}">Sabke liye delete</button>` : ""}
    </div>` : "";
  return `
  <div class="msg-row ${mine ? "me" : "them"}" id="msg-${esc(m.id)}">
    ${!mine && conv.type === "group" ? avatarHTML(sender, "sm") : ""}
    <div class="msg-col">
      ${!mine && conv.type === "group" ? `<div class="msg-sender">${esc(userName(m.senderId))}</div>` : ""}
      ${body}
      ${reactionHTML}
      <div class="msg-meta">${m.edited && !m.deletedEveryone ? "<span>edited</span>" : ""}<span>${esc(fmtTime(m.createdAt))}</span>${readTick}</div>
      ${actions}
    </div>
  </div>`;
}

function renderMessages() {
  if (!room) return;
  const holder = $("[data-messages]", $("#chat-room"));
  if (!holder) return;
  const conv = currentConv();
  const nearBottom = holder.scrollHeight - holder.scrollTop - holder.clientHeight < 180;
  const q = room.search.trim().toLowerCase();
  let msgs = room.messages;
  if (q) msgs = msgs.filter((m) => (m.text || "").toLowerCase().includes(q));

  let html = "";
  let lastDay = "";
  for (const m of msgs) {
    const ms = toMillis(m.createdAt);
    const day = ms ? new Date(ms).toDateString() : "";
    if (day && day !== lastDay) {
      lastDay = day;
      const label = day === new Date().toDateString() ? "Aaj"
        : day === new Date(Date.now() - 864e5).toDateString() ? "Kal"
        : new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
      html += `<span class="chip day-chip">${esc(label)}</span>`;
    }
    html += messageHTML(m, conv);
  }
  holder.innerHTML = html || `<div class="empty" style="margin:auto">
    ${q ? "Is search me koi message nahi mila." : "<b>Baatchit shuru karo!</b><br>Neeche pehla message, photo ya video bhejo."}
  </div>`;

  $$("[data-bubble]", holder).forEach((b) => {
    b.onclick = (e) => {
      if (e.target.closest("[data-view-media], a, video")) return;
      room.actionId = room.actionId === b.dataset.bubble ? null : b.dataset.bubble;
      renderMessages();
    };
  });
  $$("[data-view-media]", holder).forEach((img) => {
    img.onclick = () => openMediaViewer(img.dataset.viewMedia, img.dataset.mediaType, convTitle(conv));
  });
  $$("[data-mact]", holder).forEach((btn) => {
    btn.onclick = () => handleMessageAction(btn.dataset.mact, btn.dataset.id, btn.dataset.emoji);
  });
  if (nearBottom || room.messages.at(-1)?.senderId === state.user.uid) {
    holder.scrollTop = holder.scrollHeight;
  }
}

async function handleMessageAction(action, id, emoji) {
  const conv = currentConv();
  const m = room.messages.find((x) => x.id === id);
  if (!m) return;
  const msgRef = doc(db, "conversations", conv.id, "messages", id);
  try {
    if (action === "reply") {
      room.replyTo = { id: m.id, text: (m.text || (m.type === "photo" ? "Photo" : m.type === "video" ? "Video" : "File")).slice(0, 120), senderId: m.senderId };
      room.actionId = null;
      drawContextBar();
      renderMessages();
      $("[data-input]", $("#chat-room"))?.focus();
    } else if (action === "react") {
      const current = m.reactions?.[state.user.uid];
      const next = { ...(m.reactions || {}) };
      if (current === emoji) delete next[state.user.uid];
      else next[state.user.uid] = emoji;
      await updateDoc(msgRef, { reactions: next });
      room.actionId = null;
    } else if (action === "copy") {
      await navigator.clipboard.writeText(m.text || "");
      toast("Message copy ho gaya.");
      room.actionId = null; renderMessages();
    } else if (action === "pin") {
      await updateDoc(doc(db, "conversations", conv.id), {
        pinnedMessage: { id: m.id, text: (m.text || "Media message").slice(0, 120), senderId: m.senderId },
      });
      toast("Message pin kar diya.");
      room.actionId = null; renderMessages();
    } else if (action === "download") {
      window.open(m.mediaUrl, "_blank", "noopener");
    } else if (action === "edit") {
      room.editingId = m.id;
      room.actionId = null;
      const input = $("[data-input]", $("#chat-room"));
      input.value = m.text || "";
      input.focus();
      drawContextBar();
      renderMessages();
    } else if (action === "delete-me") {
      await updateDoc(msgRef, { deletedFor: arrayUnion(state.user.uid) });
      room.actionId = null;
    } else if (action === "delete-all") {
      if (await confirmModal("Sabke liye delete?", "Ye message sabke phone se hat jayega.", "Delete karo")) {
        await updateDoc(msgRef, { deletedEveryone: true, text: "", mediaUrl: "" });
      }
      room.actionId = null;
    }
  } catch (err) { toast(friendlyError(err), true); }
}

function drawContextBar() {
  const holder = $("[data-context-bar]", $("#chat-room"));
  if (!holder) return;
  if (room.editingId) {
    holder.innerHTML = `<div class="reply-bar">${icon("edit")}
      <span class="grow">Message edit kar rahe ho</span>
      <button class="muted" data-cancel-context>Cancel</button></div>`;
  } else if (room.replyTo) {
    holder.innerHTML = `<div class="reply-bar">${icon("reply")}
      <span class="grow ellipsis"><b>${esc(userName(room.replyTo.senderId))}</b> ko reply: ${esc(room.replyTo.text)}</span>
      <button class="muted" data-cancel-context>Cancel</button></div>`;
  } else {
    holder.innerHTML = "";
    return;
  }
  $("[data-cancel-context]", holder).onclick = () => {
    room.replyTo = null;
    room.editingId = null;
    const input = $("[data-input]", $("#chat-room"));
    if (input) input.value = localStorage.getItem(`yari-draft-${room.convId}`) || "";
    drawContextBar();
  };
}

async function handleSend() {
  if (!room) return;
  const conv = currentConv();
  const input = $("[data-input]", $("#chat-room"));
  const text = input.value.trim();
  if (!text) return;
  try {
    if (room.editingId) {
      await updateDoc(doc(db, "conversations", conv.id, "messages", room.editingId),
        { text, edited: true });
      room.editingId = null;
      drawContextBar();
      toast("Message edit ho gaya.");
    } else {
      await sendMessage(conv, { text, replyTo: room.replyTo });
      room.replyTo = null;
      drawContextBar();
    }
    input.value = "";
    input.style.height = "auto";
    localStorage.removeItem(`yari-draft-${conv.id}`);
    clearTyping();
  } catch (err) { toast(friendlyError(err), true); }
}

function openEmojiPicker() {
  const emojis = ["😀","😂","🥰","😍","😎","🤔","😢","😡","👍","👎","🙏","👏","🔥","❤️","🎉","😴","🤗","😜","🥳","💯"];
  const { root, close } = openModal(`
    <div class="modal-title">Emoji choose karo</div>
    <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px">
      ${emojis.map((e) => `<button class="btn btn-ghost" data-emoji-pick="${e}" style="font-size:24px;padding:12px">${e}</button>`).join("")}
    </div>`);
  $$("[data-emoji-pick]", root).forEach((b) => {
    b.onclick = () => {
      const input = $("[data-input]", $("#chat-room"));
      if (input) { input.value += b.dataset.emojiPick; input.focus(); input.dispatchEvent(new Event("input")); }
      close();
    };
  });
}

function openAttachMenu() {
  const { root, close } = openModal(`
    <div class="modal-title">Kya bhejna hai?</div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px">
      <button class="btn btn-ghost" data-pick="image/*" data-multiple="1" style="flex-direction:column;padding:18px 6px">${icon("image")} Photo</button>
      <button class="btn btn-ghost" data-pick="video/*" style="flex-direction:column;padding:18px 6px">${icon("video")} Video</button>
      <button class="btn btn-ghost" data-pick="*" data-multiple="1" style="flex-direction:column;padding:18px 6px">${icon("file")} File</button>
    </div>
    <p class="muted small" style="margin-top:14px;line-height:1.55">
      Photo bhejne se pehle khud chhoti ho jati hai (15 MB tak ki photo chalegi). Video 20 MB aur file 10 MB tak — chhote video bhejo, free storage hai. Photo ek saath kai bhej sakte ho.
      Camera se photo lene ke liye Photo dabao — phone camera ka option bhi dega.
    </p>
    <input type="file" data-file-input class="hidden" />`);
  const input = $("[data-file-input]", root);
  $$("[data-pick]", root).forEach((b) => {
    b.onclick = () => {
      input.accept = b.dataset.pick === "*" ? "" : b.dataset.pick;
      input.multiple = !!b.dataset.multiple;
      input.click();
    };
  });
  input.onchange = () => {
    const files = [...input.files];
    close();
    if (files.length) confirmAndSendFiles(files);
  };
}

function confirmAndSendFiles(files) {
  let valid;
  try {
    valid = files.map((f) => ({ file: f, kind: validateFile(f) }));
  } catch (err) { toast(err.message, true); return; }
  const previews = valid.map(({ file, kind }) => {
    const url = URL.createObjectURL(file);
    if (kind === "photo") return `<img src="${url}" alt="" style="width:100%;border-radius:12px;max-height:260px;object-fit:cover" />`;
    if (kind === "video") return `<video src="${url}" controls playsinline style="width:100%;border-radius:12px;max-height:260px"></video>`;
    return `<div class="file-chip" style="background:var(--surface-2)">${icon("file")}<span>${esc(file.name)}<br><span class="small muted">${esc(fmtSize(file.size))}</span></span></div>`;
  }).join('<div style="height:10px"></div>');
  const { root, close } = openModal(`
    <div class="modal-title">${valid.length > 1 ? `${valid.length} files bhejo` : "Bhejne se pehle dekho"}</div>
    ${previews}
    <div class="field" style="margin-top:14px"><label>Caption (optional)</label>
      <input class="input" data-caption placeholder="Kuch likhna hai iske saath?" /></div>
    <button class="btn btn-primary btn-block" data-send-files>Bhejo</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $("[data-send-files]", root).onclick = async (e) => {
    const caption = $("[data-caption]", root).value.trim();
    e.target.disabled = true;
    close();
    await uploadAndSend(valid, caption);
  };
}

async function uploadAndSend(valid, caption) {
  const conv = currentConv();
  const holder = $("[data-upload]", $("#chat-room"));
  try {
    for (let i = 0; i < valid.length; i++) {
      const { file, kind } = valid[i];
      if (holder) {
        holder.innerHTML = `<div class="upload-bar">Upload ho raha hai: ${esc(file.name)} (${i + 1}/${valid.length})
          <div class="progress"><div data-progress style="width:0%"></div></div></div>`;
      }
      const prepared = await prepareUpload(file);
      const path = `conversations/${conv.id}/${state.user.uid}_${Date.now()}_${safeFileName(prepared.name)}`;
      const url = await uploadFile(path, prepared, (pct) => {
        const bar = holder?.querySelector("[data-progress]");
        if (bar) bar.style.width = pct + "%";
      });
      await sendMessage(conv, {
        text: i === 0 ? caption : "", type: kind, mediaUrl: url,
        fileName: prepared.name, fileSize: prepared.size,
        replyTo: i === 0 ? room.replyTo : null,
      });
    }
    room.replyTo = null;
    drawContextBar();
    toast("Bhej diya!");
  } catch (err) {
    toast(friendlyError(err), true);
  } finally {
    if (holder) holder.innerHTML = "";
  }
}

// ---------- Chat info (DM + group management) ----------

function openChatInfo() {
  const conv = currentConv();
  const me = state.user.uid;
  const muted = (conv.mutedBy || []).includes(me);
  const isAdmin = (conv.admins || []).includes(me);

  if (conv.type === "dm") {
    const other = state.users.get(convOtherUid(conv));
    const blocked = (state.profile.blocked || []).includes(convOtherUid(conv));
    const { root, close } = openModal(`
      <div style="text-align:center">
        <div style="display:flex;justify-content:center">${avatarHTML(other, "lg")}</div>
        <div class="profile-name">${esc(other?.name || "Dost")}</div>
        <div class="muted">@${esc(other?.username || "")} · ${esc(convSubtitle(conv))}</div>
        ${other?.bio ? `<p style="margin:12px 0;line-height:1.55">${esc(other.bio)}</p>` : ""}
      </div>
      <div style="margin-top:18px">
        <button class="setting-row" data-act="mute">${icon("bell")}<span class="grow">${muted ? "Notifications on karo (unmute)" : "Notifications band karo (mute)"}</span></button>
        <button class="setting-row" data-act="block">${icon("block")}<span class="grow">${blocked ? "Unblock karo" : "Block karo"}</span></button>
        <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Band karo</button>
      </div>`);
    $("[data-act='mute']", root).onclick = async () => { await toggleMute(conv); close(); };
    $("[data-act='block']", root).onclick = async () => {
      const { blockUser, unblockUser } = await import("./friends.js");
      if (blocked) await unblockUser(convOtherUid(conv));
      else if (await confirmModal("Block karo?", "Ye user aapko message nahi bhej payega.", "Block karo")) {
        await blockUser(convOtherUid(conv));
      }
      close();
      refreshRoomHeader();
    };
    return;
  }

  // Group info
  const memberRows = conv.members.map((uid) => {
    const p = state.users.get(uid);
    const admin = (conv.admins || []).includes(uid);
    return `
    <div class="row" style="padding:9px 0;border-bottom:1px solid var(--border)">
      ${avatarHTML(p, "sm")}
      <span class="grow"><b>${esc(uid === me ? "Aap" : p?.name || "Dost")}</b>
        <br><span class="muted small">@${esc(p?.username || "")}${admin ? " · Admin" : ""}</span></span>
      ${isAdmin && uid !== me ? `
        ${admin ? "" : `<button class="btn btn-ghost btn-sm" data-make-admin="${esc(uid)}">Admin banao</button>`}
        <button class="btn btn-danger btn-sm" data-remove-member="${esc(uid)}">Hatao</button>` : ""}
    </div>`;
  }).join("");

  const { root, close } = openModal(`
    <div style="text-align:center">
      <div style="display:flex;justify-content:center">${convAvatar(conv, "lg")}</div>
      <div class="profile-name">${esc(conv.name)}</div>
      <div class="muted">${conv.members.length} members</div>
      ${conv.description ? `<p style="margin:10px 0;line-height:1.55">${esc(conv.description)}</p>` : ""}
    </div>
    <div class="section-title">Members</div>
    ${memberRows}
    <div style="margin-top:16px">
      ${isAdmin ? `
      <button class="setting-row" data-act="add-members">${icon("plus")}<span class="grow">Dost add karo</span></button>
      <button class="setting-row" data-act="edit-group">${icon("edit")}<span class="grow">Group ka naam / photo badlo</span></button>` : ""}
      <button class="setting-row" data-act="mute">${icon("bell")}<span class="grow">${muted ? "Notifications on karo (unmute)" : "Notifications band karo (mute)"}</span></button>
      <button class="setting-row" data-act="leave" style="color:#f87171">${icon("logout")}<span class="grow">Group chhod do</span></button>
      ${isAdmin ? `<button class="setting-row" data-act="delete-group" style="color:#f87171">${icon("trash")}<span class="grow">Group delete karo (sabke liye)</span></button>` : ""}
      <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:14px">Band karo</button>
    </div>`);

  const convRef = doc(db, "conversations", conv.id);
  $$("[data-remove-member]", root).forEach((b) => b.onclick = async () => {
    const uid = b.dataset.removeMember;
    if (!(await confirmModal("Member hatao?", `${userName(uid)} group se hat jayega.`, "Hatao"))) return;
    try {
      await updateDoc(convRef, { members: arrayRemove(uid), admins: arrayRemove(uid) });
      toast("Member hata diya.");
      close(); refreshRoomHeader();
    } catch (err) { toast(friendlyError(err), true); }
  });
  $$("[data-make-admin]", root).forEach((b) => b.onclick = async () => {
    try {
      await updateDoc(convRef, { admins: arrayUnion(b.dataset.makeAdmin) });
      toast("Admin bana diya.");
      close();
    } catch (err) { toast(friendlyError(err), true); }
  });
  const muteBtn = $("[data-act='mute']", root);
  if (muteBtn) muteBtn.onclick = async () => { await toggleMute(conv); close(); };
  const addBtn = $("[data-act='add-members']", root);
  if (addBtn) addBtn.onclick = () => { close(); openAddMembers(conv); };
  const editBtn = $("[data-act='edit-group']", root);
  if (editBtn) editBtn.onclick = () => { close(); openEditGroup(conv); };
  $("[data-act='leave']", root).onclick = async () => {
    if (!(await confirmModal("Group chhod do?", "Aap is group ke messages nahi dekh paoge. Dobara add hone par hi wapas aa sakte ho.", "Chhod do"))) return;
    try {
      const updates = { members: arrayRemove(me), admins: arrayRemove(me) };
      const remainingAdmins = (conv.admins || []).filter((a) => a !== me);
      const remainingMembers = conv.members.filter((m) => m !== me);
      if (!remainingAdmins.length && remainingMembers.length) {
        updates.admins = [remainingMembers[0]];
      }
      await updateDoc(convRef, updates);
      close();
      closeChatRoom();
      state.navigate("groups");
      toast("Group chhod diya.");
    } catch (err) { toast(friendlyError(err), true); }
  };
  const delBtn = $("[data-act='delete-group']", root);
  if (delBtn) delBtn.onclick = async () => {
    if (!(await confirmModal("Group delete karo?", "Group sab members ke liye delete ho jayega. Ye wapas nahi aayega.", "Delete karo"))) return;
    try {
      await deleteDoc(convRef);
      close();
      closeChatRoom();
      state.navigate("groups");
      toast("Group delete ho gaya.");
    } catch (err) { toast(friendlyError(err), true); }
  };
}

async function toggleMute(conv) {
  const me = state.user.uid;
  const muted = (conv.mutedBy || []).includes(me);
  try {
    await updateDoc(doc(db, "conversations", conv.id), {
      mutedBy: muted ? arrayRemove(me) : arrayUnion(me),
    });
    toast(muted ? "Notifications on kar di." : "Mute kar diya. Ab is chat ke notifications nahi aayenge.");
  } catch (err) { toast(friendlyError(err), true); }
}

function openAddMembers(conv) {
  const candidates = [...state.friends]
    .filter((uid) => !conv.members.includes(uid))
    .map((uid) => state.users.get(uid)).filter(Boolean);
  if (!candidates.length) {
    toast("Add karne ke liye koi dost bacha nahi hai — sab pehle se group me hain ya friend list khaali hai.", true);
    return;
  }
  const selected = new Set();
  const { root, close } = openModal(`
    <div class="modal-title">Dost add karo</div>
    ${candidates.map((p) => `
      <button type="button" class="member-check" data-member="${esc(p.uid)}">
        <span class="checkbox"></span>${avatarHTML(p, "sm")}
        <span class="grow"><b>${esc(p.name)}</b><br><span class="muted small">@${esc(p.username)}</span></span>
      </button>`).join("")}
    <button class="btn btn-primary btn-block" data-add style="margin-top:14px">Selected dost add karo</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $$("[data-member]", root).forEach((btn) => {
    btn.onclick = () => {
      const uid = btn.dataset.member;
      const box = btn.querySelector(".checkbox");
      if (selected.has(uid)) { selected.delete(uid); box.classList.remove("on"); box.textContent = ""; }
      else { selected.add(uid); box.classList.add("on"); box.textContent = "✓"; }
    };
  });
  $("[data-add]", root).onclick = async (e) => {
    if (!selected.size) { toast("Pehle dost choose karo.", true); return; }
    e.target.disabled = true;
    try {
      await updateDoc(doc(db, "conversations", conv.id), { members: arrayUnion(...selected) });
      for (const uid of selected) {
        await notify(uid, "group", "Group me add hue",
          `${state.profile.name} ne aapko "${conv.name}" group me add kiya.`, conv.id);
      }
      toast("Dost add ho gaye.");
      close();
      refreshRoomHeader();
    } catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
  };
}

function openEditGroup(conv) {
  const { root, close } = openModal(`
    <div class="modal-title">Group badlo</div>
    <div class="field"><label>Group ka naam</label>
      <input class="input" data-e-name maxlength="60" value="${esc(conv.name)}" /></div>
    <div class="field"><label>Description</label>
      <input class="input" data-e-desc maxlength="160" value="${esc(conv.description || "")}" /></div>
    <div class="field"><label>Nayi group photo (optional)</label>
      <input class="input" type="file" accept="image/*" data-e-photo /></div>
    <div data-e-error></div>
    <button class="btn btn-primary btn-block" data-e-save>Save karo</button>
    <button class="btn btn-ghost btn-block" data-close-modal style="margin-top:10px">Cancel</button>`);
  $("[data-e-save]", root).onclick = async (e) => {
    const name = $("[data-e-name]", root).value.trim();
    if (!name) { $("[data-e-error]", root).innerHTML = `<div class="form-error">Naam khaali nahi ho sakta.</div>`; return; }
    e.target.disabled = true;
    try {
      const updates = { name, description: $("[data-e-desc]", root).value.trim() };
      const photo = $("[data-e-photo]", root).files[0];
      if (photo) {
        validateFile(photo);
        const prepared = await prepareUpload(photo, { maxDim: 512 });
        updates.photoURL = await uploadFile(
          `conversations/${conv.id}/${state.user.uid}_${Date.now()}_${safeFileName(prepared.name)}`, prepared);
      }
      await updateDoc(doc(db, "conversations", conv.id), updates);
      toast("Group update ho gaya.");
      close();
      refreshRoomHeader();
    } catch (err) {
      $("[data-e-error]", root).innerHTML = `<div class="form-error">${esc(friendlyError(err))}</div>`;
      e.target.disabled = false;
    }
  };
}
