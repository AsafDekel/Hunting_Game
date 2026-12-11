import { CONFIG, firebaseConfig } from "./config.js";
import * as fb from "./firebase.js";
import { loadModels, detectFaces, detectScene, startCamera, stopCamera, drawLastCrop } from "./face.js";
import { emptySignature, isEmpty, allSamples, simTo, maxCross, withRecent, withAssisted, cosine, median } from "./signature.js";
import { PersonTracker, buildEntities, containsPoint, prepareCandidates } from "./tracker.js";
import { distanceMeters, watchLocation } from "./geo.js";
import { play, say, unlockAudio } from "./sound.js";
import { World3D } from "./world3d.js";
import { splatter, floatText, drawEffects, clearEffects } from "./effects.js";

const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const TAU = Math.PI * 2;

const state = {
  uid: null,
  me: null,               // {id, name, available, lat, lon, signature}
  location: null,
  locationError: null,
  lastUpload: null,
  geoWatch: null,
  hitsUnsub: null,
  pendingHits: [],
  screen: null
};

document.addEventListener("pointerdown", unlockAudio, { passive: true });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(e => console.warn("sw", e));

// ---------------------------------------------------------------- helpers

function show(name) {
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== `screen-${name}`;
  state.screen = name;
}

function fail(message, err) {
  if (err) console.error(message, err);
  $("error-text").textContent = message + (err ? `\n\n(${err.code || err.message || err})` : "");
  show("error");
}

const currentModel = sig => sig && sig.model === CONFIG.signatureModel && !isEmpty(sig);
const hasAssisted = sig => (sig?.assisted || []).length >= Math.ceil(CONFIG.assistSamples * 0.75);
const readyToPlay = sig => currentModel(sig) && hasAssisted(sig);

const lastCheckKey = () => `facetag:lastFaceCheck:${state.uid}`;
function faceCheckDue() {
  const last = Number(localStorage.getItem(lastCheckKey()) || 0);
  return Date.now() - last > CONFIG.faceCheckIntervalMs;
}

// ---------------------------------------------------------------- startup

async function boot() {
  show("loading");
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE")) {
    return fail("חסרות הגדרות Firebase בקובץ js/config.js.");
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return fail("אין גישה למצלמה.\nצריך לפתוח את האתר בכתובת שמתחילה ב-https, בספארי.");
  }
  try {
    $("loading-text").textContent = "מתחבר לשרת…";
    fb.initFirebase();
    state.uid = await fb.waitForUser();
    await loadModels(step => { $("loading-text").textContent = `טוען ${step}…`; });
    $("loading-text").textContent = "טוען פרופיל…";
    state.me = await fb.fetchPlayer(state.uid);
  } catch (e) {
    return fail("הטעינה נכשלה. בדוק את החיבור לאינטרנט ונסה שוב.", e);
  }

  if (!state.me) return show("profile");
  afterLogin();
  routeAfterSignature();
}

/** Where to go based on the state of the player's face signature. */
function routeAfterSignature() {
  const sig = state.me.signature;
  if (!currentModel(sig)) return startCapture("selfie", { upgraded: !isEmpty(sig) });
  if (!hasAssisted(sig)) return startCapture("assist");
  if (faceCheckDue()) return startCapture("refresh");
  showHome();
}

function afterLogin() {
  startLocation();
  if (!state.hitsUnsub) state.hitsUnsub = fb.listenForHits(state.uid, onHit);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.screen === "home" && state.me && readyToPlay(state.me.signature) && faceCheckDue()) startCapture("refresh");
});

$("btn-retry").onclick = () => window.location.reload();

// ---------------------------------------------------------------- location

function startLocation() {
  if (state.geoWatch !== null) return;
  state.geoWatch = watchLocation(
    pos => {
      const first = !state.location;
      state.location = pos;
      state.locationError = null;
      maybeUpload(pos, first);
      renderLocation();
    },
    msg => { state.locationError = msg; renderLocation(); }
  );
}

function maybeUpload(pos, force) {
  const last = state.lastUpload;
  if (!force && last && pos.time - last.time < CONFIG.locationUploadMinMs && distanceMeters(pos, last) < CONFIG.locationUploadMinMeters) return;
  state.lastUpload = pos;
  fb.updateLocation(state.uid, pos).catch(e => console.warn("location upload", e));
}

function renderLocation() {
  const el = $("home-location");
  if (state.location) el.textContent = `המיקום פעיל (דיוק ±${Math.round(state.location.accuracy)} מ׳). מתעדכן בשרת רק כשהאתר פתוח.`;
  else if (state.locationError) el.textContent = `${state.locationError}. בלי מיקום, כל השחקנים נחשבים "בסביבה".`;
  else el.textContent = "מחפש מיקום…";
}

// ---------------------------------------------------------------- profile

$("profile-form").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("profile-name").value.trim();
  if (!name) return;
  try {
    await fb.saveProfile(state.uid, name);
    state.me = { id: state.uid, name, available: true, lat: null, lon: null, signature: emptySignature() };
    afterLogin();
    startCapture("selfie");
  } catch (err) {
    fail("שמירת הפרופיל נכשלה.", err);
  }
});

// ---------------------------------------------------------------- face capture
// Modes:
//   selfie  — like Face ID: face in the oval, slowly roll the head in a circle until the ring is
//             green, then hold the phone farther away.
//   assist  — MANDATORY: a friend photographs you with the back camera at three distances.
//   refresh — quick automatic check on app open (adds samples only if they clearly match).

const INTROS = {
  selfie: {
    title: "רישום פנים: צילום עצמי",
    steps: [
      "החזק את הטלפון מול הפנים, בגובה העיניים, במרחק של יד כפופה.",
      "הכנס את הפנים לאליפסה.",
      "סובב את הראש לאט במעגל, כמו ב-Face ID, עד שכל הסימונים מסביב ירוקים.",
      "בסוף: הרחק את הטלפון עד שהפנים בתוך האליפסה הקטנה."
    ],
    tip: "טיפ: מקום מואר עם אור מלפנים, לא מאחור. בלי כובע או משקפי שמש. לאט עדיף על מהר."
  },
  assist: {
    title: "שלב 2 (חובה): חבר מצלם אותך",
    steps: [
      "תן את הטלפון לחבר. הוא יצלם אותך במצלמה האחורית, כמו שהמשחק רואה אותך.",
      "חבר: עמוד מול {name} והחזק את הטלפון יציב, בגובה הפנים שלו.",
      "{name}: הסתכל לכיוון הטלפון והזז לאט את הראש קצת לצדדים.",
      "חבר: צלם משלושה מרחקים: קרוב (מטר), בינוני (2 מטר), רחוק (3 מטר). הכיתוב על המסך יגיד מתי להתקרב ומתי להתרחק."
    ],
    tip: "השלב הזה מלמד את המשחק איך {name} נראה מרחוק ובמצלמה האחורית. בלעדיו אי אפשר לשחק."
  }
};

