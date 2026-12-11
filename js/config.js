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
// 2) Game tuning. Face distance: 0 = identical. The same person is
//    usually below ~0.5, different people usually above ~0.6.
//    Calibrate with the numbers shown in the game (see README).
// =====================================================================
export const CONFIG = {
  // --- recognition ---
  matchDistance: 0.55,        // identify when the MEDIAN of the last frames is at/below this
  strongMatchDistance: 0.45,  // ...or immediately when a single frame is this close
  voteFrames: 5,              // how many recent frames are used for the median
  ambiguityMargin: 0.04,      // two players this close in distance = "not sure", no identification
  minFacePx: 36,              // smaller faces (in camera pixels) are "too far" to identify
  updateDistance: 0.42,       // a selfie may update YOUR signature only if this close
  assistMaxDistance: 0.75,    // friend-assisted photos must be at least this similar to you

  // --- detection ---
  enrollDetectorInputSize: 320,
  gameDetectorInputSize: 416, // larger = finds smaller/farther faces, a bit slower

  // --- enrollment ---
  poseStepTimeoutMs: 7000,    // if a pose isn't detected in time, accept any good sample
  assistSamples: 8,
  maxAssistedSamples: 16,
  refreshSamples: 3,
  maxRecentSamples: 10,
  faceCheckIntervalMs: 10 * 60 * 1000,
  faceCheckTimeoutMs: 12000,

  // --- game ---
  nearbyRadiusMeters: 100,
  candidateRefreshMs: 15000,
  identityMemoryMs: 2000,
  shotCooldownMs: 800,
  protectMs: 10000,           // after you hit someone, you can't hit them again for 10 s

  // --- location ---
  locationUploadMinMs: 30000,
  locationUploadMinMeters: 5
};
