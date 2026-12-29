// YARI — blue tick snowfall (v2.1.0).
//
// Sirf verified (blue tick) users ke liye, Settings -> Blue tick
// se kabhi bhi on/off. Canvas par halki barf upar se dheere
// girti hai (Christmas jaisi). Battery-friendly:
//   - zyada se zyada 60 flakes, chhoti screen par kam
//   - 30fps par throttle, DPR 1 par cap
//   - tab/app background me jate hi animation ruk jata hai
//   - prefers-reduced-motion par bilkul nahi chalta
// Canvas pointer-events:none hai aur chat/modal ke neeche rehta
// hai, isliye padhne/tap karne me kabhi dikkat nahi hoti.

let canvas = null;
let ctx = null;
let flakes = [];
let rafId = 0;
let lastFrame = 0;
let running = false;
let listenersOn = false;
let wanted = false; // user ne on rakha hai ya nahi

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function makeFlakes() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const count = Math.max(24, Math.min(60, Math.round(w / 9)));
  flakes = Array.from({ length: count }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: 1 + Math.random() * 2.4,          // chhoti, halki boondein
    speed: 18 + Math.random() * 34,      // px/sec — slow girna
    sway: Math.random() * Math.PI * 2,   // side hilna
    swaySpeed: 0.4 + Math.random() * 0.9,
    alpha: 0.35 + Math.random() * 0.55,
  }));
}

function resize() {
  if (!canvas) return;
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  makeFlakes();
}

function frame(now) {
  if (!running) return;
  rafId = requestAnimationFrame(frame);
  // 30fps throttle: barf slow hai, 60fps ki zaroorat nahi.
  if (now - lastFrame < 33) return;
  const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0.033);
  lastFrame = now;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  for (const f of flakes) {
    f.y += f.speed * dt;
    f.sway += f.swaySpeed * dt;
    f.x += Math.sin(f.sway) * 14 * dt;
    if (f.y > h + 6) { f.y = -6; f.x = Math.random() * w; }
    if (f.x > w + 6) f.x = -6;
    if (f.x < -6) f.x = w + 6;
    ctx.globalAlpha = f.alpha;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function start() {
  if (running || reducedMotion()) return;
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "snowfall-canvas";
    canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas);
    ctx = canvas.getContext("2d");
  }
  if (!listenersOn) {
    listenersOn = true;
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (wanted && canvas && !running) { running = true; lastFrame = 0; rafId = requestAnimationFrame(frame); }
      } else if (running) {
        running = false;
        cancelAnimationFrame(rafId);
      }
    });
  }
  canvas.classList.remove("hidden");
  resize();
  running = true;
  lastFrame = 0;
  rafId = requestAnimationFrame(frame);
}

function stop() {
  running = false;
  cancelAnimationFrame(rafId);
  if (canvas) {
    canvas.classList.add("hidden");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// enabled true ho tabhi chalao; warna band karke canvas chhupa do.
export function syncSnowfall(enabled) {
  wanted = !!enabled;
  if (enabled) start();
  else stop();
}
