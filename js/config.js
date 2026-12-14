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
export const VERSION = 12;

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
  npcMinFrames: 2,         // a person must be seen in this many frames before being tagged NPC
  personMinScore: 0.35,    // YOLO confidence needed to count a person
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
  hitsToKill: 2,              // a registered player must be hit twice
  sameTargetCooldownMs: 5000, // between hits on the same player (time to defend/hide)
  woundMemoryMs: 120000,      // a first hit is forgotten after 2 minutes
  killProtectMs: 30000,       // after a kill, that player can't be hit again by you for 30 s
  npcKillMemoryMs: 90000,     // the same NPC can't give points again for 90 s
  npcSameSim: 0.45,
  npcSameDirectionDeg: 6,     // an NPC killed in (almost) the same direction counts as the same one
  ignoreZoneDeg: 7,           // spots the player marked as a screen/picture are ignored in this radius

  // --- shooting: timing bar ---
  timingZoneWidth: 0.10,   // green part of the bar (0.10 = 10%)
  timingSweepMs: 800,      // time for the marker to cross the bar once
  timingTimeoutMs: 2600,
  attemptCooldownMs: 400,

  // --- AR world ---
  cameraVfovDeg: 68,          // iPhone main camera, portrait video
  defaultCameraHeight: 1.35,  // meters above the floor until the player calibrates
  standingHeight: 1.45,
  sittingHeight: 1.0,
  videoLatencyMs: 50,         // camera preview delay; the 3D world is delayed to match
  fastTurnDegPerSec: 70,      // pause face scanning while the phone turns faster than this
  // --- finger-gun aiming (MediaPipe Hands)
  handModelComplexity: 1,   // 0 = faster/less accurate, 1 = full model
  handFps: 15,
  handIndexMin: 1.05,       // index tip this much farther from the wrist than its middle joint = straight
  handCurledMax: 0.95,      // other fingers below this = curled
  thumbUp: 0.5,             // 3D thumb-tip → index middle joint, ÷ hand size: above = thumb up (armed)
  thumbDown: 0.44,          // below = folded
  thumbDeep: 0.36,          // this deep fires at once (no 2nd frame needed)
  handStillSpeed: 2.2,      // hand moving faster than this (hand sizes / s) can't fire
  thumbDropRatio: 0.78,     // ...and at least 22% lower than where the thumb was when armed
  handShotCooldownMs: 700,
  aimBackMs: 180,           // shoot where you aimed this long before the thumb moved
  aimSmoothing: 0.55,       // 1 = raw hand, lower = steadier aim
  handLockHoldMs: 250,      // keep the locked target this long when the aim slips off it
  handLostMs: 1200,         // no hand for this long → crosshair + fire button come back
  recoilDeg: 9,
  recoilMs: 320,
  // --- monsters fight back
  monsterFirstShotMs: [6000, 9000],
  monsterShotMs: [10000, 16000],    // time between shots of one monster
  monsterChargeMs: 850,             // the monster glows before it shoots (time to react)
  monsterSightDeg: 55,              // only monsters you are looking at shoot
  orbSpeed: 2.4,                    // m/s: about 1.5 s to reach you, you can shoot it down
  orbMissChance: 0.72,              // about 1 shot in 3-4 hits you
  maxOrbs: 2,
  monsterPeekSideChance: 0.3,       // peek out at the side of the cover instead of over it
  hideFraction: 0.6,                // this much of a monster stays behind the furniture
  nearFurnitureMeters: 2.2,         // furniture closer than this hides every virtual thing behind it
  personMaskMaxAgeMs: 700,          // people move: only a fresh outline covers virtual things
  monsterMinDist: 2.6,              // meters: monsters behind close furniture stand a bit further back
  minCoverAngle: 0.08,              // furniture smaller than this on screen (radians) is not a hiding place
  maskMaxAgeMs: 4000,               // furniture outline older than this: the monster stays out of sight
  firstMonsterWaitMs: 8000,         // at the start, wait this long for real furniture before using props
  furnitureMinScore: 0.4,
  playerHp: 4,                      // monster hit = 1, player hit = 2
  playerHitDamage: 2,
  regenMs: 30000,                   // +1 health after this long without damage
  deadMs: 30000,                    // after dying: can't shoot and can't be hit
  stealPoints: 5,
  lootRadiusMeters: 200,
  lootMaxAgeMs: 6 * 3600000,
  lootRefreshMs: 20000,
  monsterMax: 1,            // one monster at a time
  monsterGrantMs: 300000,   // the next one comes 5 minutes after the last one died
  stepBonusMs: 1500,        // each step while walking brings the next one 1.5 s sooner
  worldClusters: 6,          // small groups of props around the player (not everywhere)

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
