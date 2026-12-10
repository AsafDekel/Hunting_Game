// =====================================================================
// 1) Paste your Firebase web config here (Firebase console → Project
//    settings → Your apps → Web app → "SDK setup and configuration" → Config).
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
// 2) Game tuning. Face distances: 0 = identical; the same person is
//    usually below ~0.5, different people usually above ~0.6.
//    Calibrate with the numbers shown in the game (see README).
// =====================================================================
export const CONFIG = {
  matchDistance: 0.5,        // a face at or below this distance = known player
  updateDistance: 0.42,      // stricter: needed before a selfie may update YOUR signature

  nearbyRadiusMeters: 100,   // GPS radius for "nearby" players
  candidateRefreshMs: 15000, // how often the game reloads nearby players

  identityMemoryMs: 2000,    // keep a player's identity this long after the face turns away
  shotCooldownMs: 800,

  enrollSamples: 5,
  refreshSamples: 3,
  maxRecentSamples: 10,
  faceCheckIntervalMs: 10 * 60 * 1000, // automatic face check at most every 10 minutes
  faceCheckTimeoutMs: 12000,

  locationUploadMinMs: 30000,
  locationUploadMinMeters: 5,

  detectorInputSize: 320     // 224 = faster, 416 = detects smaller/farther faces
};
