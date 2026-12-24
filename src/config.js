// Central configuration — all timings, thresholds, flags, and reaction tuning live here.

export const FEATURES = {
  loadExtraClips: false,        // load Dodging, Goalkeeper Catch, Kick, Swing, Aim, Look Over Shoulder, Standing Up
  enableTurn180: true,          // play Running Turn 180.fbx when running into a side or corner
  enableChangeDirection: true,  // play Change Direction.fbx on sharp reversal while running
  enableTired: true,            // play Running Tired.fbx when cursor stays far away
  enableDrunkRun: true,         // play Drunk Running Left Turn.fbx after 5s continuous running
  enableFight: true,            // play Jab Cross.fbx when cursor stays still near him
  enableFaceHit: true,          // play Zombie Reaction Hit.fbx when shaking cursor near head
  enableIdleLaugh: true,        // play Laughing.fbx after 3s idle
  enableClickCatch: false,      // single click -> run to spot, then Goalkeeper Catch
  enableDoubleClickKick: false, // double click -> run short, face spot, then Drop Kick
  enableHoldSwing: false,       // left mouse held -> Swinging
  enableRightClickAim: false,   // right click -> stop & Rifle Aiming Idle
  enableDodge: false,           // fast cursor rush -> Dodging
  enableLookOverShoulder: false,// cursor above/behind -> Look Over Shoulder
  enableIdleCrumble: false      // disabled — replaced by Idle Laughing.fbx
};

export const STAGE = {
  heightFraction: 0.30,   // character height as fraction of visible viewport height
  maxWidthFraction: 0.58, // portrait safeguard so character stays framed with running room
  introDurationSec: 8.0,  // scattered-screen particle gather duration
  cameraFovDeg: 40,
  cameraZ: 6.2,
  bgHex: 0x05060a
};

export const PERFORMANCE = {
  desktopMaxDpr: 2.0,
  mobileMaxDpr: 1.5,
  weakMaxDpr: 1.25,
  minDynamicDpr: 1.0,
  weakDrawScale: 0.72,      // applied only on weaker GPUs / low-memory devices
  lowFpsThreshold: 26,      // step down resolution/draw range if sustained below this
  lowFpsWindowSec: 3.0,     // seconds of sustained low FPS before adapting down
  minDrawScale: 0.55        // floor for adaptive runtime draw scaling (keeps silhouette clear)
};

export const TRANSITIONS = {
  idleToRun: 0.25,
  runToIdle: 0.35,
  runToTurn: 0.12,
  turnToRun: 0.15,
  changeDir: 0.15,
  default: 0.25
};

export const EDGE_MARGIN = {
  x: 0.62,           // wider fraction of charHeight kept clear on left/right edges
  y: 0.68,           // wider fraction of charHeight kept clear on top/bottom edges
  turnBuffer: 0.18,  // inward distance past edge to leave margin and re-arm turn180
  returnDist: 1.2,   // fraction of charHeight to run back after 180 turn before following cursor
  turnCrossfade: 0.12
};

export const FOLLOW = {
  stopPx: 10,              // stop when chest is within this many screen pixels of cursor
  startPx: 30,             // start running again beyond this many screen pixels
  slowDownRadiusPx: 110,   // smooth arrival deceleration distance (screen pixels)
  accelNear: 12.0,         // braking/acceleration rate near cursor
  accelFar: 13.5,          // acceleration rate while travelling (~98% full speed in 0.3s)
  speedSlope: 4.5,         // arrival speed slope (world units/s per world unit)
  maxSpeedMult: 3.64,      // ~40% faster run speed multiplier of charHeight (2.6 * 1.4)
  turnSpeed: 22.0,         // crisp yaw turning so he heads straight toward the target without wide curves
  chestOffsetFallback: 0.24 // fallback normalized Spine2 height offset if bone missing
};

export const CHANGE_DIRECTION = {
  angleDeg: 135,            // trigger when angle between move dir and cursor dir exceeds this (deg)
  windowSec: 0.25,          // direction change window (seconds)
  minSpeedMult: 0.45,       // minimum current speed as fraction of maxRunSpeed to trigger
  minDistPx: 90,            // minimum cursor distance from chest (screen pixels) to trigger
  cooldownSec: 1.0,         // cooldown between change-direction plays (seconds)
  startTime: 0.65,          // trimmed start: plant entering the cut (seconds)
  endTime: 1.35,            // trimmed end: push-off out of the cut (seconds)
  timeScale: 1.4,           // (1.35 - 0.65) / 1.4 = 0.50s total plant & push-off
  rotateDurSec: 0.35,       // ease parent group rotation to new direction over 0.35s
  decelSec: 0.16,           // slow to near zero at the start before pushing off
  crossfade: 0.14,          // smooth crossfade into/out of Running.fbx (seconds)
  runMatchTime: 0.12,       // Running.fbx start frame matching leading left foot pose
  minExitRunTimeScale: 0.7, // minimum Running timeScale when exiting changeDir
  lookFadeInSec: 0.4        // fade head/chest tracking weight back in after changeDir
};