const cap = {
  mode: null, running: false, phase: null, samples: [], ages: [], center: [], base: null, baseRatio: 0,
  sectors: new Set(), far: 0, bands: {}, bandLast: {}, lastSampleAt: 0, others: [], deadline: 0, startedAt: 0,
  flash: null, faces: [], dir: null, upgraded: false
};

const fillName = t => t.replaceAll("{name}", state.me?.name || "השחקן");

function startCapture(mode, opts = {}) {
  cap.mode = mode;
  cap.running = false;
  cap.upgraded = !!opts.upgraded;
  show("capture");
  $("capture-live").hidden = true;
  $("capture-intro").hidden = true;
  stopCamera($("capture-video"));
  if (mode === "refresh") return beginLive();

  const intro = INTROS[mode];
  $("intro-title").textContent = mode === "selfie" && cap.upgraded ? "שדרגנו את הזיהוי: צריך להירשם מחדש" : intro.title;
  $("intro-steps").innerHTML = "";
  for (const st of intro.steps) {
    const li = document.createElement("li");
    li.textContent = fillName(st);
    $("intro-steps").appendChild(li);
  }
  $("intro-tip").textContent = fillName(intro.tip);
  const firstSelfie = mode === "selfie" && !currentModel(state.me.signature);
  $("btn-intro-later").hidden = firstSelfie;
  $("btn-intro-later").textContent = mode === "assist" ? "אין חבר כרגע, אחר כך" : "ביטול";
  $("capture-intro").hidden = false;
}

$("btn-intro-start").onclick = () => { unlockAudio(); beginLive(); };
$("btn-intro-later").onclick = () => finishCapture(null);
$("btn-capture-start").onclick = () => beginLive();
$("btn-capture-skip").onclick = () => finishCapture(null);

async function beginLive() {
  const mode = cap.mode;
  Object.assign(cap, {
    running: false, phase: mode === "assist" ? "assist" : "center", samples: [], ages: [], center: [], base: null, baseRatio: 0,
    sectors: new Set(), far: 0, bands: {}, bandLast: {}, lastSampleAt: 0, flash: null, faces: [], dir: null,
    startedAt: Date.now(), deadline: Date.now() + CONFIG.faceCheckTimeoutMs, others: []
  });
  for (const b of CONFIG.assistBands) cap.bands[b.key] = 0;
  $("capture-intro").hidden = true;
  $("capture-live").hidden = false;
  $("capture-title").textContent = mode === "selfie" ? "צילום עצמי" : mode === "assist" ? `צלם את ${state.me.name}` : "בדיקת פנים מהירה";
  $("capture-score").textContent = "";
  $("capture-msg").textContent = "מפעיל מצלמה…";
  $("btn-capture-start").hidden = true;
  $("btn-capture-skip").hidden = mode === "selfie" && !currentModel(state.me.signature);
  $("btn-capture-skip").textContent = mode === "refresh" ? "דלג" : mode === "assist" ? "אין חבר כרגע, אחר כך" : "ביטול";
  const video = $("capture-video");
  video.classList.toggle("mirror", mode !== "assist");
  renderChips();

  if (mode === "assist") {
    fb.fetchAllPlayers().then(all => { cap.others = all.filter(p => p.id !== state.uid && currentModel(p.signature)); }).catch(() => {});
  }
  try {
    await startCamera(video, mode === "assist" ? "environment" : "user");
  } catch (e) {
    console.warn(e);
    $("capture-msg").textContent = "אין גישה למצלמה. אשר גישה ולחץ על הכפתור.";
    $("btn-capture-start").hidden = false;
    return;
  }
  cap.running = true;
  cap.startedAt = Date.now();
  cap.deadline = Date.now() + CONFIG.faceCheckTimeoutMs;
  $("capture-msg").textContent = "";
  captureLoop();
}

function renderChips() {
  const el = $("capture-chips");
  el.innerHTML = "";
  const chip = (text, cls) => { const c = document.createElement("span"); c.className = `chip ${cls}`; c.textContent = text; el.appendChild(c); };
  if (cap.mode === "selfie") {
    const order = ["center", "circle", "far"];
    const idx = order.indexOf(cap.phase);
    chip(`1. מרכז ${cap.center.length >= CONFIG.enrollCenterSamples ? "✓" : ""}`, idx > 0 ? "done" : "active");
    chip(`2. מעגל ${cap.sectors.size}/${CONFIG.enrollSectorsNeeded}`, idx > 1 ? "done" : idx === 1 ? "active" : "");
    chip(`3. מרחק ${cap.far}/${CONFIG.enrollFarSamples}`, idx === 2 ? "active" : "");
  } else if (cap.mode === "assist") {
    for (const b of CONFIG.assistBands) {
      const n = cap.bands[b.key];
      chip(`${b.label} ${n}/${b.count}`, n >= b.count ? "done" : neededBand()?.key === b.key ? "active" : "");
    }
  }
}

async function captureLoop() {
  while (cap.running) {
    if (cap.mode === "refresh" && Date.now() > cap.deadline) return finishCapture(null);
    try {
      const video = $("capture-video");
      const selfie = cap.mode !== "assist";
      const faces = await detectFaces(video, { maxEmbed: 1, maxYawDeg: selfie ? 45 : 35, maxPitchDeg: selfie ? 35 : 28 });
      if (!cap.running) break;
      cap.faces = faces;
      handleCapture(faces, video);
      drawCaptureOverlay(video);
      if (faces[0]?.embedding) drawLastCrop($("capture-thumb"));
    } catch (e) {
      console.error(e);
      await new Promise(r => setTimeout(r, 150));
    }
  }
}

// --- geometry: video pixels → capture container (object-fit: cover, optionally mirrored)
function capGeom(video) {
  const wrap = $("cam-wrap");
  const cw = wrap.clientWidth, ch = wrap.clientHeight;
  const vw = video.videoWidth || 1, vh = video.videoHeight || 1;
  const scale = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const mirror = cap.mode !== "assist";
  const toScreen = b => {
    const x = ox + b.x * scale, w = b.w * scale;
    return { x: mirror ? cw - x - w : x, y: oy + b.y * scale, w, h: b.h * scale };
  };
  return { cw, ch, toScreen, oval: { cx: cw / 2, cy: ch * 0.46, rx: cw * 0.34, ry: ch * 0.34 } };
}

