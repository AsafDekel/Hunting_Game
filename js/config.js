// =====================================================================
// 1) Firebase web config (Firebase console → Project settings → Your apps).
//    These values are not secret; security comes from firestore.rules.
// =====================================================================
export const firebaseConfig = {
  apiKey: "AIzaSyBooyVO8XK5-cbaLEsXHeAWE_T58dZJ0IY",
  authDomain: "hunting-game-132c0.firebaseapp.com",
  projectId: "hunting-game-132c0",
  storageBucket: "hunting-game-132c0.firebasestorage.app",
  messagingSenderId: "7880869879",
  appId: "1:7880869879:web:8d152c072b524f207bd0f2"
};

// =====================================================================
// 2) Tuning.
//    Face similarity (ArcFace cosine): 1 = identical. In tests the same person in
//    different photos scored 0.51–0.89, different people at most 0.16.
// =====================================================================
// Shown on the home screen. Bump on every release players can notice (see CLAUDE.md).
export const VERSION = 27;

export const CONFIG = {
  // --- recognition ---
  signatureModel: "arcface-w600k-mbf-v2", // changing the model forces everyone to re-register
  matchSim: 0.40,          // minimum median similarity to identify a player
  impostorGap: 0.15,       // a player's threshold is raised to (closest other player + this)
  maxPlayerThreshold: 0.60,
  selfDuplicateSim: 0.5,   // other accounts this similar to YOUR face are treated as you (duplicate accounts)
  minMarginSim: 0.10,      // best player must beat the second best by this much
  uncertainBand: 0.10,     // just below a threshold = "scanning", not NPC (avoids tagging a player as NPC)
  voteFrames: 5,           // good-quality frames used for the median
  voteMin: 3,              // good frames needed before any tag (player or NPC)
  trackMemoryMs: 1500,     // keep a person's tag this long when they briefly disappear
  npcMinFrames: 3,         // a person must be seen in this many frames before being tagged NPC
  yoloTryWebGPU: true,     // person detection on the phone's graphics chip (owner's iPhone: 0.12 s vs 0.32 s a frame)
  personMinScore: 0.45,    // YOLO confidence needed to count a person
  screenMinScore: 0.3,     // YOLO confidence needed to count a TV / laptop / phone
  screenOverlap: 0.6,      // a face/person this much inside a TV/laptop/phone box is ignored
  minRealScore: 0.35,      // anti-spoof: faces without a detected body must look real
  ageGate: true,           // reject a match when the estimated age is far off (child vs grandparent)
  maxAgeDiffYears: 15,
  maxAgeDiffRatio: 0.35,

  // --- face quality gate: only these faces can be tagged ---
  minFacePx: 56,           // face width in camera pixels
  minDetScore: 0.6,
  maxYawDeg: 30,
  maxPitchDeg: 25,
  maxEmbedPerFrame: 3,

  // --- registration ---
  minSharpness: 40,        // below = motion blur ("move slower")
  minBrightness: 70,       // below = too dark
  maxBrightness: 235,
  enrollSectors: 12,       // directions around the ring
  enrollSectorsNeeded: 9,
  enrollCenterSamples: 3,
  enrollFarSamples: 2,
  assistBands: [           // friend photos at three distances (meters)
    { key: "near", label: "קרוב", min: 0.6, max: 1.6, count: 3 },
    { key: "mid",  label: "בינוני", min: 1.6, max: 2.6, count: 3 },
    { key: "far",  label: "רחוק", min: 2.6, max: 4.5, count: 2 }
  ],
  assistSamples: 8,        // friend photos (mandatory)
  assistMinSim: 0.35,      // a friend photo must resemble your selfies at least this much
  maxAssistedSamples: 12,
  refreshSamples: 3,
  updateSim: 0.50,         // automatic face check adds a selfie only if this similar
  maxRecentSamples: 8,
  faceCheckIntervalMs: 10 * 60 * 1000,
  faceCheckTimeoutMs: 12000,

  // --- scoring ---
  points: { playerKill: 25, npc: 1, monster: 1 },
  sameTargetCooldownMs: 5000, // between hits on the same player (time to defend/hide)
  woundMemoryMs: 120000,      // a first hit is forgotten after 2 minutes
  killProtectMs: 30000,       // after a kill, that player can't be hit again by you for 30 s
  npcKillMemoryMs: 90000,     // the same NPC can't give points again for 90 s
  npcSameSim: 0.45,
  npcSameDirectionDeg: 6,     // an NPC killed in (almost) the same direction counts as the same one
  ignoreZoneDeg: 7,           // spots the player marked as a screen/picture are ignored in this radius

  attemptCooldownMs: 500,  // minimum time between two shots
  // shooting (press to charge, slide to aim, lift to fire): see "shot" below
  // --- levels, health, mana, spells (docs/03-game-design.md §5–6)
  hp: { base: 4, everyLevels: 2, max: 10 },        // max health = base + 1 every 2 levels, up to max
  xp: {
    base: 15, exponent: 1.7, step: 5,             // XP to next level = step × round(base × L^exponent / step)
    maxLevel: 30,
    sameVictimPerDay: 3,                          // only this many kills of the same player a day give XP
    award: { monster: 10, lootMonster: 15, npc: 4, playerWound: 5, playerKill: 30, orb: 1 },
    saveEveryMs: 10000                            // XP is written to the server at most this often
  },
  mana: { base: 10, perLevel: 2, max: 40, regenMs: 5000 }, // 0 at level 1; +1 mana every regenMs, also while closed
  spells: {
    invulnerable: { level: 2, cost: 10, durationMs: 6000, cooldownMs: 45000 }
  },
  playersDebounceMs: 500,                          // the live player list is rebuilt at most this often
  // --- the laser shot's look (js/render/laser.js); the hit is judged when the beam reaches full strength
  laser: { widthMin: 8, widthMax: 30, farWidth: 0.4, flareMs: 60, holdMs: 160, fadeMs: 280 }, // width (px) at the muzzle grows with power; the far end is farWidth × that
  // --- dark mode (docs/03-game-design.md §7): display only, the models always read the clean camera frames
  dark: {
    level: 0.8,              // strength of the dark layer (0 = off). Mid-grey 61% darker (v16: 50%), lamps stay bright (owner: "a little darker", 14 Dec)
    burnColor: [132, 145, 186], // colour-burn colour (r, g, b): lower = darker; blue is burned less = a cold night tint
    adaptRef: 0.35, adaptMin: 0.4, // a room darker than adaptRef (camera brightness 0..1) gets less, down to adaptMin × level
    torchRadius: 0.34,       // flashlight radius, fraction of the screen height
    torchSoft: 0.5,          // the outer half of the radius fades out
    torchCenter: 0.3,        // darkness inside the flashlight, as a fraction of the darkness outside
    torchFollow: 0.35,       // while aiming, the flashlight moves this part of the way toward the marker
    ease: 0.2,               // flashlight movement smoothing per frame
    flicker: true, flickerEveryMs: [8000, 20000], flickerDipMs: 120, flickerAdd: 0.12, // two short dips now and then
    worldLight: 0.55,        // virtual world lights × this (monsters live in the same darkness)
    gunLight: 0.7,           // the pistol's light × this
    spot: { intensity: 2.5, distance: 9, penumbra: 0.6 }, // the flashlight also lights virtual things
    shadowOpacity: 0.5       // contact shadows × this (black blobs in the dark otherwise)
  },
  shot: {
    chargeMs: 900,          // holding still this long = full power
    // "the finger really moved" (v22): it got lockPx away from where it was lockWindowMs ago. The jitter of a pressing
    // thumb is a few px; before v22 any 14 px of drift ended the charge and full power was hard to reach.
    lockPx: 30, lockWindowMs: 250,
    startPx: 8,             // the move began when the finger got this far; the power is the charge at that moment
    minPower: 0.15,         // lifting below this power fires nothing
    overheatMs: 2500,       // holding without sliding this long cancels the shot...
    overheatLockMs: 600,    // ...and blocks the next one this long
    // aim (v22, owner 15 Dec): the finger draws the line (any length, may curve). When it stops, light fills the whole
    // line up to a red dot at its end. Lifting on the dot = the shot lands there; otherwise it goes wild.
    pointStepPx: 4,         // a new point of the line every this many px
    settlePx: 8, settleMs: 220, // the finger stayed within settlePx for settleMs: the line is finished
    maxEventLagMs: 400,     // a touch event delivered up to this late is judged by the time it really happened
    drawMaxMs: 4000,        // a line cannot be drawn for longer than this
    fillSlowMs: 1100,       // time for the light to fill the line at the weakest power...
    fillFastMs: 500,        // ...and at full power (stronger = faster = harder)
    wildMinTurnDeg: 35,     // a wild shot leaves at least this far from the intended direction
    shortBelow: 0.25,       // below this power a wild shot dies on the way...
    shortPart: 0.45,        // ...after this part of the distance to the screen's edge
    missPerDark: 2.5,       // miss chance = 2.5 × the part of the line still dark when the finger lifts (v23, owner 15 Dec)
    fullPowerHp: 2.5,       // health points a full-power hit takes (a quarter of a top player's 10); weaker = proportionally less
    perfectFrom: 0.95,      // a "perfect" shot: bigger effect, same damage
    cancelZone: 0.08,       // sliding into the bottom 8% of the screen and lifting = cancel
    tagTapMs: 200           // a quick tap on an NPC tag opens "is this a screen?" instead of shooting
  },

  // --- AR world ---
  cameraVfovDeg: 68,          // iPhone main camera, portrait video
  defaultCameraHeight: 1.35,  // meters above the floor until the player calibrates
  standingHeight: 1.45,
  sittingHeight: 1.0,
  videoLatencyMs: 50,         // camera preview delay; the 3D world is delayed to match
  fastTurnDegPerSec: 70,      // pause face scanning while the phone turns faster than this
  // --- monsters fight back
  monsterFirstShotMs: [6000, 9000],
  monsterShotMs: [10000, 16000],    // time between shots of one monster
  monsterChargeMs: 850,             // the monster glows before it shoots (time to react)
  monsterSightDeg: 55,              // only monsters you are looking at shoot
  orbSpeed: 2.4,                    // m/s: about 1.5 s to reach you, you can shoot it down
  orbMissChance: 0.72,              // about 1 shot in 3-4 hits you
  maxOrbs: 2,
  monsterMinDist: 2.6,              // meters: monsters behind close furniture stand a bit further back
  furnitureMinScore: 0.4,           // YOLO confidence for furniture (and its silhouette)
  // --- the real room (scene model): see docs/wp/WP1 and WP2
  scene: {
    anchorMinScore: 0.4,      // furniture detections below this are ignored
    anchorMatchRad: 0.16,     // same label within this angle (radians) = the same piece of furniture
    maxAnchors: 12,
    onScreenGraceMs: 4000,    // furniture on screen but not re-detected for this long is not trusted (its monster hides)
    dropAfterMs: 20000,       // ...and is forgotten after this long
    spotLostMs: 3000,         // a monster whose hiding place is not trusted for this long leaves (and is placed again)
    personMaxAgeMs: 700,      // people move: only a fresh outline hides virtual things
    personDefaultDist: 2.0    // meters, when a person's feet are not visible
  },
  spot: {
    anchorMinCount: 2,        // furniture must be detected at least this many times before something hides there
    anchorMinIou: 0.5,        // ...and its last two outlines must agree this much
    minConfidence: 0.5,       // below this score nothing is placed
    searchMeters: 2.0,        // how far behind the furniture to look for a standing point
    searchStep: 0.25,
    minEdgeElevationDeg: -25, // an edge seen more steeply from above is a surface, not something to hide behind
    underMaxHeight: 0.6,      // only small monsters go under a table
    openMinDist: 1.5, openMaxDist: 4.5,
    openSpacingRad: 0.35,     // things on open floor keep this angle apart
    leanFraction: 0.5,        // a monster at a side edge leans out by this part of its width to shoot
    overLift: 0.06,           // ...one behind a top edge rises by this many meters to shoot
    roomBehind: 0.2,          // meters of free space needed behind a monster (when depth is known)
    depthInFrontMargin: 0.25, depthInFrontMax: 0.15, // visible part: at most 15% may have a real surface in front
    minOnScreen: 0.6,         // a place is judged only while at least 60% of the thing would be on screen
    hidden: { over: [0.3, 0.75], side: [0.3, 0.7], under: [0.15, 0.6], open: [0, 0.08], beside: [0, 0.05], away: [0, 0.12] }, // allowed hidden share per pose
    blockedMax: 0.08,         // at most this share of a thing may be covered by something other than its own cover
    awayMinDeg: 70, awayMinDist: 1.8, awayMaxDist: 3.5, // a monster out of view: this far around and away (v26)
    besideGap: 0.12,        // meters between a furniture edge and a monster standing next to it (v20: monsters stand whole)
    structureMin: 0.8,        // the hidden part must be a clean block at the bottom (over) or one side (side)
    allowWithoutDepth: { over: true, side: true, under: false, open: false, beside: true, away: true },
    noDepthFactor: 0.85       // confidence penalty when no depth scan confirms the place
  },
  scan: {
    maxScans: 8,
    enabled: true,            // depth scans (Depth Anything V2 Small in a worker)
    tryWebGPU: false,         // iPhone probe 14 Dec: depth on WASM 1.1 s, on WebGPU 1.9 s and more memory
    crashLimit: 1,            // after this many game sessions that ended in a crash, depth is switched off on this phone
    minIntervalMs: 2000,      // at most one scan every 2 s
    steadyMs: 400,            // ...taken only when the phone has been steady this long
    steadyDegPerSec: 12,
    newDirectionDeg: 25,      // ...and looks at least this far from every scan newer than freshMs
    freshMs: 20000,
    disableAboveMs: 6000,     // if a scan takes longer than this on the phone, depth is switched off
    // floor fit (js/scene/depth-fit.js)
    fitStep: 3, minDownY: 0.15, minCandidates: 300,
    ransacIters: 200, inlierTol: 0.05, minInlierShare: 0.25,
    maxScaleError: 0.25,      // a scan whose furniture distances disagree more than this with the floor-contact estimate is dropped
    requireFurnitureCheck: false, // true = scans with no furniture in view to compare against are dropped too
    bottomFloorShare: 0.3,    // the floor must show in the bottom part of the frame (else a table top could pass as floor)
    minDepth: 0.3, maxDepth: 12
  },
  walk: { steps: 2, windowMs: 3000 }, // this many steps within this time = the player moved: the scene starts over
  regenMs: 30000,                   // +1 health after this long without damage
  deadMs: 30000,                    // after dying: can't shoot and can't be hit
  stealPoints: 5,
  lootRadiusMeters: 200,
  lootMaxAgeMs: 6 * 3600000,
  lootRefreshMs: 20000,
  monsterHpPerUnit: 1.5,    // monster health = its size class (1 or 2) × this: a full-power hit (2.5) kills a small one
  monsterAwayChance: 0.6,   // share of monsters that start out of the camera's view, to be searched for (v26)
  monsterHintAfterMs: 25000, // a monster not found for this long gets a small arrow at the screen edge
  monsterMax: 1,            // one monster at a time
  monsterGrantMs: 60000,    // the next one comes 1 minute after the last one died (v20; was 5 minutes)
  stepBonusMs: 1500,        // each step while walking brings the next one 1.5 s sooner

  // --- game / location ---
  nearbyRadiusMeters: 100,
  candidateRefreshMs: 20000,
  locationUploadMinMs: 30000,
  locationUploadMinMeters: 5
};

// =====================================================================
// 3) Test mode: only on the developer's own computer (localhost + ?test=1).
//    Lets automated tests change numbers without editing this file.
// =====================================================================
export function isTestMode(loc) {
  return !!loc && ["localhost", "127.0.0.1"].includes(loc.hostname) && new URLSearchParams(loc.search).has("test");
}
export const TEST_MODE = typeof location !== "undefined" && isTestMode(location);

export function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) deepMerge(target[k], v);
    else target[k] = v;
  }
  return target;
}

if (TEST_MODE && typeof localStorage !== "undefined") {
  try { deepMerge(CONFIG, JSON.parse(localStorage.getItem("facetag:configOverride") || "{}")); } catch (e) { console.warn("config override", e); }
}