export const TIRED = {
  enterWidthFrac: 0.50,  // enter tired when cursor distance exceeds 50% of screen width
  exitWidthFrac: 0.30,   // return to run when cursor distance drops below 30% of screen width
  enterDelaySec: 0.5,    // must stay beyond enterWidthFrac for > 0.5s
  speedMult: 0.5,        // tired movement speed as fraction of maxRunSpeed
  speedEaseRate: 6.0,    // smooth easing rate between run and tired speeds
  crossfade: 0.35,       // crossfade duration into/out of tired state (seconds)
  minTimeScale: 0.55,
  maxTimeScale: 1.5
};

export const DRUNK = {
  delaySec: 5.0,        // accumulated running time before switching to drunk run (seconds)
  idleResetSec: 1.0,    // continuous idle time required to reset runTime back to 0 (seconds)
  speedMult: 0.70,      // drunk movement speed as fraction of maxRunSpeed
  weaveAmp: 0.36,       // side-to-side weave amplitude relative to forward travel
  weaveFreqHz: 1.15,    // weave oscillation frequency (Hz)
  crossfade: 0.4,       // crossfade duration into/out of drunk run (seconds)
  minTimeScale: 0.55,
  maxTimeScale: 2.2
};

export const DRUNK_TURN = {
  angleDeg: 60,         // target direction change threshold while drunk (deg)
  cooldownSec: 0.6,     // cooldown between drunk turns (seconds)
  crossfade: 0.25       // crossfade duration into/out of drunk turn (seconds)
};

export const FIGHT = {
  enterPx: 60,            // cursor must be within ~60px of his body to start fighting
  exitPx: 90,             // stop fighting beyond ~90px from his body (prevents flicker)
  settleDelaySec: 0.5,    // cursor must stay still for 0.5s after moving near him while idle
  stillMovePx: 8,         // movement above this counts as moving (stops fight / resets settle timer)
  crossfade: 0.2,         // crossfade into/out of fight state (seconds)
  cycleCrossfade: 0.25,   // crossfade between Jab Cross.fbx and Fist Fight A.fbx (seconds)
  upperPitchMaxDeg: 22,   // max upper-body tilt up/down toward cursor height
  upperPitchRate: 9.0     // smooth damping rate for upper-body tilt
};

export const FACE_HIT = {
  radiusPx: 80,           // cursor must be within 80px of live mixamorig Head screen position
  shakeCount: 3,          // left-right direction changes required to trigger
  windowSec: 0.8,         // time window for accumulating direction changes (seconds)
  cooldownSec: 2.0,       // cooldown after the reaction finishes (seconds)
  crossfade: 0.15,        // crossfade into/out of Zombie Reaction Hit.fbx (seconds)
  lookFadeInSec: 0.4,     // fade head/chest tracking weight back in afterwards (seconds)
  turnTowardMaxDeg: 25    // turn slightly toward the cursor on hit
};

export const IDLE_CYCLE = {
  idle1DurSec: 1.5,     // duration of first idle (Idle.fbx) before look-around (seconds)
  idle2DurSec: 2.0,     // duration of look-around idle (Idle 2.fbx) before laugh (seconds)
  idle2StartTime: 0.70, // trimmed start of short look to each side in Idle 2.fbx (seconds)
  idle2EndTime: 3.30,   // trimmed end returning to forward pose in Idle 2.fbx (seconds)
  idle2TimeScale: 1.3,  // (3.30 - 0.70) / 1.3 = 2.00s look-around
  crossfade: 0.3        // crossfade between idle clips and into laugh (seconds)
};

export const IDLE_LAUGH = {
  delaySec: 3.0,        // kept for reference; laugh triggers after both idles complete once
  crossfade: 0.3,       // crossfade duration into and out of Laughing.fbx (seconds)
  lookFadeInSec: 0.4    // fade head/chest tracking weight back in afterwards
};