const MSG = {
  dark: "חשוך מדי: עבור למקום מואר יותר",
  bright: "יש יותר מדי אור מאחור: הסתובב לכיוון האור",
  blur: "לאט יותר, ותחזיק את הטלפון יציב",
  unsure: "לא רואה טוב: נסה אור טוב יותר",
  small: "קרב את הטלפון"
};
function imageIssue(face) {
  if (!face.embedding) return face.quality.reason === "small" ? MSG.small : face.quality.reason === "unsure" ? MSG.unsure : null;
  if (face.brightness < CONFIG.minBrightness) return MSG.dark;
  if (face.brightness > CONFIG.maxBrightness) return MSG.bright;
  if (face.sharpness < CONFIG.minSharpness) return MSG.blur;
  return null;
}

function addSample(face, now) {
  cap.samples.push(face.embedding);
  if (Number.isFinite(face.age)) cap.ages.push(face.age);
  cap.lastSampleAt = now;
  cap.flash = now;
  play("tick");
}

function handleCapture(faces, video) {
  const msg = t => { $("capture-msg").textContent = t; };
  const now = Date.now();
  if (!faces.length) return msg(cap.mode === "assist" ? `לא רואה פנים: כוון את הטלפון אל ${state.me.name}` : "הכנס את הפנים לאליפסה");
  if (faces.length > 1 && faces[1].box.w > faces[0].box.w * 0.5) return msg(cap.mode === "assist" ? `רק ${state.me.name} בפריים, בבקשה` : "רק פנים אחד בפריים, בבקשה");
  const face = faces[0];
  if (cap.mode === "assist") return handleAssist(face, video, now, msg);

  const g = capGeom(video);
  const s = g.toScreen(face.box);
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  const ratio = s.w / (2 * g.oval.rx);
  const issue = imageIssue(face);

  if (cap.phase === "center") {
    if (Math.abs(cx - g.oval.cx) > g.oval.rx * 0.4 || Math.abs(cy - g.oval.cy) > g.oval.ry * 0.4) return msg("מרכז את הפנים בתוך האליפסה");
    if (ratio < 0.55) return msg("קרב את הטלפון");
    if (ratio > 1.2) return msg("הרחק קצת את הטלפון");
    if (Math.abs(face.pose.x) > 0.14 || face.quality.reason === "angle") return msg("הסתכל ישר למצלמה");
    if (issue) return msg(issue);
    if (now - cap.lastSampleAt < 250) return;
    if (cap.mode === "refresh") {
      const sim = simTo(state.me.signature, face.embedding);
      $("capture-score").textContent = `דמיון: ${sim.toFixed(2)} (צריך ${CONFIG.updateSim})`;
      if (sim < CONFIG.updateSim) return msg("לא בטוח שזה אתה, נסה אור טוב יותר");
      addSample(face, now);
      cap.center.push({ x: face.pose.x, y: face.pose.y, ratio });
      if (cap.samples.length >= CONFIG.refreshSamples) {
        play("done");
        return finishCapture(withRecent(state.me.signature, cap.samples, CONFIG.maxRecentSamples));
      }
      return msg("מעולה, עוד רגע…");
    }
    addSample(face, now);
    cap.center.push({ x: face.pose.x, y: face.pose.y, ratio });
    msg("מעולה, תישאר ככה…");
    if (cap.center.length >= CONFIG.enrollCenterSamples) {
      const n = cap.center.length;
      cap.base = cap.center.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
      cap.baseRatio = cap.center.reduce((a, p) => a + p.ratio / n, 0);
      cap.phase = "circle";
      cap.phaseStarted = now;
      play("done");
      msg("עכשיו סובב את הראש לאט במעגל");
    }
    renderChips();
    return;
  }

  if (cap.phase === "circle") {
    if (Math.abs(cx - g.oval.cx) > g.oval.rx * 0.7 || Math.abs(cy - g.oval.cy) > g.oval.ry * 0.7) return msg("השאר את הפנים בתוך האליפסה");
    const rel = { x: -(face.pose.x - cap.base.x), y: face.pose.y - cap.base.y }; // mirrored like the preview
    const mag = Math.hypot(rel.x, rel.y);
    cap.dir = mag > 0.06 ? Math.atan2(rel.y, rel.x) : null;
    if (face.quality.reason === "angle" || mag > 0.95) return msg("לא צריך לסובב כל כך הרבה");
    if (mag < 0.1) return msg(`סובב את הראש לאט במעגל (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
    if (issue) return msg(issue);
    const sector = Math.floor((((Math.atan2(rel.y, rel.x) + TAU) % TAU) / TAU) * CONFIG.enrollSectors);
    if (cap.sectors.has(sector)) return msg(`המשך לסובב לאט (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
    if (now - cap.lastSampleAt < 120) return;
    const consistent = Math.max(...cap.samples.slice(0, CONFIG.enrollCenterSamples).map(x => cosine(x, face.embedding)));
    $("capture-score").textContent = `התאמה: ${consistent.toFixed(2)} · חדות: ${Math.round(face.sharpness)}`;
    if (consistent < 0.25) return msg("לאט יותר, תן למצלמה להתמקד");
    addSample(face, now);
    cap.sectors.add(sector);
    renderChips();
    const elapsed = now - cap.phaseStarted;
    if (cap.sectors.size >= CONFIG.enrollSectorsNeeded || (elapsed > 45000 && cap.sectors.size >= 6)) {
      cap.phase = "far";
      cap.phaseStarted = now;
      cap.dir = null;
      play("done");
      renderChips();
      return msg("מצוין! עכשיו הרחק את הטלפון עד שהפנים בתוך האליפסה הקטנה");
    }
    return msg(`יפה! המשך לסובב לאט (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
  }

  if (cap.phase === "far") {
    const target = 0.6;
    if (ratio > target) return msg("הרחק עוד את הטלפון");
    if (ratio < 0.28 || face.quality.reason === "small") return msg("קצת יותר קרוב");
    if (Math.abs(face.pose.x - cap.base.x) > 0.2) return msg("הסתכל ישר למצלמה");
    if (issue) return msg(issue);
    if (now - cap.lastSampleAt < 400) return;
    addSample(face, now);
    cap.far++;
    renderChips();
    if (cap.far >= CONFIG.enrollFarSamples) {
      play("done");
      return finishCapture({ enrolled: cap.samples, assisted: [], recent: [], age: median(cap.ages), model: CONFIG.signatureModel });
    }
    return msg("מעולה, עוד אחת…");
  }
}

// --- friend mode
function estimateDistance(face, video) {
  const longSide = Math.max(video.videoWidth, video.videoHeight);
  const f = (longSide / 2) / Math.tan((CONFIG.cameraVfovDeg * Math.PI) / 360);
  return face.pose.ipdPx > 0 ? (0.063 * f) / face.pose.ipdPx : Infinity;
}
const neededBand = () => CONFIG.assistBands.find(b => cap.bands[b.key] < b.count) || null;

function handleAssist(face, video, now, msg) {
  const d = estimateDistance(face, video);
  face.distance = d;
  const need = neededBand();
  if (!need) return;
  const band = CONFIG.assistBands.find(b => d >= b.min && d < b.max);
  const where = b => b.key === "near" ? "התקרב למרחק של בערך מטר" : b.key === "mid" ? "עמוד במרחק של בערך 2 מטרים" : "התרחק למרחק של בערך 3 מטרים";
  if (face.quality.reason === "small" || d >= 4.5) return msg("רחוק מדי: התקרב קצת");
  if (d < 0.6) return msg("קרוב מדי: התרחק קצת");
  if (!band || cap.bands[band.key] >= band.count) return msg(where(need));
  if (face.quality.reason === "angle") return msg(`${state.me.name}: הסתכל יותר לכיוון הטלפון`);
  const issue = imageIssue(face);
  if (issue) return msg(issue === MSG.blur ? "החזק את הטלפון יציב" : issue);
  const last = cap.bandLast[band.key];
  if (last && now - last.at < 600) return;
  if (last && now - last.at < 1500 && Math.hypot(face.pose.x - last.x, face.pose.y - last.y) < 0.04) return msg(`${state.me.name}: הזז קצת את הראש`);

  const mine = simTo(state.me.signature, face.embedding);
  const other = cap.others.reduce((m, p) => Math.max(m, simTo(p.signature, face.embedding)), -1);
  const minSim = band.key === "far" ? CONFIG.assistMinSim - 0.05 : CONFIG.assistMinSim;
  $("capture-score").textContent = `מרחק ≈ ${d.toFixed(1)} מ׳ · דמיון ל${state.me.name}: ${mine.toFixed(2)}` + (other > -1 ? ` · לאחרים: ${other.toFixed(2)}` : "");
  if (mine < minSim || mine - other < 0.1) return msg(`זה לא נראה כמו ${state.me.name}. ודא שמצלמים את האדם הנכון.`);

  addSample(face, now);
  cap.bands[band.key]++;
  cap.bandLast[band.key] = { at: now, x: face.pose.x, y: face.pose.y };
  renderChips();
  const next = neededBand();
  if (!next) {
    play("done");
    return finishCapture(withAssisted(state.me.signature, cap.samples, CONFIG.maxAssistedSamples));
  }
  msg(next.key === band.key ? `מעולה! עוד אחת מאותו מרחק` : `מעולה! עכשיו ${where(next)}`);
}

// --- overlay drawing
function drawCaptureOverlay(video) {
  const canvas = $("capture-overlay");
  const g = capGeom(video);
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(g.cw * dpr)) { canvas.width = Math.round(g.cw * dpr); canvas.height = Math.round(g.ch * dpr); }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, g.cw, g.ch);
  const now = Date.now();
  const flash = cap.flash && now - cap.flash < 350;

  if (cap.mode === "assist") {
    for (const f of cap.faces) {
      const s = g.toScreen(f.box);
      ctx.strokeStyle = flash ? "#30d158" : f.embedding ? "#ffd60a" : "rgba(255,255,255,0.6)";
      ctx.lineWidth = flash ? 5 : 3;
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      if (Number.isFinite(f.distance)) {
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.fillRect(s.x, s.y - 26, 92, 22);
        ctx.fillStyle = "#fff";
        ctx.font = "bold 14px -apple-system, sans-serif";
        ctx.direction = "rtl";
        ctx.textAlign = "right";
        ctx.fillText(`${f.distance.toFixed(1)} מטר`, s.x + 86, s.y - 10);
      }
    }
    return;
  }

  // Dim everything outside the oval.
  const o = g.oval;
  const small = cap.phase === "far";
  ctx.fillStyle = "rgba(13,15,20,0.55)";
  ctx.beginPath();
  ctx.rect(0, 0, g.cw, g.ch);
  ctx.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, TAU, true);
  ctx.fill("evenodd");
  ctx.lineWidth = 3;
  ctx.strokeStyle = flash ? "#30d158" : "rgba(255,255,255,0.85)";
  ctx.beginPath(); ctx.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, TAU); ctx.stroke();
  if (small) {
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = "#ffd60a";
    ctx.beginPath(); ctx.ellipse(o.cx, o.cy, o.rx * 0.6, o.ry * 0.6, 0, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);
  }
  // Tick ring (Face ID style): each sector turns green once captured.
  const ticks = CONFIG.enrollSectors * 4;
  for (let i = 0; i < ticks; i++) {
    const a = (i / ticks) * TAU;
    const sector = Math.floor((a / TAU) * CONFIG.enrollSectors);
    const done = cap.sectors.has(sector) || cap.phase === "far";
    const near = cap.dir !== null && Math.abs(((a - cap.dir + Math.PI * 3) % TAU) - Math.PI) < 0.3;
    ctx.strokeStyle = done ? "#30d158" : near && cap.phase === "circle" ? "#ffffff" : "rgba(255,255,255,0.28)";
    ctx.lineWidth = done || near ? 4 : 3;
    const r1 = 8, r2 = done ? 24 : near ? 22 : 16;
    ctx.beginPath();
    ctx.moveTo(o.cx + Math.cos(a) * (o.rx + r1), o.cy + Math.sin(a) * (o.ry + r1));
    ctx.lineTo(o.cx + Math.cos(a) * (o.rx + r2), o.cy + Math.sin(a) * (o.ry + r2));
    ctx.stroke();
  }
}

async function finishCapture(sig) {
  const mode = cap.mode;
  cap.running = false;
  stopCamera($("capture-video"));
  if (sig) {
    $("capture-msg").textContent = "שומר…";
    try {
      await fb.saveSignature(state.uid, sig);
      state.me.signature = sig;
    } catch (e) {
      console.error(e);
      alert("השמירה בשרת נכשלה. נסה שוב.");
    }
  }
  if (!currentModel(state.me.signature)) return startCapture("selfie");
  if (mode === "selfie" && sig) return startCapture("assist"); // friend step right after selfies
  if (mode !== "assist") localStorage.setItem(lastCheckKey(), String(Date.now()));
  showHome();
}

// ---------------------------------------------------------------- home

function showHome() {
  show("home");
  const sig = state.me.signature;
  $("home-hello").textContent = `שלום, ${state.me.name}`;
  $("home-available").checked = state.me.available !== false;
  $("assist-banner").hidden = hasAssisted(sig);
  $("btn-play").disabled = !readyToPlay(sig);
  $("btn-play").textContent = readyToPlay(sig) ? "התחל לשחק" : "כדי לשחק צריך להשלים זיהוי עם חבר";
  $("home-signature").textContent =
    `${allSamples(sig).length} תמונות: ${sig.enrolled.length} צילום עצמי, ${(sig.assisted || []).length} מחבר, ${(sig.recent || []).length} עדכונים.` +
    (Number.isFinite(sig.age) ? ` גיל משוער: ${Math.round(sig.age)}.` : "");
  renderLocation();
  refreshStats();
  refreshDebugPlayers();
}

$("home-available").onchange = e => {
  state.me.available = e.target.checked;
  fb.setAvailable(state.uid, state.me.available).catch(err => console.warn(err));
};
$("btn-reenroll").onclick = () => startCapture("selfie");
$("btn-assist").onclick = () => startCapture("assist");
$("btn-assist-required").onclick = () => startCapture("assist");
$("btn-play").onclick = () => startGame();
$("btn-refresh-players").onclick = () => refreshDebugPlayers();
$("btn-scores").onclick = () => showScores();
$("btn-scores-back").onclick = () => showHome();

$("btn-switch-user").onclick = async () => {
  const ok = confirm("להתנתק ולרשום שחקן חדש בטלפון הזה?\n\nהשחקן הנוכחי יישאר במשחק כמטרה, אבל לא תוכל לחזור ולהתחבר אליו.");
  if (!ok) return;
  try {
    if (state.hitsUnsub) state.hitsUnsub();
    await fb.logout();
  } finally {
    window.location.reload();
  }
};

// ---------------------------------------------------------------- scores

async function computeScores() {
  const [hits, players] = await Promise.all([fb.fetchAllHits(), fb.fetchAllPlayers()]);
  const table = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, kills: 0, deaths: 0 }]));
  const row = (id, name) => {
    if (!table.has(id)) table.set(id, { id, name: name || "?", points: 0, kills: 0, deaths: 0 });
    return table.get(id);
  };
  for (const h of hits) {
    const kind = h.kind || "player-kill"; // hits from older versions count as kills
    const points = typeof h.points === "number" ? h.points : kind === "player-kill" ? CONFIG.points.playerKill : 0;
    row(h.shooterId, h.shooterName).points += points;
    if (kind === "player-kill") {
      row(h.shooterId, h.shooterName).kills++;
      if (h.targetId) row(h.targetId, h.targetName).deaths++;
    }
  }
  return [...table.values()];
}

async function refreshStats() {
  try {
    const rows = await computeScores();
    const mine = rows.find(r => r.id === state.uid) || { points: 0, kills: 0, deaths: 0 };
    $("stat-points").textContent = mine.points;
    $("stat-kills").textContent = mine.kills;
    $("stat-deaths").textContent = mine.deaths;
  } catch (e) {
    console.warn("stats", e);
    for (const id of ["stat-points", "stat-kills", "stat-deaths"]) $(id).textContent = "?";
  }
}

async function showScores() {
  show("scores");
  const body = $("scores-body");
  body.innerHTML = "<tr><td colspan='5' class='muted'>טוען…</td></tr>";
  try {
    const rows = (await computeScores()).sort((a, b) => b.points - a.points || a.deaths - b.deaths);
    body.textContent = "";
    rows.forEach((r, i) => {
      const tr = document.createElement("tr");
      if (r.id === state.uid) tr.className = "me";
      for (const v of [i + 1, r.name + (r.id === state.uid ? " (אתה)" : ""), r.points, r.kills, r.deaths]) {
        const td = document.createElement("td");
        td.textContent = v;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = "<tr><td colspan='5'>שגיאה בטעינה.</td></tr>";
  }
}

async function refreshDebugPlayers() {
  const ul = $("debug-players");
  ul.textContent = "טוען…";
  try {
    const players = await fb.fetchAllPlayers();
    const valid = players.filter(p => currentModel(p.signature));
    const prepared = prepareCandidates(valid, valid, CONFIG, maxCross);
    ul.textContent = "";
    if (!players.length) { ul.textContent = "אין שחקנים"; return; }
    for (const p of players) {
      const li = document.createElement("li");
      const dist = state.location && p.lat !== null ? `${Math.round(distanceMeters(state.location, { lat: p.lat, lon: p.lon }))} מ׳` : "מרחק לא ידוע";
      const prep = prepared.find(c => c.id === p.id);
      li.textContent = [
        p.name + (p.id === state.uid ? " (אתה)" : ""),
        dist,
        !currentModel(p.signature) ? "צריך רישום מחדש" : !hasAssisted(p.signature) ? "חסר זיהוי עם חבר" : `${allSamples(p.signature).length} תמונות`,
        prep ? `(סף ${prep.threshold.toFixed(2)})` : "",
        p.available ? "" : "לא זמין"
      ].filter(Boolean).join(" · ");
      ul.appendChild(li);
    }
  } catch (e) {
    console.error(e);
    ul.textContent = "שגיאה בטעינת השחקנים";
  }
}

// ---------------------------------------------------------------- game

const world = new World3D(CONFIG, $("world-canvas"));
world.onEvent = (name, data) => {
  if (name === "growl") play("monsterGrowl", data.pan);
  if (name === "teleport") play("teleport");
};

const game = {
  running: false, tracker: null, tracks: [], candidates: [], note: "",
  refreshTimer: null, points: 0, feedbackTimer: null, lastAttempt: 0,
  wounds: {}, protectUntil: {}, npcKills: [], lockKey: null, lastTagSound: 0
};
const timing = { active: false, start: 0, zoneStart: 0, zoneEnd: 0, timer: null };

async function startGame() {
  unlockAudio();
  const orientation = world.enableOrientation(); // must start inside the tap (iOS permission)
  show("game");
  Object.assign(game, { points: 0, tracks: [], tracker: new PersonTracker(CONFIG), wounds: {}, protectUntil: {}, npcKills: [], labels: new Map(), ignoreZones: [], lockKey: null, note: "טוען שחקנים…" });
  clearEffects();
  updateHud();
  try {
    await startCamera($("game-video"), "environment");
  } catch (e) {
    console.warn(e);
    alert("אין גישה למצלמה. אשר גישה למצלמה בהגדרות של ספארי ונסה שוב.");
    return exitGame();
  }
  const granted = await orientation;
  await new Promise(r => setTimeout(r, granted ? 600 : 0));
  world.generate(!world.oriented);
  resizeCanvas();
  $("btn-floor").hidden = false;
  if (!world.calibrated) openFloorCalib(); else closeFloorCalib(false);
  await refreshCandidates();
  game.refreshTimer = setInterval(refreshCandidates, CONFIG.candidateRefreshMs);
  game.running = true;
  resizeCanvas();
  detectLoop();
  requestAnimationFrame(renderLoop);
}

function exitGame() {
  game.running = false;
  endTiming();
  clearInterval(game.refreshTimer);
  world.stop();
  closeFloorCalib(false);
  stopCamera($("game-video"));
  const c = $("game-canvas");
  c.getContext("2d").clearRect(0, 0, c.width, c.height);
  $("crosshair").classList.remove("locked");
  showHome();
}
$("btn-exit").onclick = exitGame;
// --- floor calibration: standing/sitting preset + move a green circle onto the real floor
function openFloorCalib() {
  $("floor-calib").hidden = false;
  $("screen-game").classList.add("calibrating");
  world.showGrid(true);
  renderFloorHeight();
}
function closeFloorCalib(save) {
  if (save) world.setFloorHeight(world.floorHeight, true);
  $("floor-calib").hidden = true;
  $("screen-game").classList.remove("calibrating");
  world.showGrid(false);
}
function renderFloorHeight() {
  const h = world.floorHeight;
  $("floor-height").textContent = `${h.toFixed(2)} מ׳`;
  $("btn-floor-stand").classList.toggle("active", Math.abs(h - CONFIG.standingHeight) < 0.01);
  $("btn-floor-sit").classList.toggle("active", Math.abs(h - CONFIG.sittingHeight) < 0.01);
}
// The circle moves UP on the screen when the phone is assumed LOWER above the floor.
function nudgeFloor(dir) { world.setFloorHeight(world.floorHeight + dir * 0.03); renderFloorHeight(); }
$("btn-floor").onclick = () => openFloorCalib();
$("btn-floor-stand").onclick = () => { world.setFloorHeight(CONFIG.standingHeight); renderFloorHeight(); };
$("btn-floor-sit").onclick = () => { world.setFloorHeight(CONFIG.sittingHeight); renderFloorHeight(); };
$("btn-floor-save").onclick = () => { closeFloorCalib(true); play("done"); showFeedback("הרצפה נשמרה", "hit"); };
for (const [id, dir] of [["btn-floor-up", -1], ["btn-floor-down", 1]]) {
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  $(id).addEventListener("pointerdown", e => { e.preventDefault(); nudgeFloor(dir); stop(); timer = setInterval(() => nudgeFloor(dir), 120); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) $(id).addEventListener(ev, stop);
}
// Drag anywhere on the camera image: finger down = circle down.
let floorDrag = null;
$("screen-game").addEventListener("pointerdown", e => {
  if ($("floor-calib").hidden || e.target.closest("#floor-calib, button")) return;
  floorDrag = { y: e.clientY, h: world.floorHeight };
});
$("screen-game").addEventListener("pointermove", e => {
  if (!floorDrag) return;
  e.preventDefault();
  world.setFloorHeight(floorDrag.h + (e.clientY - floorDrag.y) * 0.004);
  renderFloorHeight();
});
window.addEventListener("pointerup", () => { floorDrag = null; });
window.addEventListener("pointercancel", () => { floorDrag = null; });

async function refreshCandidates() {
  try {
    const all = await fb.fetchAllPlayers();
    const valid = all.filter(p => currentModel(p.signature));
    const here = state.location;
    const nearby = valid.filter(p =>
      p.id !== state.uid && p.available && hasAssisted(p.signature) &&
      (!here || p.lat === null || distanceMeters(here, { lat: p.lat, lon: p.lon }) <= CONFIG.nearbyRadiusMeters));
    game.candidates = prepareCandidates(nearby, valid, CONFIG, maxCross);
    game.note = here ? "" : "אין מיקום, כולם נחשבים בסביבה";
  } catch (e) {
    console.error(e);
    game.note = "שגיאה בטעינת שחקנים";
  }
  updateHud();
}

function updateHud() {
  $("hud-score").textContent = `נקודות: ${game.points}`;
  $("hud-nearby").textContent = `שחקנים בסביבה: ${game.candidates.length}` + (game.note ? ` · ${game.note}` : "");
}

async function detectLoop() {
  while (game.running) {
    // While the phone turns fast, faces are blurry: pause scanning (keeps the 3D world smooth).
    if (world.angularSpeed > CONFIG.fastTurnDegPerSec) {
      game.rotating = true;
      await new Promise(r => setTimeout(r, 100));
      continue;
    }
    game.rotating = false;
    try {
      game.frameNo = (game.frameNo || 0) + 1;
      const q = world.getQuaternion(); // camera rotation when this frame was taken
      const scene = await detectScene($("game-video"), { age: game.frameNo % 4 === 1 });
      if (!game.running) break;
      const now = Date.now();
      const tracks = game.tracker.update(buildEntities(scene, CONFIG), game.candidates, now);
      for (const t of tracks) if (t.visible) t.q = q;
      game.tracks = tracks;
      for (const t of tracks.filter(t => t.promoted)) {
        play("scanPlayer");
        showBanner(`זוהה! ה-NPC הוא ${t.name}, שחקן משתתף. חיסול שלו שווה ${CONFIG.points.playerKill} נקודות`);
      }
      const fresh = tracks.filter(t => t.newTag);
      if (fresh.length && now - game.lastTagSound > 900) {
        game.lastTagSound = now;
        play(fresh.some(t => t.kind === "player") ? "scanPlayer" : "scanNpc");
      }
      await new Promise(r => setTimeout(r, 30)); // give the screen time to draw
    } catch (e) {
      console.error(e);
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

function showBanner(text) {
  const el = $("game-banner");
  el.textContent = text;
  el.hidden = false;
  el.classList.remove("pop");
  void el.offsetWidth;
  el.classList.add("pop");
  clearTimeout(game.bannerTimer);
  game.bannerTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// --- geometry between camera pixels and the screen (video uses object-fit: cover)
function geometry() {
  const v = $("game-video");
  const dw = v.clientWidth, dh = v.clientHeight;
  const vw = v.videoWidth || 1, vh = v.videoHeight || 1;
  const scale = Math.max(dw / vw, dh / vh);
  return { scale, ox: (dw - vw * scale) / 2, oy: (dh - vh * scale) / 2, dw, dh };
}
const toScreen = (b, g) => ({ x: g.ox + b.x * g.scale, y: g.oy + b.y * g.scale, w: b.w * g.scale, h: b.h * g.scale });

function resizeCanvas() {
  const v = $("game-video");
  world.resize(v.clientWidth, v.clientHeight, v.videoWidth, v.videoHeight);
  const c = $("game-canvas");
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(c.clientWidth * dpr);
  c.height = Math.round(c.clientHeight * dpr);
  c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", () => { if (state.screen === "game") resizeCanvas(); });

/** Has this NPC already been "killed" recently? (same track, same face, or same direction) */
function npcAlreadyKilled(t, now) {
  return game.npcKills.some(k => now - k.at < CONFIG.npcKillMemoryMs && (
    k.trackId === t.id ||
    (k.emb && t.embedding && cosine(k.emb, t.embedding) >= CONFIG.npcSameSim) ||
    (k.yaw !== null && t.yaw !== null && t.yaw !== undefined && Math.abs(((k.yaw - t.yaw + 540) % 360) - 180) < CONFIG.npcSameDirectionDeg)
  ));
}

/**
 * Screen position of each person, stabilised: the detection is a few frames old, so we move it
 * by how much the phone has turned since then (gyroscope), and smooth the result.
 */
function updateViews(g) {
  const seen = new Set();
  for (const t of game.tracks) {
    if (t.kind === "new") continue;
    seen.add(t.id);
    const body = toScreen(t.box, g);
    const head = t.face ? toScreen(t.face, g) : { x: body.x + body.w * 0.3, y: body.y, w: body.w * 0.4, h: body.h * 0.15 };
    const anchor = { x: head.x + head.w / 2, y: head.y };
    const now = world.reproject(anchor.x, anchor.y, t.q);
    const dx = now.x - anchor.x, dy = now.y - anchor.y;
    let lab = game.labels.get(t.id);
    if (!lab) { lab = { x: now.x, y: now.y }; game.labels.set(t.id, lab); }
    lab.x += (now.x - lab.x) * 0.5;
    lab.y += (now.y - lab.y) * 0.5;
    const ox = lab.x - anchor.x, oy = lab.y - anchor.y;
    t.view = {
      body: { x: body.x + ox, y: body.y + oy, w: body.w, h: body.h },
      head: { x: head.x + ox, y: head.y + oy, w: head.w, h: head.h },
      label: { x: lab.x, y: lab.y }
    };
    const dir = world.dirAt(t.view.head.x + t.view.head.w / 2, t.view.head.y + t.view.head.h / 2);
    t.yaw = dir ? dir.yaw : null;
    t.pitch = dir ? dir.pitch : null;
    t.ignored = isIgnored(t);
  }
  for (const id of [...game.labels.keys()]) if (!seen.has(id)) game.labels.delete(id);
}

// --- "this is a screen/picture": the player taps a tag to ignore that spot (TV, poster…)
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
function isIgnored(t) {
  if (t.yaw === null || t.yaw === undefined || t.kind === "player") return false;
  return (game.ignoreZones || []).some(z => angDiff(z.yaw, t.yaw) < CONFIG.ignoreZoneDeg && Math.abs(z.pitch - t.pitch) < CONFIG.ignoreZoneDeg);
}

function tagAt(x, y) {
  return game.tracks.find(t => t.view && !t.ignored && t.kind === "npc" &&
    Math.abs(x - t.view.label.x) < 60 && y > t.view.label.y - 50 && y < t.view.label.y + 10);
}

$("game-canvas").addEventListener("click", e => {
  if (!game.running || !$("floor-calib").hidden) return;
  const r = $("game-canvas").getBoundingClientRect();
  const t = tagAt(e.clientX - r.left, e.clientY - r.top);
  if (!t || t.yaw === null) return;
  if (!confirm("לסמן את זה כמסך או תמונה (לא בן אדם)?\nהמשחק יתעלם מהמקום הזה עד סוף המשחק.")) return;
  (game.ignoreZones ||= []).push({ yaw: t.yaw, pitch: t.pitch });
  showFeedback("סומן כמסך: לא ייספר", "protected");
});

/** What is under the crosshair right now: {type: "player"|"npc"|"monster", ...} or null. */
function targetUnderCrosshair() {
  const g = geometry();
  const c = { x: g.dw / 2, y: g.dh / 2 };
  const t = (game.rotating ? [] : game.tracks)
    .filter(t => t.visible && t.view && !t.ignored && (t.kind === "player" || t.kind === "npc") && containsPoint(t.view.body, c))
    .sort((a, b) => Math.hypot(a.view.label.x - c.x, a.view.label.y - c.y) - Math.hypot(b.view.label.x - c.x, b.view.label.y - c.y))[0];
  if (t) {
    const h = t.view.head;
    return { type: t.kind, track: t, x: h.x + h.w / 2, y: h.y + h.h * 1.2 };
  }
  const m = world.monsterAt(c.x, c.y);
  if (m) return { type: "monster", monster: m, x: m.screen.cx, y: m.screen.cy };
  return null;
}

function renderLoop() {
  if (!game.running) return;
  const c = $("game-canvas");
  const ctx = c.getContext("2d");
  const g = geometry();
  const now = performance.now();
  ctx.clearRect(0, 0, g.dw, g.dh);

  updateViews(g);
  world.render(now, $("game-video"), game.tracks.filter(t => t.view).map(t => t.view.body));
  drawTags(ctx);
  drawEffects(ctx);

  if (timing.active) $("timing-marker").style.left = `${markerPos(now) * 100}%`;

  const target = targetUnderCrosshair();
  const key = target ? (target.track ? `${target.type}:${target.track.id}` : `m:${target.monster.id}`) : null;
  if (key && key !== game.lockKey) play("lock");
  game.lockKey = key;
  $("crosshair").classList.toggle("locked", !!target);

  requestAnimationFrame(renderLoop);
}

/** Small floating tag above each person's head (no boxes). */
function drawTags(ctx) {
  if (game.rotating) return;
  const now = Date.now();
  ctx.textAlign = "center";
  ctx.direction = "rtl";
  for (const t of game.tracks) {
    if (!t.view || t.ignored || (t.kind !== "player" && t.kind !== "npc")) continue;
    const isPlayer = t.kind === "player";
    const shielded = isPlayer && (game.protectUntil[t.playerId] || 0) > now;
    const dead = !isPlayer && npcAlreadyKilled(t, now);
    const color = shielded ? "#3c82ff" : isPlayer ? "#ff3b4f" : dead ? "#6b6b6b" : "#ffb020";
    let title;
    if (isPlayer) {
      const w = game.wounds[t.playerId];
      const wounded = w && now - w.lastHit < CONFIG.woundMemoryMs ? ` · ${w.count}/${CONFIG.hitsToKill}` : "";
      title = shielded ? `${t.name} · מוגן` : t.name + wounded;
    } else {
      title = dead ? "NPC · חוסל" : "NPC";
    }
    const { x, y } = t.view.label;
    const ty = Math.max(y - 14, 120);
    ctx.globalAlpha = t.visible ? 1 : 0.5;
    ctx.font = "bold 14px -apple-system, sans-serif";
    const w = ctx.measureText(title).width + 18, h = 24;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, ty - h, w, h, 12);
    ctx.moveTo(x - 6, ty); ctx.lineTo(x + 6, ty); ctx.lineTo(x, ty + 7);
    ctx.fill();
    ctx.fillStyle = isPlayer || shielded || dead ? "white" : "#1a1200";
    ctx.fillText(title, x, ty - 7);
  }
  ctx.globalAlpha = 1;
}

// --- shooting: first tap starts the timing bar, second tap fires

function markerPos(now) {
  const p = ((now - timing.start) / CONFIG.timingSweepMs) % 2;
  return p <= 1 ? p : 2 - p;
}

function endTiming() {
  timing.active = false;
  clearTimeout(timing.timer);
  $("timing").hidden = true;
  $("btn-fire").classList.remove("armed");
}

function onFire() {
  unlockAudio();
  if (!game.running) return;
  const now = performance.now();
  if (!timing.active) {
    if (now - game.lastAttempt < CONFIG.attemptCooldownMs) return;
    const width = CONFIG.timingZoneWidth;
    timing.zoneStart = rand(0.1, 0.9 - width);
    timing.zoneEnd = timing.zoneStart + width;
    timing.start = now - Math.random() * CONFIG.timingSweepMs; // start at a random point
    timing.active = true;
    const zone = $("timing-zone");
    zone.style.left = `${timing.zoneStart * 100}%`;
    zone.style.width = `${width * 100}%`;
    $("timing").hidden = false;
    $("btn-fire").classList.add("armed");
    play("charge");
    timing.timer = setTimeout(() => {
      if (!timing.active) return;
      endTiming();
      game.lastAttempt = performance.now();
      play("timingFail");
      showFeedback("איבדת את הרגע", "miss");
    }, CONFIG.timingTimeoutMs);
    return;
  }
  const pos = markerPos(now);
  endTiming();
  game.lastAttempt = now;
  play("shot");
  flash();
  if (pos >= timing.zoneStart && pos <= timing.zoneEnd) resolveShot();
  else {
    play("timingFail");
    showFeedback("פספוס תזמון", "miss");
  }
}
$("btn-fire").onclick = onFire;

function flash() {
  const el = $("game-flash");
  el.classList.remove("on");
  void el.offsetWidth;
  el.classList.add("on");
}

function addPoints(n, x, y) {
  game.points += n;
  updateHud();
  floatText(x, y, `+${n}`);
}

function resolveShot() {
  const target = targetUnderCrosshair();
  const now = Date.now();
  if (!target) { play("miss"); showFeedback("החטאה", "miss"); return; }

  if (target.type === "player") {
    const t = target.track;
    const victim = game.candidates.find(c => c.id === t.playerId);
    if ((game.protectUntil[t.playerId] || 0) > now) { play("protected"); showFeedback(`${t.name} מוגן`, "protected"); return; }
    const w = game.wounds[t.playerId];
    if (w && now - w.lastHit < CONFIG.sameTargetCooldownMs) {
      play("cooldown");
      showFeedback(`המתן ${Math.ceil((CONFIG.sameTargetCooldownMs - (now - w.lastHit)) / 1000)} שניות`, "protected");
      return;
    }
    const count = w && now - w.lastHit < CONFIG.woundMemoryMs ? w.count + 1 : 1;
    if (count >= CONFIG.hitsToKill) {
      delete game.wounds[t.playerId];
      game.protectUntil[t.playerId] = now + CONFIG.killProtectMs;
      play("kill");
      splatter(target.x, target.y, { size: 1.4, count: 40 });
      addPoints(CONFIG.points.playerKill, target.x, target.y - 40);
      say(`${CONFIG.points.playerKill} points collected`);
      showFeedback(`חיסלת את ${t.name}!`, "hit");
      if (victim) fb.recordEvent(state.me, "player-kill", CONFIG.points.playerKill, victim).catch(e => console.warn(e));
    } else {
      game.wounds[t.playerId] = { count, lastHit: now };
      play("wound");
      splatter(target.x, target.y, { size: 0.8, count: 18 });
      say("Hit! One more.");
      showFeedback(`פגעת ב${t.name}! עוד ${CONFIG.hitsToKill - count}`, "hit");
      if (victim) fb.recordEvent(state.me, "player-wound", 0, victim).catch(e => console.warn(e));
    }
    return;
  }

  if (target.type === "npc") {
    const t = target.track;
    if (npcAlreadyKilled(t, now)) { play("protected"); showFeedback("כבר חוסל, חפש מישהו אחר", "protected"); return; }
    game.npcKills.push({ trackId: t.id, emb: t.embedding, yaw: t.yaw ?? null, at: now });
    play("npcHit");
    setTimeout(() => play("coin"), 250);
    splatter(target.x, target.y, { size: 0.9, count: 22 });
    addPoints(CONFIG.points.npc, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("NPC חוסל!", "hit");
    fb.recordEvent(state.me, "npc", CONFIG.points.npc).catch(e => console.warn(e));
    return;
  }

  // monster
  const res = world.damage(target.monster, performance.now());
  if (res.killed) {
    play("monsterDie", res.pan);
    setTimeout(() => play("coin"), 300);
    splatter(target.x, target.y, { color: "#5bd32a", size: 1.2, count: 34 });
    addPoints(CONFIG.points.monster, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("מפלצת חוסלה!", "hit");
    fb.recordEvent(state.me, "monster", CONFIG.points.monster).catch(e => console.warn(e));
  } else {
    play("monsterHit", res.pan);
    splatter(target.x, target.y, { color: "#5bd32a", size: 0.6, count: 14 });
    showFeedback("פגעת! עוד פגיעה", "hit");
  }
}

function showFeedback(text, kind) {
  const el = $("game-feedback");
  el.textContent = text;
  el.className = `feedback ${kind}`;
  el.hidden = false;
  clearTimeout(game.feedbackTimer);
  game.feedbackTimer = setTimeout(() => { el.hidden = true; }, 1400);
}

// ---------------------------------------------------------------- incoming hits (victim)

function onHit(hit) {
  if (state.pendingHits.some(h => h.id === hit.id)) return;
  state.pendingHits.push(hit);
  const killed = hit.kind === "player-kill";
  play(killed ? "dead" : "hurt");
  if (state.screen === "game") {
    const el = $("hurt-layer");
    el.classList.remove("on");
    void el.offsetWidth;
    el.classList.add("on");
  }
  renderHitModal();
}

function renderHitModal() {
  const h = state.pendingHits[0];
  $("hit-modal").hidden = !h;
  if (!h) return;
  if (h.kind === "player-wound") {
    $("hit-title").textContent = "נפגעת!";
    $("hit-text").textContent = `${h.shooterName} פגע בך. עוד פגיעה אחת ואתה בחוץ. תתחבא או תסתיר את הפנים!`;
  } else {
    $("hit-title").textContent = "חוסלת!";
    $("hit-text").textContent = `${h.shooterName} חיסל אותך.`;
  }
}

$("btn-hit-ok").onclick = () => {
  const h = state.pendingHits.shift();
  if (h) fb.markHitSeen(h.id).catch(e => console.warn(e));
  renderHitModal();
  if (state.screen === "home") refreshStats();
};

boot();