export const PROCEDURAL = {
  chestLookShare: 0.36,       // fraction of cursor gaze shared by chest (Spine1 + Spine2)
  chestMaxYawDeg: 20,
  chestMaxPitchDeg: 10,
  chestMaxRateDegPerSec: 110, // max chest tracking angular speed (deg/s)
  headMaxYawDeg: 48,
  headMaxPitchDeg: 26,
  headMaxRateDegPerSec: 180,  // max head tracking angular speed (deg/s)
  headLookDepthFrac: 1.45,    // virtual forward Z depth when facing camera
  headNeckShare: 0.40,
  headHeadShare: 0.60,
  headDamp: 10.0,
  lookBlendRate: 6.0,
  runForwardLeanDeg: 10.5,    // forward torso pitch at full running speed
  runBankMaxDeg: 7.0,         // lateral torso bank into turns
  runBankTurnGain: 0.032,
  runLeanDamp: 8.5,
  breathFreqHz: 0.28,         // relaxed resting breath (~17 breaths/min)
  breathBlendRate: 4.0,
  breathChestPitchDeg: 2.2,
  breathSpinePitchDeg: 1.2,
  breathShoulderLiftDeg: 1.5
};

export const FLINCH = {
  nearHeightFrac: 0.72,  // click distance threshold around torso/head (fraction of charHeight)
  durationSec: 0.42,
  backPitchDeg: 14,
  sideSwayDeg: 8,
  headDuckDeg: 11,
  shoulderLiftDeg: 7
};

export const LAUGH = {
  minSpeedPx: 520,        // minimum horizontal cursor speed (px/s) counted as shaking
  reversalWindowSec: 0.7, // window to accumulate direction flips
  minReversals: 3,        // flips required to trigger laugh shake
  durationSec: 1.25,
  cooldownSec: 1.5,
  freqHz: 7.5,
  chestPitchDeg: 4.8,
  headTiltBackDeg: 9.0,
  headPitchDeg: 7.0,
  headRollDeg: 4.5,
  shoulderBounceDeg: 3.8
};

export const CRUMBLE = {
  idleSec: 10.0,             // inactivity duration before particles crumble to the floor
  fallRate: 1.7,             // exponential ease rate toward floor
  reformRate: 3.2,           // exponential ease rate reforming back into standing rig
  moveResumeThreshold: 0.28  // stay idle while reforming until crumble drops below this
};

export const MOBILE = {
  refHeightPx: 720,          // reference height for scaling pixel distances on touch devices
  minScale: 0.45,            // floor for scaled pixel thresholds on small screens
  maxScale: 1.0,             // cap at 1.0 so desktop stays unchanged
  ballVisualPx: 24,          // glowing cyan ball visual diameter (px)
  ballHitPx: 56              // draggable touch area diameter (px)
};

export const AUDIO = {
  runVolume: 0.65,           // target volume for Running.fbx footsteps (0..1)
  baseRate: 1.0,             // playbackRate multiplier at run timeScale = 1.0
  drunkBaseRate: 0.42,       // slower base playbackRate multiplier for drunk run & turns (keeps steps slower than normal run)
  drunkRateVar: 0.05,        // ±5% unsteady playbackRate variation while drunk
  fadeInSec: 0.15,           // fade-in duration when entering Running.fbx (seconds)
  fadeOutSec: 0.2,           // fade-out duration when leaving Running.fbx (seconds)
  silenceThreshold: 0.008,   // PCM amplitude threshold for trimming start/end silence
  minRate: 0.55,             // minimum footstep playbackRate
  maxRate: 2.2,              // maximum footstep playbackRate
  laughVolume: 0.72,         // target volume for Laughing.fbx laugh sound (0..1)
  laughStartOffsetSec: 0.0,  // extra delay/offset after Laughing.fbx starts (seconds)
  laughFadeOutSec: 0.2,      // fade-out duration when laugh is interrupted or ends (seconds)
  punchVolume: 0.78,         // target volume for fight punch impacts (0..1)
  punchRateMin: 0.95,        // minimum random playbackRate per punch
  punchRateMax: 1.05,        // maximum random playbackRate per punch
  fightHitTimes: [0.43, 0.70],             // Jab Cross.fbx peak punch extension times (s)
  fight2HitTimes: [1.53, 2.15, 2.73, 4.27] // Fist Fight A.fbx peak punch extension times (s)
};

export const PARTICLES = {
  desktopBudget: 24000,      // surface particle count on desktop (tuned for steady 60fps)
  mobileBudget: 10000,       // lowered surface particle count on mobile for smooth FPS
  ambientDesktop: 2000,      // background dust count on desktop
  ambientMobile: 700,        // lowered background dust count on mobile
  pointBaseMin: 1.30,        // slightly larger base point size
  pointBaseRange: 1.10,      // variation range
  pointSizeScale: 6.1,       // world-distance point scale multiplier
  pointSizeMin: 1.4,
  pointSizeMax: 9.8,
  softnessFalloff: 11.5      // softer gaussian radial falloff for round smooth dots
};
