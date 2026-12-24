// Three.js Mixamo Particle Human — Full-Screen World-Space Travel (#05060A).
// - Model + particles live inside one parent characterGroup that moves across the XY plane (z = 0)
//   using raycaster cursor world coordinates, scaled by delta time.
// - Particle shader uses mesh.matrixWorld directly (no modelMatrix double-transform!).
// - Character automatically scales to 30% of visible viewport height so he has room to run.
// - Priority: turn (Running Turn 180) > change direction > run > idle.
// - Procedural layer: head watches cursor, slight lean while running, subtle breathing when idle.

import * as THREE from 'three';
import { FEATURES, STAGE, PERFORMANCE, TRANSITIONS, EDGE_MARGIN, FOLLOW, CHANGE_DIRECTION, TIRED, DRUNK, DRUNK_TURN, FIGHT, FACE_HIT, IDLE_CYCLE, IDLE_LAUGH, FLINCH, CRUMBLE, MOBILE, AUDIO } from './config.js';
import { loadMixamoAssets } from './fbxLoader.js';
import { createParticleHuman } from './particleHuman.js';
import { createProceduralReactions } from './proceduralReactions.js';
import { createRunSound } from './runSound.js';

const INTRO_DURATION = STAGE.introDurationSec;
const DOUBLE_CLICK_WAIT_MS = 270;
const HOLD_SWING_MS = 230;
const IDLE_CRUMBLE_SEC = CRUMBLE.idleSec;

// UI helpers (loading overlay + graceful visitor-facing error/status overlay without stack traces)
const loaderEl = document.getElementById('loader');
const loaderFillEl = document.getElementById('loader-fill');
const loaderMetaEl = document.getElementById('loader-meta');
const statusOverlayEl = document.getElementById('status-overlay');
const statusTitleEl = document.getElementById('status-title');
const statusMessageEl = document.getElementById('status-message');
const statusRetryBtn = document.getElementById('status-retry');
const stageEl = document.getElementById('mobile-stage') || document.body;
const touchBallEl = document.getElementById('touch-ball');
const topLeftControlsEl = document.getElementById('top-left-controls');
const manualBtnEl = document.getElementById('manual-btn');
const soundBtnEl = document.getElementById('sound-btn');
const soundBtnLabelEl = document.getElementById('sound-btn-label');
const soundHintEl = document.getElementById('sound-hint');
const manualPanelEl = document.getElementById('manual-panel');
const manualBackBtnEl = document.getElementById('manual-back-btn');
const manualScrollEl = document.getElementById('manual-scroll');

// Safe-area inset reader (physical viewport px, remapped when portrait is rotated to landscape)
const safeProbeEl = document.createElement('div');
safeProbeEl.style.cssText =
  'position:fixed;inset:0;visibility:hidden;pointer-events:none;' +
  'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
document.body.appendChild(safeProbeEl);
function readRawSafeInsets() {
  const cs = getComputedStyle(safeProbeEl);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0
  };
}

if (statusRetryBtn) {
  statusRetryBtn.addEventListener('click', () => window.location.reload());
}

function setLoaderProgress(percent, label) {
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  if (loaderFillEl) loaderFillEl.style.width = `${pct}%`;
  if (loaderMetaEl) loaderMetaEl.textContent = label ? `${label} ${pct}%` : `${pct}%`;
}

function hideLoader() {
  if (loaderEl) loaderEl.classList.add('is-hidden');
}

function showStatusOverlay(title, message, showRetry = true) {
  if (statusTitleEl) statusTitleEl.textContent = title;
  if (statusMessageEl) statusMessageEl.textContent = message;
  if (statusRetryBtn) statusRetryBtn.style.display = showRetry ? 'inline-flex' : 'none';
  if (statusOverlayEl) statusOverlayEl.classList.add('is-visible');
}

function hideStatusOverlay() {
  if (statusOverlayEl) statusOverlayEl.classList.remove('is-visible');
}

function probeWebGLSupport(renderer) {
  const gl = renderer.getContext();
  if (!gl) {
    throw new Error('WebGL is not available in this browser.');
  }
  const maxVertexTextures = gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) || 0;
  if (maxVertexTextures < 1) {
    throw new Error('Your graphics hardware does not support GPU vertex-texture skinning required for this experience.');
  }
  let rendererInfo = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) rendererInfo = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
  } catch {
    // Ignore extension privacy restrictions (e.g. Safari/Firefox)
  }
  const isSoftwareRenderer = /swiftshader|llvmpipe|software|warp|basic render/i.test(rendererInfo);
  return {
    webglVersion: renderer.capabilities.isWebGL2 ? 2 : 1,
    maxVertexTextures,
    isSoftwareRenderer,
    rendererInfo
  };
}

function detectDeviceTier(gpuProbe) {
  const isTouchDevice =
    window.matchMedia('(pointer: coarse)').matches ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isMobile = isTouchDevice || window.innerWidth <= 820;
  const lowCores = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4;
  const lowMemory = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 4;
  const isWeakGpu = gpuProbe.isSoftwareRenderer || (!isMobile && lowCores && lowMemory) || (isMobile && lowMemory);
  const maxDpr = isWeakGpu
    ? PERFORMANCE.weakMaxDpr
    : (isMobile ? PERFORMANCE.mobileMaxDpr : PERFORMANCE.desktopMaxDpr);
  const initialDrawScale = isWeakGpu ? PERFORMANCE.weakDrawScale : 1.0;
  const qualityTier = isWeakGpu ? 'low' : (isMobile ? 'mobile' : 'desktop');
  return { isTouchDevice, isMobile, isWeakGpu, maxDpr, initialDrawScale, qualityTier };
}

// Shortest signed angular difference in [-PI, PI] for glitch-free rotation
function shortestAngleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

async function init() {
  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let isReady = false;
  let contextLost = false;
  let rafId = null;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false
    });
  } catch {
    hideLoader();
    showStatusOverlay(
      'WebGL unavailable',
      'Your browser or device could not initialize WebGL graphics. Please try Chrome, Safari, Edge, or Firefox with hardware acceleration enabled.'
    );
    return;
  }

  let gpuProbe;
  try {
    gpuProbe = probeWebGLSupport(renderer);
  } catch (err) {
    renderer.dispose();
    hideLoader();
    showStatusOverlay('Graphics unsupported', err?.message || 'WebGL vertex texture support is required.');
    return;
  }

  const device = detectDeviceTier(gpuProbe);
  let activeMaxDpr = device.maxDpr;
  let pixelRatio = Math.min(window.devicePixelRatio || 1, activeMaxDpr);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(STAGE.bgHex, 1);

  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Interactive GPU-skinned particle humanoid canvas');
  stageEl.insertBefore(canvas, touchBallEl || null);

  // Mobile landscape rotation state (touch devices in portrait rotate +90deg CW to fill landscape)
  let rotatedPortrait = false;
  let logicW = window.innerWidth;
  let logicH = window.innerHeight;
  let pxScale = 1.0;
  let safeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  let ballX = logicW * 0.5;
  let ballY = logicH * 0.5;
  let ballDragging = false;
  let ballTouchId = null;
  let ballDragOffX = 0;
  let ballDragOffY = 0;
  let manualOpen = false;
  let manualTouchScrollY = null;
  let manualTouchId = null;

  if (manualPanelEl) {
    manualPanelEl.dataset.mode = device.isTouchDevice ? 'mobile' : 'desktop';
  }

  const runSound = createRunSound();
  let suppressUnlockUp = false;
  if (soundHintEl) {
    soundHintEl.textContent = device.isTouchDevice ? 'Tap to enable sound' : 'Click to enable sound';
  }
  syncSoundButtonUI(true);

  function hideSoundHint() {
    if (soundHintEl) soundHintEl.classList.add('is-hidden');
  }

  // First click, touch, or key press anywhere unlocks audio without triggering any character action
  function handleFirstUnlock(e) {
    if (runSound.isUnlocked()) return;
    const isUiBtn = Boolean(e.target && e.target.closest && e.target.closest('#sound-btn, #manual-btn, #manual-back-btn'));
    hideSoundHint();
    runSound.unlock();
    if (!isUiBtn) {
      suppressUnlockUp = true;
      e.stopPropagation();
      if (e.type === 'keydown' || (e.type === 'touchstart' && e.cancelable)) {
        e.preventDefault();
      }
      setTimeout(() => { suppressUnlockUp = false; }, 450);
    }
  }
  window.addEventListener('pointerdown', handleFirstUnlock, { capture: true });
  window.addEventListener('touchstart', handleFirstUnlock, { capture: true, passive: false });
  window.addEventListener('keydown', handleFirstUnlock, { capture: true });

  function syncSoundButtonUI(on) {
    if (!soundBtnEl) return;
    soundBtnEl.classList.toggle('is-on', on);
    soundBtnEl.setAttribute('aria-pressed', on ? 'true' : 'false');
    soundBtnEl.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
    if (soundBtnLabelEl) soundBtnLabelEl.textContent = on ? 'Sound On' : 'Sound Off';
    const waves = soundBtnEl.querySelector('.snd-waves');
    const mute = soundBtnEl.querySelector('.snd-mute');
    if (waves) waves.style.display = on ? '' : 'none';
    if (mute) mute.style.display = on ? 'none' : '';
  }

  function updateSoundPaused() {
    runSound.setPaused(manualOpen || document.hidden);
  }

  function openManual() {
    if (!manualPanelEl || manualOpen) return;
    manualOpen = true;
    ballDragging = false;
    ballTouchId = null;
    touchBallEl?.classList.remove('is-dragging');
    touchBallEl?.classList.add('is-manual-open');
    topLeftControlsEl?.classList.add('is-hidden');
    manualBtnEl?.classList.add('is-hidden');
    debugLabel.style.display = 'none';
    manualPanelEl.dataset.mode = device.isTouchDevice ? 'mobile' : 'desktop';
    manualPanelEl.classList.add('is-open');
    manualPanelEl.setAttribute('aria-hidden', 'false');
    if (manualScrollEl) manualScrollEl.scrollTop = 0;
    updateSoundPaused();
  }

  function closeManual() {
    if (!manualPanelEl || !manualOpen) return;
    manualOpen = false;
    manualTouchScrollY = null;
    manualTouchId = null;
    manualPanelEl.classList.remove('is-open');
    manualPanelEl.setAttribute('aria-hidden', 'true');
    topLeftControlsEl?.classList.remove('is-hidden');
    manualBtnEl?.classList.remove('is-hidden');
    touchBallEl?.classList.remove('is-manual-open');
    debugLabel.style.display = debugVisible ? 'block' : 'none';
    // Reset frame clock on close so resuming never jumps timers or animation time
    const now = performance.now();
    lastTs = now;
    lastMovePerf = now;
    updateSoundPaused();
  }

  function stopUiEvent(e) {
    e.stopPropagation();
  }

  if (soundBtnEl) {
    soundBtnEl.addEventListener('pointerdown', stopUiEvent);
    soundBtnEl.addEventListener('pointerup', stopUiEvent);
    soundBtnEl.addEventListener('touchstart', stopUiEvent, { passive: true });
    soundBtnEl.addEventListener('touchend', stopUiEvent, { passive: true });
    soundBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideSoundHint();
      const nextOn = !runSound.isEnabled();
      syncSoundButtonUI(nextOn);
      runSound.setEnabled(nextOn);
    });
  }

  document.addEventListener('visibilitychange', () => {
    updateSoundPaused();
  });

  if (manualBtnEl) {
    manualBtnEl.addEventListener('pointerdown', stopUiEvent);
    manualBtnEl.addEventListener('pointerup', stopUiEvent);
    manualBtnEl.addEventListener('touchstart', stopUiEvent, { passive: true });
    manualBtnEl.addEventListener('touchend', stopUiEvent, { passive: true });
    manualBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openManual();
    });
  }

  if (manualBackBtnEl) {
    manualBackBtnEl.addEventListener('pointerdown', stopUiEvent);
    manualBackBtnEl.addEventListener('pointerup', stopUiEvent);
    manualBackBtnEl.addEventListener('touchstart', stopUiEvent, { passive: true });
    manualBackBtnEl.addEventListener('touchend', stopUiEvent, { passive: true });
    manualBackBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeManual();
    });
  }

  if (manualPanelEl) {
    manualPanelEl.addEventListener('pointerdown', stopUiEvent);
    manualPanelEl.addEventListener('pointermove', stopUiEvent);
    manualPanelEl.addEventListener('pointerup', stopUiEvent);
  }

  // Smooth touch scrolling inside rotated portrait manual (maps finger drag along rotated Y axis)
  if (manualScrollEl) {
    manualScrollEl.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      if (!rotatedPortrait || !e.changedTouches.length) return;
      const t = e.changedTouches[0];
      manualTouchId = t.identifier;
      manualTouchScrollY = clientToStagePx(t.clientX, t.clientY).y;
    }, { passive: true });
    manualScrollEl.addEventListener('touchmove', (e) => {
      e.stopPropagation();
      if (!rotatedPortrait || manualTouchScrollY === null) return;
      const t = findTouchById(e.touches, manualTouchId) || e.touches[0];
      if (!t) return;
      const ly = clientToStagePx(t.clientX, t.clientY).y;
      const dy = ly - manualTouchScrollY;
      manualTouchScrollY = ly;
      manualScrollEl.scrollTop -= dy;
      e.preventDefault();
    }, { passive: false });
    const endManualTouch = (e) => {
      e.stopPropagation();
      manualTouchScrollY = null;
      manualTouchId = null;
    };
    manualScrollEl.addEventListener('touchend', endManualTouch, { passive: true });
    manualScrollEl.addEventListener('touchcancel', endManualTouch, { passive: true });
  }

  function scaledPx(basePx) {
    return basePx * pxScale;
  }

  // Convert physical viewport touch (clientX, clientY) -> logical stage coordinates (lx, ly)
  function clientToStagePx(clientX, clientY) {
    if (rotatedPortrait) {
      // +90deg CW rotation around screen center: sx = vw - ly, sy = lx  =>  lx = sy, ly = vw - sx
      return { x: clientY, y: window.innerWidth - clientX };
    }
    return { x: clientX, y: clientY };
  }

  function clampBallToStage(x, y) {
    const r = MOBILE.ballVisualPx * 0.5;
    const minX = safeInsets.left + r;
    const maxX = Math.max(minX, logicW - safeInsets.right - r);
    const minY = safeInsets.top + r;
    const maxY = Math.max(minY, logicH - safeInsets.bottom - r);
    return {
      x: THREE.MathUtils.clamp(x, minX, maxX),
      y: THREE.MathUtils.clamp(y, minY, maxY)
    };
  }

  function renderTouchBall() {
    if (!touchBallEl || !device.isTouchDevice) return;
    const half = MOBILE.ballHitPx * 0.5;
    touchBallEl.style.transform = `translate3d(${(ballX - half).toFixed(1)}px, ${(ballY - half).toFixed(1)}px, 0)`;
  }

  function setBallPosition(x, y) {
    const c = clampBallToStage(x, y);
    ballX = c.x;
    ballY = c.y;
    renderTouchBall();
    return c;
  }

  function applyStageLayout() {
    const vw = Math.max(window.innerWidth, 1);
    const vh = Math.max(window.innerHeight, 1);
    const rawSafe = readRawSafeInsets();
    rotatedPortrait = device.isTouchDevice && vh > vw;
    if (rotatedPortrait) {
      logicW = vh;
      logicH = vw;
      // Remap physical safe areas through +90deg CW rotation
      safeInsets = {
        left: rawSafe.top,
        right: rawSafe.bottom,
        top: rawSafe.right,
        bottom: rawSafe.left
      };
      stageEl.style.left = '50%';
      stageEl.style.top = '50%';
      stageEl.style.width = `${logicW}px`;
      stageEl.style.height = `${logicH}px`;
      stageEl.style.transform = 'translate(-50%, -50%) rotate(90deg)';
      stageEl.style.transformOrigin = 'center center';
    } else {
      logicW = vw;
      logicH = vh;
      safeInsets = rawSafe;
      stageEl.style.left = '0';
      stageEl.style.top = '0';
      stageEl.style.width = '100%';
      stageEl.style.height = '100%';
      stageEl.style.transform = 'none';
    }
    stageEl.style.setProperty('--safe-top', `${safeInsets.top}px`);
    stageEl.style.setProperty('--safe-right', `${safeInsets.right}px`);
    stageEl.style.setProperty('--safe-bottom', `${safeInsets.bottom}px`);
    stageEl.style.setProperty('--safe-left', `${safeInsets.left}px`);
    pxScale = device.isTouchDevice
      ? THREE.MathUtils.clamp(logicH / MOBILE.refHeightPx, MOBILE.minScale, MOBILE.maxScale)
      : 1.0;
    renderer.setSize(logicW, logicH, true);
    if (touchBallEl && device.isTouchDevice) {
      touchBallEl.classList.add('is-active');
    }
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(STAGE.bgHex);

  // Camera faces the character's vertical travel plane (z = 0) directly so all 4 corners intersect cleanly!
  const camera = new THREE.PerspectiveCamera(STAGE.cameraFovDeg, window.innerWidth / Math.max(window.innerHeight, 1), 0.1, 100);
  camera.position.set(0, 0, STAGE.cameraZ);
  camera.lookAt(0, 0, 0);

  // Compute exact visible bounds on z = 0 plane and scale character to 30% of screen height
  const raycaster = new THREE.Raycaster();
  const travelPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const ndc = new THREE.Vector2();
  const tmpHit = new THREE.Vector3();
  const tmpPointerWorld = new THREE.Vector3();
  const tmpClickWorld = new THREE.Vector3();

  let visW = 8.0;
  let visH = 4.5;
  let charHeight = 1.35;
  let pxToWorld = visH / Math.max(window.innerHeight, 1);
  // Height/pixel-scaled locomotion thresholds (separate start & stop distances prevent run/idle flicker!)
  let runStartDist = 0.38;
  let runStopDist = 0.11;
  let slowDownDist = 0.55;
  let kickStopShort = 0.48;
  let maxRunSpeed = 2.9;
  let minMoveSpeed = 0.11;
  let naturalRunSpeed = 2.9;
  let naturalTiredSpeed = 1.6;
  let naturalDrunkSpeed = 1.7;
  let chestNormOffsetY = FOLLOW.chestOffsetFallback;
  let stableChestOffsetY = charHeight * chestNormOffsetY;
  let canvasRect = canvas.getBoundingClientRect();

  // One parent group holds BOTH the animated Mixamo rig AND its particle Points system
  const characterGroup = new THREE.Group();
  scene.add(characterGroup);

  function updateCanvasRect() {
    canvasRect = canvas.getBoundingClientRect();
  }

  function updateViewportMetrics() {
    applyStageLayout();
    const rectW = Math.max(logicW, 1);
    const rectH = Math.max(logicH, 1);
    camera.aspect = rectW / rectH;
    camera.updateProjectionMatrix();
    const vFovRad = THREE.MathUtils.degToRad(camera.fov);
    visH = 2 * camera.position.z * Math.tan(vFovRad * 0.5);
    visW = visH * camera.aspect;
    pxToWorld = visH / rectH;
    // Keep 30% of screen height on landscape; clamp width cleanly on narrow screens
    charHeight = Math.min(visH * STAGE.heightFraction, visW * STAGE.maxWidthFraction);
    characterGroup.scale.setScalar(charHeight);
    stableChestOffsetY = charHeight * chestNormOffsetY;
    runStartDist = pxToWorld * scaledPx(FOLLOW.startPx);
    runStopDist = pxToWorld * scaledPx(FOLLOW.stopPx);
    slowDownDist = pxToWorld * scaledPx(FOLLOW.slowDownRadiusPx);
    kickStopShort = charHeight * 0.35;
    maxRunSpeed = charHeight * FOLLOW.maxSpeedMult;
    minMoveSpeed = charHeight * 0.08;
    naturalRunSpeed = charHeight * (naturalRunNorm || 2.15);
    naturalTiredSpeed = charHeight * Math.max(naturalTiredNorm || 0, (naturalRunNorm || 2.15) * TIRED.speedMult);
    naturalDrunkSpeed = charHeight * (naturalDrunkNorm || 1.27);
    if (device.isTouchDevice) {
      setBallPosition(ballX, ballY);
    }
  }
  let naturalRunNorm = 2.15;
  let naturalTiredNorm = 0;
  let naturalDrunkNorm = 1.27;
  updateViewportMetrics();

  function clampToBounds(x, y) {
    const padX = charHeight * EDGE_MARGIN.x;
    const padY = charHeight * EDGE_MARGIN.y;
    const minX = -visW * 0.5 + padX;
    const maxX = visW * 0.5 - padX;
    const minY = -visH * 0.5 + padY;
    const maxY = visH * 0.5 - padY;
    return {
      x: minX > maxX ? 0 : THREE.MathUtils.clamp(x, minX, maxX),
      y: minY > maxY ? 0 : THREE.MathUtils.clamp(y, minY, maxY)
    };
  }

  function isAtEdgeMargin(x, y, eps = 0.03) {
    const maxX = Math.max(0, visW * 0.5 - charHeight * EDGE_MARGIN.x);
    const maxY = Math.max(0, visH * 0.5 - charHeight * EDGE_MARGIN.y);
    return Math.abs(x) >= maxX - eps || Math.abs(y) >= maxY - eps;
  }

  function screenToWorldOnPlane(stageX, stageY, outVec = tmpHit) {
    const rectW = Math.max(logicW, 1);
    const rectH = Math.max(logicH, 1);
    ndc.x = (stageX / rectW) * 2 - 1;
    ndc.y = -(stageY / rectH) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.ray.intersectPlane(travelPlane, outVec);
    if (!hit) outVec.set(0, 0, 0);
    return outVec;
  }

  function updateChestGoalFromCursor() {
    const clamped = clampToBounds(cursorWorld.x, cursorWorld.y - stableChestOffsetY);
    goalPos.set(clamped.x, clamped.y, 0);
  }

  // Load Mixamo Idle.fbx mesh + all 7 active animation clips with real download progress
  setLoaderProgress(2, 'Loading character rig…');
  let assets;
  try {
    assets = await loadMixamoAssets(({ percent, label }) => {
      setLoaderProgress(Math.min(94, Math.max(2, percent * 0.94)), label);
    });
  } catch (err) {
    renderer.dispose();
    hideLoader();
    showStatusOverlay(
      'Unable to load animations',
      err?.message || 'Required character assets failed to load. Please refresh and try again.'
    );
    return;
  }

  setLoaderProgress(96, 'Preparing particles…');
  const fightReachNorm = assets.fightReachNorm || { forwardZ: 0.40, heightY: 0.21, peakTime: 0.43 };
  naturalRunNorm = assets.naturalRunSpeedNormalized || 2.15;
  naturalTiredNorm = assets.naturalTiredSpeedNormalized || 0;
  naturalDrunkNorm = assets.naturalDrunkSpeedNormalized || 1.27;
  naturalRunSpeed = charHeight * naturalRunNorm;
  naturalTiredSpeed = charHeight * Math.max(naturalTiredNorm, naturalRunNorm * TIRED.speedMult);
  naturalDrunkSpeed = charHeight * naturalDrunkNorm;
  characterGroup.add(assets.root);

  // Small debug label showing current state + loaded clip name (hidden on touch devices; press H to toggle)
  const debugLabel = document.createElement('div');
  debugLabel.className = 'debug-hud';
  debugLabel.setAttribute('role', 'status');
  debugLabel.setAttribute('aria-label', 'Animation debug readout');
  document.body.appendChild(debugLabel);
  let debugVisible = !device.isTouchDevice;
  if (!debugVisible) debugLabel.style.display = 'none';
  function updateDebugLabel() {
    if (!debugVisible) return;
    const clipFile = currentKey === 'idle'
      ? (assets.loadedFiles?.[idleClipKey] || 'Idle.fbx')
      : (currentKey === 'fight'
        ? (assets.loadedFiles?.[fightClipKey] || 'Jab Cross.fbx')
        : (assets.loadedFiles?.[currentKey] || '(none)'));
    const actTime = currentAction ? currentAction.time.toFixed(2) : '0.00';
    const tsVal = currentKey === 'run'
      ? runTimeScale.toFixed(2)
      : (currentKey === 'tired'
        ? tiredTimeScale.toFixed(2)
        : (currentKey === 'drunk' ? drunkTimeScale.toFixed(2) : (currentAction ? currentAction.getEffectiveTimeScale().toFixed(2) : '1.00')));
    const rs = reactions.getState();
    const stateTag = isCrumbled ? 'crumbled' : (crumble > 0.05 ? `${currentKey} (reforming)` : currentKey);
    const flags = [];
    if (rs.flinch > 0.05) flags.push('flinch');
    if (rs.laugh > 0.05) flags.push('laugh');
    const bodyDistPx = ptr.hasMoved
      ? Math.hypot(cursorWorld.x - characterGroup.position.x, cursorWorld.y - (characterGroup.position.y + stableChestOffsetY)) / Math.max(pxToWorld, 1e-5)
      : 0;
    debugLabel.textContent =
      `state: ${stateTag}${flags.length ? ' [' + flags.join(',') + ']' : ''}\n` +
      `clip:  ${clipFile}  t=${actTime}s  ${tsVal}x  runTime=${runTime.toFixed(1)}s\n` +
      `head:  ${rs.headLookDeg[0]}°,${rs.headLookDeg[1]}°  chest: ${rs.chestLookDeg[0]}°,${rs.chestLookDeg[1]}°\n` +
      `dist: ${Math.round(bodyDistPx)}px  idle: ${idleLaughTimer.toFixed(1)}s (${idleCycleCount}/2)  still: ${cursorStillSec.toFixed(1)}s  (T/D/R/K/L/J/Z, H)`;
  }

  const particleHuman = createParticleHuman(characterGroup, scene, assets.root, assets.skinnedMeshes, {
    isMobile: device.isMobile,
    pixelRatio,
    drawScale: device.initialDrawScale,
    visW,
    visH
  });

  // Locate primary skeleton bones (using Beta_Surface skeleton avoids duplicate leaf end-joints!)
  const primaryBones = assets.skinnedMeshes[0]?.skeleton?.bones || [];
  function findPrimaryBone(pattern) {
    const exact = primaryBones.find((b) => pattern.test(b.name));
    if (exact) return exact;
    let found = null;
    assets.root.traverse((child) => {
      if (!found && child.isBone && pattern.test(child.name)) found = child;
    });
    return found;
  }

  const hipsBone = findPrimaryBone(/hips$/i);
  const spineBone = findPrimaryBone(/spine$/i);
  const spine1Bone = findPrimaryBone(/spine1$/i);
  const chestBone = findPrimaryBone(/spine2$/i);
  const neckBone = findPrimaryBone(/neck$/i);
  const headBone = findPrimaryBone(/head$/i);
  const headTopBone = findPrimaryBone(/headtop_end$/i);
  const leftShoulderBone = findPrimaryBone(/leftshoulder$/i);
  const rightShoulderBone = findPrimaryBone(/rightshoulder$/i);
  const leftFistBone = findPrimaryBone(/lefthandmiddle1$/i) || findPrimaryBone(/lefthand$/i);
  const rightFistBone = findPrimaryBone(/righthandmiddle1$/i) || findPrimaryBone(/righthand$/i);
  const fistWorldTmp = new THREE.Vector3();

  const reactions = createProceduralReactions({
    spineBone,
    spine1Bone,
    chestBone,
    neckBone,
    headBone,
    leftShoulderBone,
    rightShoulderBone
  });

  const chestWorldTmp = new THREE.Vector3();
  const headWorldTmp = new THREE.Vector3();
  const headTopWorldTmp = new THREE.Vector3();
  const projTmp = new THREE.Vector3();
  const hipQuatTmp = new THREE.Quaternion();
  const hipEulerTmp = new THREE.Euler(0, 0, 0, 'YXZ');

  function worldToScreenPx(worldVec) {
    projTmp.copy(worldVec).project(camera);
    const rectW = Math.max(logicW, 1);
    const rectH = Math.max(logicH, 1);
    return {
      x: (projTmp.x * 0.5 + 0.5) * rectW,
      y: (-projTmp.y * 0.5 + 0.5) * rectH
    };
  }

  function getHeadCenterWorld(outVec) {
    if (headBone) {
      headBone.getWorldPosition(outVec);
      if (headTopBone) {
        headTopBone.getWorldPosition(headTopWorldTmp);
        outVec.lerp(headTopWorldTmp, 0.45);
      } else {
        outVec.y += charHeight * 0.06;
      }
    } else {
      outVec.set(characterGroup.position.x, characterGroup.position.y + charHeight * 0.44, characterGroup.position.z);
    }
    return outVec;
  }

  function getLiveHeadPx() {
    characterGroup.updateMatrixWorld(true);
    if (headBone) {
      headBone.getWorldPosition(headWorldTmp);
      return worldToScreenPx(headWorldTmp);
    }
    headWorldTmp.set(characterGroup.position.x, characterGroup.position.y + charHeight * 0.44, characterGroup.position.z);
    return worldToScreenPx(headWorldTmp);
  }

  // Build AnimationMixer & actions
  const mixer = new THREE.AnimationMixer(assets.root);
  const actions = {};
  const oneShotKeys = new Set(['turn180', 'changeDir', 'drunkTurnLeft', 'drunkTurnRight', 'hit', 'laugh', 'dodge', 'catch', 'kick', 'standUp']);

  for (const [key, clip] of Object.entries(assets.clips)) {
    const act = mixer.clipAction(clip);
    if (oneShotKeys.has(key) || key === 'idle' || key === 'idle2' || key === 'fight' || key === 'fight2') {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    } else {
      act.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions[key] = act;
  }

  let currentKey = 'idle';
  let idleClipKey = 'idle';     // alternates between 'idle' (Idle.fbx) and 'idle2' (Idle 2.fbx look-around)
  let idleCycleCount = 0;       // counts completed idle segments since entering idle (laugh waits for >= 2)
  let idleClipElapsed = 0;      // time spent in the current idle clip segment (s)
  let idleMovedSinceCycle = false;
  let fightClipKey = 'fight';   // alternates between 'fight' (Jab Cross.fbx) and 'fight2' (Fist Fight A.fbx)
  let fightCycleCount = 0;      // counts completed fight clips in the current fight
  const fightHitTriggered = new Set(); // indices already triggered in the current fight clip loop
  let currentAction = actions.idle;
  let busyUntil = 0;
  let actionLocked = false;
  let elapsed = 0;
  const fadingOut = []; // [{ action, stopAt }] so faded-out clips stop cleanly after 0.25s

  if (currentAction) currentAction.play();

  function getFadeDuration(fromKey, toKey) {
    if (fromKey === 'idle' && toKey === 'run') return TRANSITIONS.idleToRun;
    if (fromKey === 'run' && toKey === 'idle') return TRANSITIONS.runToIdle;
    if (fromKey === 'run' && toKey === 'turn180') return TRANSITIONS.runToTurn;
    if (fromKey === 'turn180' && toKey === 'run') return TRANSITIONS.turnToRun;
    if (toKey === 'tired' || fromKey === 'tired') return TIRED.crossfade;
    if (toKey === 'drunkTurnLeft' || fromKey === 'drunkTurnLeft' || toKey === 'drunkTurnRight' || fromKey === 'drunkTurnRight') return DRUNK_TURN.crossfade;
    if (toKey === 'drunk' || fromKey === 'drunk') return DRUNK.crossfade;
    if (toKey === 'fight' || fromKey === 'fight') return FIGHT.crossfade;
    if (toKey === 'hit' || fromKey === 'hit') return FACE_HIT.crossfade;
    if (toKey === 'laugh' || fromKey === 'laugh') return IDLE_LAUGH.crossfade;
    if (toKey === 'changeDir' || fromKey === 'changeDir') return CHANGE_DIRECTION.crossfade;
    return TRANSITIONS.default;
  }

  function getExitFadeDuration(key) {
    if (key === 'turn180') return TRANSITIONS.turnToRun;
    if (key === 'changeDir') return CHANGE_DIRECTION.crossfade;
    if (key === 'drunkTurnLeft' || key === 'drunkTurnRight') return DRUNK_TURN.crossfade;
    if (key === 'hit') return FACE_HIT.crossfade;
    if (key === 'laugh') return IDLE_LAUGH.crossfade;
    return TRANSITIONS.default;
  }

  function finishCurrentAction(finishedKey) {
    if (!actionLocked) return;
    console.log(`[ACTION FINISHED] '${finishedKey}'`);
    actionLocked = false;
    busyUntil = 0;
    if (finishedKey === 'turn180') {
      // Begin smooth blended 180 deg handover from clip hip yaw to parent characterGroup
      turnBlendActive = true;
      turnBlendElapsed = 0;
      turnBlendDur = TRANSITIONS.turnToRun;
      turnBlendClipKey = 'turn180';
      turnBlendHoldWorldYaw = turnHoldWorldYaw;
      turnBlendStartGroupYaw = characterGroup.rotation.y;
      turnBlendStartClipHipYaw = hipsBone
        ? hipEulerTmp.setFromQuaternion(hipsBone.quaternion, 'YXZ').y
        : 0;
      turnBlendGroupDelta = (turnBlendStartClipHipYaw < 0 ? -1 : 1) * Math.PI;
      targetYaw = turnHoldWorldYaw + turnBlendGroupDelta;

      // Head straight to the latest cursor/ball position immediately (no forced run-away rebound)
      reboundGoal = null;
      edgeWaitForMove = false;
      if (ptr.hasMoved) updateChestGoalFromCursor();
      if (FEATURES.enableDrunkRun && actions.drunk && runTime >= DRUNK.delaySec) {
        setState('drunk', { timeScale: Math.max(DRUNK.minTimeScale, drunkTimeScale), fadeDur: DRUNK.crossfade });
      } else {
        setState('run', { timeScale: Math.max(0.45, runTimeScale) });
      }
    } else if (finishedKey === 'changeDir') {
      // Parent group already owns the eased yaw; no hip-yaw transfer needed
      changeDirCooldownUntil = elapsed + CHANGE_DIRECTION.cooldownSec;
      const finalYaw = changeDirStartYaw + changeDirDeltaYaw;
      characterGroup.rotation.y = finalYaw;
      smoothYaw = finalYaw;
      assets.root.rotation.y = 0;
      targetYaw = finalYaw;
      if (ptr.hasMoved) updateChestGoalFromCursor();
      smoothedSpeed = Math.hypot(vel.x, vel.y);
      reactions.resetLookFade(CHANGE_DIRECTION.lookFadeInSec);
      if (FEATURES.enableDrunkRun && actions.drunk && runTime >= DRUNK.delaySec) {
        drunkTimeScale = THREE.MathUtils.clamp(
          smoothedSpeed / Math.max(naturalDrunkSpeed, 0.01),
          DRUNK.minTimeScale,
          DRUNK.maxTimeScale
        );
        setState('drunk', { timeScale: drunkTimeScale, fadeDur: DRUNK.crossfade });
      } else {
        runTimeScale = THREE.MathUtils.clamp(
          smoothedSpeed / Math.max(naturalRunSpeed, 0.01),
          CHANGE_DIRECTION.minExitRunTimeScale,
          2.2
        );
        setState('run', {
          startTime: CHANGE_DIRECTION.runMatchTime,
          timeScale: runTimeScale,
          fadeDur: CHANGE_DIRECTION.crossfade
        });
      }
    } else if (finishedKey === 'drunkTurnLeft' || finishedKey === 'drunkTurnRight') {
      drunkTurnCooldownUntil = elapsed + DRUNK_TURN.cooldownSec;
      targetYaw = drunkTurnStartYaw + drunkTurnDeltaYaw;
      characterGroup.rotation.y = targetYaw;
      smoothYaw = targetYaw;
      assets.root.rotation.y = 0;
      reboundGoal = null;
      edgeWaitForMove = false;
      if (ptr.hasMoved) updateChestGoalFromCursor();
      smoothedSpeed = Math.hypot(vel.x, vel.y);
      drunkTimeScale = THREE.MathUtils.clamp(
        smoothedSpeed / Math.max(naturalDrunkSpeed, 0.01),
        DRUNK.minTimeScale,
        DRUNK.maxTimeScale
      );
      setState('drunk', {
        timeScale: drunkTimeScale,
        fadeDur: DRUNK_TURN.crossfade
      });
    } else if (finishedKey === 'hit') {
      hitPreviewActive = false;
      idleLaughTimer = 0;
      idleTime = 0;
      cursorStillSec = 0;
      cursorMovedWhileIdle = false;
      targetYaw = 0;
      reactions.resetLookFade(FACE_HIT.lookFadeInSec);
      setState('idle', { fadeDur: FACE_HIT.crossfade });
    } else if (finishedKey === 'laugh') {
      laughPreviewActive = false;
      idleLaughTimer = 0;
      targetYaw = 0;
      reactions.resetLookFade(IDLE_LAUGH.lookFadeInSec);
      setState('idle', { fadeDur: IDLE_LAUGH.crossfade });
    } else if (aimMode && actions.aim) {
      setState('aim');
    } else if (ptr.holdSwingActive && actions.swing) {
      setState('swing');
    } else {
      targetYaw = 0;
      setState('idle');
    }
  }

  function advanceIdleClip() {
    if (!actions.idle2 || currentKey !== 'idle') return;
    const prev = currentAction;
    const nextClipKey = idleClipKey === 'idle' ? 'idle2' : 'idle';
    const next = actions[nextClipKey];
    if (!next || next === prev) return;
    const fadeDur = IDLE_CYCLE.crossfade;
    idleCycleCount++;
    idleClipKey = nextClipKey;
    idleClipElapsed = 0;

    next.enabled = true;
    next.reset();
    next.setEffectiveWeight(1);
    if (nextClipKey === 'idle2') {
      next.time = IDLE_CYCLE.idle2StartTime;
      next.setEffectiveTimeScale(IDLE_CYCLE.idle2TimeScale);
    } else {
      next.setEffectiveTimeScale(1);
    }
    next.play();

    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeDur, false);
      const existing = fadingOut.find((f) => f.action === prev);
      if (existing) existing.stopAt = elapsed + fadeDur + 0.04;
      else fadingOut.push({ action: prev, stopAt: elapsed + fadeDur + 0.04 });
    }
    const nextIdx = fadingOut.findIndex((f) => f.action === next);
    if (nextIdx >= 0) fadingOut.splice(nextIdx, 1);

    // Keep currentKey === 'idle' so no idle timers or triggers reset!
    currentAction = next;
    console.log(`[IDLE ALTERNATE] -> ${assets.loadedFiles?.[nextClipKey] || nextClipKey} (completed=${idleCycleCount})`);
  }

  function advanceFightClip() {
    if (!actions.fight2 || currentKey !== 'fight') return;
    const prev = currentAction;
    const nextClipKey = fightClipKey === 'fight' ? 'fight2' : 'fight';
    const next = actions[nextClipKey];
    if (!next || next === prev) return;
    const fadeDur = FIGHT.cycleCrossfade;
    fightCycleCount++;
    fightClipKey = nextClipKey;

    next.enabled = true;
    next.reset();
    next.setEffectiveWeight(1);
    next.setEffectiveTimeScale(1);
    next.play();

    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeDur, false);
      const existing = fadingOut.find((f) => f.action === prev);
      if (existing) existing.stopAt = elapsed + fadeDur + 0.04;
      else fadingOut.push({ action: prev, stopAt: elapsed + fadeDur + 0.04 });
    }
    const nextIdx = fadingOut.findIndex((f) => f.action === next);
    if (nextIdx >= 0) fadingOut.splice(nextIdx, 1);

    // Keep currentKey === 'fight' so start/stop rules remain identical!
    fightHitTriggered.clear();
    currentAction = next;
    console.log(`[FIGHT ALTERNATE] -> ${assets.loadedFiles?.[nextClipKey] || nextClipKey} (completed=${fightCycleCount})`);
  }

  // Fallback listener if a one-time clip ends before early fade-out threshold triggers
  mixer.addEventListener('finished', (ev) => {
    if (ev.action === currentAction && oneShotKeys.has(currentKey) && actionLocked) {
      finishCurrentAction(currentKey);
    } else if (ev.action === currentAction && currentKey === 'idle' && !actionLocked && actions.idle2) {
      advanceIdleClip();
    } else if (ev.action === currentAction && currentKey === 'fight' && !actionLocked && actions.fight2) {
      advanceFightClip();
    }
  });

  // Single unified state switcher for ALL animation changes
  function setState(nextKey, opts = {}) {
    const { force = false, startTime = 0, timeScale = 1 } = opts;
    const next = actions[nextKey];
    if (!next) {
      console.error(`[ACTION MISSING] '${nextKey}' is not registered in AnimationMixer`);
      return false;
    }
    // Ignore requests for the state that is already playing
    if (nextKey === currentKey) return false;
    // Never interrupt a one-time action midway unless forced
    if (actionLocked && !force) return false;

    const prev = currentAction;
    const fadeDur = opts.fadeDur ?? getFadeDuration(currentKey, nextKey);

    // Always restart alternating idle on Idle.fbx when returning to idle from another state
    if (nextKey === 'idle') {
      idleClipKey = 'idle';
      idleCycleCount = 0;
      idleClipElapsed = 0;
      idleMovedSinceCycle = false;
    } else if (nextKey === 'fight') {
      // Every new fight starts with Jab Cross.fbx
      fightClipKey = 'fight';
      fightCycleCount = 0;
      fightHitTriggered.clear();
    }

    next.enabled = true;
    next.reset();
    next.setEffectiveWeight(1);
    next.setEffectiveTimeScale(timeScale);
    if (startTime > 0) next.time = startTime;
    next.play();

    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeDur, false);
      const existing = fadingOut.find((f) => f.action === prev);
      if (existing) existing.stopAt = elapsed + fadeDur + 0.04;
      else fadingOut.push({ action: prev, stopAt: elapsed + fadeDur + 0.04 });
    }

    const nextIdx = fadingOut.findIndex((f) => f.action === next);
    if (nextIdx >= 0) fadingOut.splice(nextIdx, 1);

    currentKey = nextKey;
    currentAction = next;

    if (oneShotKeys.has(nextKey)) {
      // Cancel any residual turn handover blend so forced/new one-shots never fight rotation
      turnBlendActive = false;
      actionLocked = true;
      busyUntil = Infinity;
    } else {
      actionLocked = false;
      busyUntil = 0;
    }
    return true;
  }

  // World-space locomotion state (characterGroup moves smoothly with velocity + delta time!)
  const goalPos = new THREE.Vector3(0, 0, 0);
  const cursorWorld = new THREE.Vector3(0, 0, 0);
  const prevCursorWorld = new THREE.Vector3(0, 0, 0);
  const vel = new THREE.Vector3(0, 0, 0);
  let pendingArrivalAction = null; // null | 'catch' | 'kick'
  let pendingFaceTarget = null;    // THREE.Vector3 when double-click kicks toward exact spot
  let turnArmed = true;
  let reboundGoal = null;
  let edgeWaitForMove = false;
  const edgeCursorPx = { x: 0, y: 0 };
  let turnReturnDir = new THREE.Vector2(0, 0);
  let turnHoldWorldYaw = 0;
  let turnBlendActive = false;
  let turnBlendElapsed = 0;
  let turnBlendDur = TRANSITIONS.turnToRun;
  let turnBlendClipKey = 'turn180';
  let turnBlendHoldWorldYaw = 0;
  let turnBlendStartGroupYaw = 0;
  let turnBlendStartClipHipYaw = 0;
  let turnBlendGroupDelta = Math.PI;
  let changeDirCooldownUntil = 0;
  let changeDirElapsed = 0;
  let changeDirStartYaw = 0;
  let changeDirTargetYaw = 0;
  let changeDirDeltaYaw = 0;
  const changeDirStartVel = new THREE.Vector3();
  const changeDirTargetDir = new THREE.Vector2(1, 0);
  const moveDirHistory = []; // [{ t, dx, dy }] within CHANGE_DIRECTION.windowSec
  let runTimeScale = 1.0;
  let tiredTimeScale = 1.0;
  let drunkTimeScale = 1.0;
  let drunkTurnCooldownUntil = 0;
  let drunkTurnStartYaw = 0;
  let drunkTurnDeltaYaw = 0;
  const drunkTurnTargetDir = new THREE.Vector2(1, 0);
  const drunkTurnStartVel = new THREE.Vector3();
  const drunkTurnYawCurve = assets.drunkTurnYawCurve || [{ t: 0, frac: 0 }, { t: 1.5, frac: 1 }];
  let tiredFarElapsed = 0;

  function sampleDrunkTurnFrac(t) {
    const curve = drunkTurnYawCurve;
    if (!curve.length) return 0;
    if (t <= curve[0].t) return curve[0].frac;
    for (let i = 1; i < curve.length; i++) {
      if (t <= curve[i].t) {
        const span = Math.max(1e-5, curve[i].t - curve[i - 1].t);
        const a = (t - curve[i - 1].t) / span;
        return curve[i - 1].frac + (curve[i].frac - curve[i - 1].frac) * a;
      }
    }
    return curve[curve.length - 1].frac;
  }

  function startDrunkTurn(dirX, dirY, deltaYaw, keepRebound = false) {
    const turnKey = deltaYaw >= 0 ? 'drunkTurnLeft' : 'drunkTurnRight';
    if (!actions[turnKey]) return false;
    turnBlendActive = false;
    if (!keepRebound) reboundGoal = null;
    pendingArrivalAction = null;
    drunkTurnStartYaw = smoothYaw;
    drunkTurnDeltaYaw = deltaYaw;
    const len = Math.hypot(dirX, dirY) || 1;
    drunkTurnTargetDir.set(dirX / len, dirY / len);
    drunkTurnStartVel.copy(vel);
    drunkTurnCooldownUntil = elapsed + DRUNK_TURN.cooldownSec;
    characterGroup.rotation.y = smoothYaw;
    assets.root.rotation.y = 0;
    console.log(`[TRIGGER ${turnKey.toUpperCase()}] deltaYaw=${THREE.MathUtils.radToDeg(deltaYaw).toFixed(1)}° runTime=${runTime.toFixed(2)}s`);
    return setState(turnKey, {
      force: true,
      startTime: 0,
      timeScale: Math.max(DRUNK.minTimeScale, drunkTimeScale),
      fadeDur: DRUNK_TURN.crossfade
    });
  }
  let runTime = 0;
  let idleTime = 0;
  let idleLaughTimer = 0;
  let cursorStillSec = 0;
  const cursorStillAnchorPx = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
  let cursorMovedWhileIdle = false;
  let wasIdleForFight = false;
  let fightSide = -1; // -1: facing RIGHT; +1: facing LEFT
  let fightPreviewActive = false;
  let hitPreviewActive = false;
  let hitCooldownUntil = 0;
  let lastFaceShakeX = null;
  let lastFaceShakeDir = 0;
  let lastFaceShakeMoveAt = -999;
  const faceShakeReversals = [];
  let tiredPreviewActive = false;
  let drunkPreviewActive = false;
  let laughPreviewActive = false;
  let smoothedSpeed = 0;

  function startHit(force = false, preview = false) {
    if (!actions.hit) return false;
    turnBlendActive = false;
    reboundGoal = null;
    edgeWaitForMove = false;
    tiredPreviewActive = false;
    drunkPreviewActive = false;
    laughPreviewActive = false;
    fightPreviewActive = false;
    hitPreviewActive = preview;
    pendingArrivalAction = null;
    pendingFaceTarget = null;
    idleLaughTimer = 0;
    idleTime = 0;
    cursorStillSec = 0;
    cursorMovedWhileIdle = false;
    vel.set(0, 0, 0);
    smoothedSpeed = 0;
    faceShakeReversals.length = 0;
    lastFaceShakeDir = 0;
    lastFaceShakeX = null;
    lastFaceShakeMoveAt = -999;
    hitCooldownUntil = elapsed + (assets.clips.hit?.duration || 2.0) + FACE_HIT.cooldownSec;
    const dx = cursorWorld.x - characterGroup.position.x;
    const maxTurnRad = THREE.MathUtils.degToRad(FACE_HIT.turnTowardMaxDeg);
    if (Math.abs(dx) > 0.01) {
      targetYaw = THREE.MathUtils.clamp(Math.atan2(dx, Math.max(charHeight * 0.4, 0.35)), -maxTurnRad, maxTurnRad);
    } else {
      targetYaw = 0;
    }
    reactions.clearLookAngles();
    console.log(`[TRIGGER HIT] preview=${preview} cooldownUntil=${hitCooldownUntil.toFixed(2)}`);
    return setState('hit', { force, startTime: 0, fadeDur: FACE_HIT.crossfade });
  }

  function checkFaceShake(clientX, clientY) {
    while (faceShakeReversals.length && elapsed - faceShakeReversals[0] > FACE_HIT.windowSec) {
      faceShakeReversals.shift();
    }
    const allowedState = currentKey === 'idle' || currentKey === 'laugh' || currentKey === 'fight';
    if (
      !FEATURES.enableFaceHit ||
      !actions.hit ||
      !allowedState ||
      prefersReduced ||
      introProgress < 0.85 ||
      isCrumbled ||
      elapsed < hitCooldownUntil
    ) {
      lastFaceShakeX = null;
      lastFaceShakeDir = 0;
      faceShakeReversals.length = 0;
      return false;
    }
    const hp = getLiveHeadPx();
    const headDistPx = Math.hypot(clientX - hp.x, clientY - hp.y);
    if (headDistPx > scaledPx(FACE_HIT.radiusPx)) {
      lastFaceShakeX = null;
      lastFaceShakeDir = 0;
      faceShakeReversals.length = 0;
      return false;
    }
    if (lastFaceShakeX !== null) {
      const dx = clientX - lastFaceShakeX;
      if (Math.abs(dx) >= Math.max(1.5, scaledPx(2))) {
        lastFaceShakeMoveAt = elapsed;
        const dir = Math.sign(dx);
        if (lastFaceShakeDir !== 0 && dir !== lastFaceShakeDir) {
          faceShakeReversals.push(elapsed);
          while (faceShakeReversals.length && elapsed - faceShakeReversals[0] > FACE_HIT.windowSec) {
            faceShakeReversals.shift();
          }
          if (faceShakeReversals.length >= FACE_HIT.shakeCount) {
            startHit(true, false);
            return true;
          }
        }
        lastFaceShakeDir = dir;
        lastFaceShakeX = clientX;
      }
    } else {
      lastFaceShakeX = clientX;
      lastFaceShakeMoveAt = elapsed;
    }
    return false;
  }

  function isActivelyNearHeadForShake() {
    if (!FEATURES.enableFaceHit || !actions.hit || !ptr.hasMoved || elapsed < hitCooldownUntil) return false;
    if (elapsed - lastFaceShakeMoveAt > 0.35) return false;
    const hp = getLiveHeadPx();
    return Math.hypot(cursorPx.x - hp.x, cursorPx.y - hp.y) <= scaledPx(FACE_HIT.radiusPx);
  }

  function stopFightToIdle(reason) {
    if (currentKey !== 'fight') return;
    console.log(`[EXIT FIGHT] ${reason} -> idle`);
    fightPreviewActive = false;
    actionLocked = false;
    busyUntil = 0;
    cursorMovedWhileIdle = false;
    cursorStillSec = 0;
    wasIdleForFight = true;
    idleTime = 0;
    idleLaughTimer = 0;
    setState('idle', { force: true, fadeDur: FIGHT.crossfade });
  }

  function startLaugh(force = false, preview = false) {
    if (!actions.laugh) return false;
    turnBlendActive = false;
    reboundGoal = null;
    edgeWaitForMove = false;
    tiredPreviewActive = false;
    drunkPreviewActive = false;
    fightPreviewActive = false;
    laughPreviewActive = preview;
    idleLaughTimer = 0;
    vel.set(0, 0, 0);
    smoothedSpeed = 0;
    targetYaw = 0;
    reactions.clearLookAngles();
    const started = setState('laugh', { force, startTime: 0, fadeDur: IDLE_LAUGH.crossfade });
    if (started) runSound.playLaughOnce();
    return started;
  }

  function startChangeDirection(dirX, dirY, force = false) {
    changeDirStartVel.copy(vel);
    changeDirElapsed = 0;
    changeDirStartYaw = smoothYaw;
    const len = Math.hypot(dirX, dirY) || 1;
    changeDirTargetDir.set(dirX / len, dirY / len);
    changeDirTargetYaw = Math.atan2(changeDirTargetDir.x, Math.max(0.28, Math.abs(changeDirTargetDir.y) * 0.45));
    changeDirDeltaYaw = shortestAngleDelta(changeDirStartYaw, changeDirTargetYaw);
    changeDirCooldownUntil = elapsed + CHANGE_DIRECTION.cooldownSec;
    moveDirHistory.length = 0;
    reboundGoal = null;
    pendingArrivalAction = null;
    turnBlendActive = false;
    // Hand ownership of yaw to characterGroup immediately with zero snap
    characterGroup.rotation.y = changeDirStartYaw;
    assets.root.rotation.y = 0;
    reactions.clearLookAngles();
    return setState('changeDir', {
      force,
      startTime: CHANGE_DIRECTION.startTime,
      timeScale: CHANGE_DIRECTION.timeScale,
      fadeDur: CHANGE_DIRECTION.crossfade
    });
  }

  // Screen-space smoothed cursor velocity for head-pass Football_Catch prediction
  const cursorPx = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
  const cursorVelPx = { x: 0, y: 0 };
  let lastMovePerf = performance.now();

  let targetYaw = 0;
  let smoothYaw = 0;
  let introProgress = prefersReduced ? 1.0 : 0.0;
  let crumble = 0.0;
  let isCrumbled = false;
  let aimMode = false;

  const ptr = {
    lastInputSec: 0,
    hasMoved: false,
    leftDown: false,
    leftDownAt: 0,
    holdSwingActive: false
  };

  let singleClickTimer = null;
  let lastClickTime = 0;
  const pendingClickWorld = new THREE.Vector3();

  function markActive() {
    ptr.lastInputSec = elapsed;
    if (isCrumbled && !prefersReduced) {
      isCrumbled = false;
      aimMode = false;
      pendingArrivalAction = null;
      goalPos.copy(characterGroup.position);
      vel.set(0, 0, 0);
      if (actions.standUp) {
        setState('standUp', { force: true });
      } else {
        setState('idle');
      }
    }
  }

  function handlePointerMove(clientX, clientY) {
    const nowPerf = performance.now();
    const moveDt = Math.max(0.008, Math.min(0.1, (nowPerf - lastMovePerf) / 1000));
    if (ptr.hasMoved) {
      const ivx = (clientX - cursorPx.x) / moveDt;
      const ivy = (clientY - cursorPx.y) / moveDt;
      const sDamp = 1 - Math.exp(-moveDt * 14.0);
      cursorVelPx.x += (ivx - cursorVelPx.x) * sDamp;
      cursorVelPx.y += (ivy - cursorVelPx.y) * sDamp;
    }
    cursorPx.x = clientX;
    cursorPx.y = clientY;
    lastMovePerf = nowPerf;
    const rawW = screenToWorldOnPlane(clientX, clientY, tmpPointerWorld);
    prevCursorWorld.copy(cursorWorld);
    cursorWorld.set(rawW.x, rawW.y, 0);

    // Check head-shake trigger BEFORE fight-exit or actionLocked guards so idle/laugh/fight stop immediately
    const faceHitTriggered = checkFaceShake(clientX, clientY);
    if (faceHitTriggered) {
      ptr.hasMoved = true;
      markActive();
      return;
    }

    const movedSinceAnchorPx = Math.hypot(clientX - cursorStillAnchorPx.x, clientY - cursorStillAnchorPx.y);
    if (movedSinceAnchorPx > scaledPx(FIGHT.stillMovePx)) {
      cursorStillAnchorPx.x = clientX;
      cursorStillAnchorPx.y = clientY;
      cursorStillSec = 0;
      if (currentKey === 'idle') {
        cursorMovedWhileIdle = true;
        idleMovedSinceCycle = true;
      } else if (currentKey === 'fight' && !isActivelyNearHeadForShake()) {
        stopFightToIdle(`cursor moved ${Math.round(movedSinceAnchorPx)}px`);
      }
    }
    if (edgeWaitForMove && Math.hypot(clientX - edgeCursorPx.x, clientY - edgeCursorPx.y) > 25) {
      edgeWaitForMove = false;
    }

    const prevDistToChar = prevCursorWorld.distanceTo(characterGroup.position);
    const curDistToChar = cursorWorld.distanceTo(characterGroup.position);
    const jumpWorld = cursorWorld.distanceTo(prevCursorWorld);
    const rushingIn = ptr.hasMoved && jumpWorld > 0.48 && curDistToChar < prevDistToChar && curDistToChar < 1.35;

    ptr.hasMoved = true;
    tiredPreviewActive = false;
    drunkPreviewActive = false;
    laughPreviewActive = false;
    fightPreviewActive = false;
    markActive();
    reactions.recordCursorMotion(clientX, clientY, performance.now() / 1000, prefersReduced || introProgress < 0.85 || actionLocked || isCrumbled);

    if (prefersReduced || introProgress < 0.85 || actionLocked || isCrumbled || crumble >= CRUMBLE.moveResumeThreshold || ptr.holdSwingActive) {
      return;
    }

    // Right-click aim mode tracks cursor in place without running away
    if (aimMode) {
      targetYaw = Math.atan2(cursorWorld.x - characterGroup.position.x, 1.4) * 1.15;
      return;
    }

    // Fast cursor rushing directly at him -> Dodge! (gated by FEATURES.enableDodge)
    if (FEATURES.enableDodge && rushingIn && actions.dodge) {
      pendingArrivalAction = null;
      goalPos.copy(characterGroup.position);
      vel.set(0, 0, 0);
      targetYaw = Math.atan2(cursorWorld.x - characterGroup.position.x, 1.0) * 0.5;
      setState('dodge');
      return;
    }

    // Otherwise set travel goal cleanly to chest-aligned cursor position
    if (!pendingArrivalAction) {
      updateChestGoalFromCursor();
    }
  }

  function scheduleRunTo(x, y, onArrive = null, faceSpot = null) {
    const c = clampToBounds(x, y);
    goalPos.set(c.x, c.y, 0);
    pendingArrivalAction = onArrive;
    pendingFaceTarget = faceSpot ? faceSpot.clone() : null;
    aimMode = false;
  }

  function handlePrimaryClick(clientX, clientY) {
    if (!FEATURES.enableClickCatch && !FEATURES.enableDoubleClickKick) return;
    if (prefersReduced || introProgress < 0.75) return;
    const rawW = screenToWorldOnPlane(clientX, clientY, tmpClickWorld);
    const clamped = clampToBounds(rawW.x, rawW.y);
    cursorWorld.set(clamped.x, clamped.y, 0);
    markActive();
    if (actionLocked) return;

    aimMode = false;
    const now = performance.now();
    if (FEATURES.enableDoubleClickKick && now - lastClickTime <= DOUBLE_CLICK_WAIT_MS) {
      // Double click -> run to just short of spot, face it, then Drop Kick!
      if (singleClickTimer) {
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
      }
      lastClickTime = 0;

      const kickSpot = new THREE.Vector3(clamped.x, clamped.y, 0);
      const fromChar = kickSpot.clone().sub(characterGroup.position);
      const dist = fromChar.length();
      let stopX = clamped.x;
      let stopY = clamped.y;
      if (dist > kickStopShort) {
        fromChar.normalize();
        stopX = kickSpot.x - fromChar.x * kickStopShort;
        stopY = kickSpot.y - fromChar.y * kickStopShort;
      } else {
        // Already close -> step slightly back from kick spot or kick right in place
        stopX = characterGroup.position.x;
        stopY = characterGroup.position.y;
      }
      scheduleRunTo(stopX, stopY, 'kick', kickSpot);
    } else if (FEATURES.enableClickCatch) {
      // Wait for possible second click before treating as single click (Goalkeeper Catch)
      lastClickTime = now;
      pendingClickWorld.set(clamped.x, clamped.y, 0);
      if (singleClickTimer) clearTimeout(singleClickTimer);
      singleClickTimer = setTimeout(() => {
        singleClickTimer = null;
        lastClickTime = 0;
        if (!actionLocked && !ptr.holdSwingActive && !isCrumbled && !aimMode) {
          scheduleRunTo(pendingClickWorld.x, pendingClickWorld.y, 'catch', null);
        }
      }, DOUBLE_CLICK_WAIT_MS);
    }
  }

  // Desktop mouse listeners (guarded until assets are ready and paused while Manual is open)
  window.addEventListener('pointermove', (e) => {
    if (!isReady || manualOpen || e.pointerType === 'touch') return;
    handlePointerMove(e.clientX, e.clientY);
  }, { passive: true });

  window.addEventListener('pointerdown', (e) => {
    if (!isReady || manualOpen || prefersReduced || e.pointerType === 'touch') return;
    const rawW = screenToWorldOnPlane(e.clientX, e.clientY, tmpClickWorld);
    const clamped = clampToBounds(rawW.x, rawW.y);
    cursorWorld.set(clamped.x, clamped.y, 0);
    markActive();

    if (e.button === 2 && FEATURES.enableRightClickAim) {
      // Right click -> stop immediately and aim continuously at cursor!
      if (singleClickTimer) {
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
      }
      pendingArrivalAction = null;
      pendingFaceTarget = null;
      goalPos.copy(characterGroup.position);
      vel.set(0, 0, 0);
      aimMode = true;
      targetYaw = Math.atan2(cursorWorld.x - characterGroup.position.x, 1.4) * 1.15;
      if (!actionLocked) setState('aim');
      return;
    }

    if (e.button === 0) {
      const charPx = worldToScreenPx(characterGroup.position);
      const clickDistPx = Math.hypot(e.clientX - charPx.x, e.clientY - charPx.y);
      const nearRadiusPx = (charHeight * FLINCH.nearHeightFrac) / Math.max(pxToWorld, 1e-5);
      if (introProgress >= 0.85 && !actionLocked && !isCrumbled && clickDistPx <= nearRadiusPx) {
        reactions.triggerFlinch(characterGroup.position.x >= cursorWorld.x ? 1 : -1);
      }
    }

    if (e.button === 0 && (FEATURES.enableHoldSwing || FEATURES.enableClickCatch || FEATURES.enableDoubleClickKick)) {
      ptr.leftDown = true;
      ptr.leftDownAt = performance.now();
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') return;
    if (suppressUnlockUp) {
      suppressUnlockUp = false;
      ptr.leftDown = false;
      return;
    }
    if (e.button === 0) {
      const heldMs = performance.now() - ptr.leftDownAt;
      ptr.leftDown = false;
      if (ptr.holdSwingActive) {
        ptr.holdSwingActive = false;
        if (!actionLocked && !aimMode) setState('idle');
      } else if (heldMs < HOLD_SWING_MS) {
        handlePrimaryClick(e.clientX, e.clientY);
      }
    }
  });

  window.addEventListener('contextmenu', (e) => {
    if (FEATURES.enableRightClickAim) e.preventDefault();
  });

  // Manual test trigger keys: T -> turn180, D -> changeDir, H -> toggle label; Esc closes Manual
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && manualOpen) {
      e.preventDefault();
      closeManual();
      return;
    }
    if (manualOpen) return;
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 't') {
      if (!actions.turn180) {
        console.error('[KEY T] turn180 clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY T] Playing turn180');
      const dir = Math.sign(-characterGroup.position.x || -1);
      turnReturnDir.set(dir, 0);
      turnHoldWorldYaw = smoothYaw;
      turnArmed = false;
      reboundGoal = null;
      edgeWaitForMove = false;
      tiredPreviewActive = false;
      drunkPreviewActive = false;
      setState('turn180', { force: true, startTime: 0 });
    } else if (k === 'd') {
      if (!actions.changeDir) {
        console.error('[KEY D] changeDir clip is not loaded');
        return;
      }
      const rx = Math.hypot(vel.x, vel.y) > 0.05 ? -vel.x : -Math.sin(smoothYaw || 0.001);
      const ry = Math.hypot(vel.x, vel.y) > 0.05 ? -vel.y : 0;
      console.log('[TRIGGER KEY D] Playing changeDir');
      edgeWaitForMove = false;
      tiredPreviewActive = false;
      drunkPreviewActive = false;
      startChangeDirection(rx, ry, true);
    } else if (k === 'r') {
      if (!actions.tired) {
        console.error('[KEY R] tired clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY R] Previewing tired');
      turnBlendActive = false;
      actionLocked = false;
      busyUntil = 0;
      reboundGoal = null;
      edgeWaitForMove = false;
      drunkPreviewActive = false;
      tiredPreviewActive = true;
      tiredTimeScale = 1.0;
      setState('tired', { force: true, timeScale: 1.0, fadeDur: TIRED.crossfade });
    } else if (k === 'k') {
      if (!actions.drunk) {
        console.error('[KEY K] drunk clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY K] Previewing drunk');
      turnBlendActive = false;
      actionLocked = false;
      busyUntil = 0;
      reboundGoal = null;
      edgeWaitForMove = false;
      tiredPreviewActive = false;
      laughPreviewActive = false;
      drunkPreviewActive = true;
      runTime = DRUNK.delaySec;
      idleTime = 0;
      drunkTimeScale = 1.0;
      setState('drunk', { force: true, timeScale: 1.0, fadeDur: DRUNK.crossfade });
    } else if (k === 'l') {
      if (!actions.laugh) {
        console.error('[KEY L] laugh clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY L] Previewing laugh');
      startLaugh(true, true);
    } else if (k === 'j') {
      if (!actions.fight) {
        console.error('[KEY J] fight clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY J] Previewing fight');
      turnBlendActive = false;
      actionLocked = false;
      busyUntil = 0;
      reboundGoal = null;
      edgeWaitForMove = false;
      tiredPreviewActive = false;
      drunkPreviewActive = false;
      laughPreviewActive = false;
      fightPreviewActive = true;
      cursorMovedWhileIdle = false;
      idleLaughTimer = 0;
      fightSide = characterGroup.position.x <= cursorWorld.x ? -1 : 1;
      targetYaw = fightSide < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      reactions.clearLookAngles();
      setState('fight', { force: true, startTime: 0, fadeDur: FIGHT.crossfade });
    } else if (k === 'z') {
      if (!actions.hit) {
        console.error('[KEY Z] hit clip is not loaded');
        return;
      }
      console.log('[TRIGGER KEY Z] Previewing hit');
      startHit(true, true);
    } else if (k === 'h') {
      debugVisible = !debugVisible;
      debugLabel.style.display = debugVisible ? 'block' : 'none';
    }
  });

  // Mobile touch ball pointer — drag the glowing cyan ball with your finger; it stays where released.
  // Only ball position drives the cursor on touch devices; holding it still counts as a resting cursor.
  function findTouchById(touchList, id) {
    for (let i = 0; i < touchList.length; i++) {
      if (touchList[i].identifier === id) return touchList[i];
    }
    return null;
  }

  function triggerNearFlinch(stageX, stageY) {
    if (!isReady || prefersReduced || introProgress < 0.85 || actionLocked || isCrumbled) return;
    const charPx = worldToScreenPx(characterGroup.position);
    const clickDistPx = Math.hypot(stageX - charPx.x, stageY - charPx.y);
    const nearRadiusPx = (charHeight * FLINCH.nearHeightFrac) / Math.max(pxToWorld, 1e-5);
    if (clickDistPx <= nearRadiusPx) {
      reactions.triggerFlinch(characterGroup.position.x >= cursorWorld.x ? 1 : -1);
    }
  }

  if (touchBallEl) {
    touchBallEl.addEventListener('touchstart', (e) => {
      if (!isReady || manualOpen || !device.isTouchDevice || !e.changedTouches.length) return;
      e.preventDefault();
      e.stopPropagation();
      const t = e.changedTouches[0];
      const sp = clientToStagePx(t.clientX, t.clientY);
      ballDragging = true;
      ballTouchId = t.identifier;
      ballDragOffX = ballX - sp.x;
      ballDragOffY = ballY - sp.y;
      touchBallEl.classList.add('is-dragging');
      markActive();
    }, { passive: false });

    touchBallEl.addEventListener('touchmove', (e) => {
      if (!isReady || manualOpen || !ballDragging) return;
      e.preventDefault();
      e.stopPropagation();
      const t = findTouchById(e.touches, ballTouchId) || e.touches[0];
      if (!t) return;
      const sp = clientToStagePx(t.clientX, t.clientY);
      const pos = setBallPosition(sp.x + ballDragOffX, sp.y + ballDragOffY);
      handlePointerMove(pos.x, pos.y);
    }, { passive: false });

    const releaseBall = (e) => {
      if (!ballDragging) return;
      if (e.changedTouches && ballTouchId !== null && !findTouchById(e.changedTouches, ballTouchId)) return;
      ballDragging = false;
      ballTouchId = null;
      touchBallEl.classList.remove('is-dragging');
      // Keep ball strictly where released (no snap-back)
      renderTouchBall();
    };
    touchBallEl.addEventListener('touchend', releaseBall, { passive: true });
    touchBallEl.addEventListener('touchcancel', releaseBall, { passive: true });
  }

  // Prevent scrolling / pinch-zoom on the canvas & stage (tapping near character outside the ball still flinches)
  canvas.addEventListener('touchstart', (e) => {
    if (!isReady || manualOpen || !e.touches.length) return;
    e.preventDefault();
    const t = e.touches[0];
    const sp = clientToStagePx(t.clientX, t.clientY);
    if (device.isTouchDevice) {
      // Allow grabbing slightly near the ball too; otherwise leave ball where it is
      if (Math.hypot(sp.x - ballX, sp.y - ballY) <= MOBILE.ballHitPx * 0.65) {
        ballDragging = true;
        ballTouchId = t.identifier;
        ballDragOffX = ballX - sp.x;
        ballDragOffY = ballY - sp.y;
        touchBallEl?.classList.add('is-dragging');
        markActive();
      } else {
        triggerNearFlinch(sp.x, sp.y);
      }
      return;
    }
    handlePointerMove(sp.x, sp.y);
    triggerNearFlinch(sp.x, sp.y);
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (!isReady || manualOpen || !e.touches.length) return;
    e.preventDefault();
    if (device.isTouchDevice) {
      if (!ballDragging) return;
      const t = findTouchById(e.touches, ballTouchId) || e.touches[0];
      if (!t) return;
      const sp = clientToStagePx(t.clientX, t.clientY);
      const pos = setBallPosition(sp.x + ballDragOffX, sp.y + ballDragOffY);
      handlePointerMove(pos.x, pos.y);
      return;
    }
    const sp = clientToStagePx(e.touches[0].clientX, e.touches[0].clientY);
    handlePointerMove(sp.x, sp.y);
  }, { passive: false });

  const endCanvasTouch = () => {
    if (ballDragging) {
      ballDragging = false;
      ballTouchId = null;
      touchBallEl?.classList.remove('is-dragging');
    }
  };
  canvas.addEventListener('touchend', endCanvasTouch, { passive: true });
  canvas.addEventListener('touchcancel', endCanvasTouch, { passive: true });
  window.addEventListener('pointercancel', () => {
    ptr.leftDown = false;
    endCanvasTouch();
  });
  // Block iOS Safari gesture pinch zoom
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });

  function handleViewportResize() {
    pixelRatio = Math.min(window.devicePixelRatio || 1, activeMaxDpr);
    renderer.setPixelRatio(pixelRatio);
    particleHuman.setPixelRatio(pixelRatio);
    updateViewportMetrics();
    particleHuman.setScatterBounds(visW, visH);
    const c = clampToBounds(characterGroup.position.x, characterGroup.position.y);
    characterGroup.position.set(c.x, c.y, 0);
    if (device.isTouchDevice) {
      const clampedBall = setBallPosition(ballX, ballY);
      cursorPx.x = clampedBall.x;
      cursorPx.y = clampedBall.y;
      screenToWorldOnPlane(clampedBall.x, clampedBall.y, cursorWorld);
      if (!pendingArrivalAction && !reboundGoal) {
        updateChestGoalFromCursor();
      }
    } else if (ptr.hasMoved) {
      screenToWorldOnPlane(cursorPx.x, cursorPx.y, cursorWorld);
      if (!pendingArrivalAction && !reboundGoal) {
        updateChestGoalFromCursor();
      }
    }
    if (prefersReduced && !contextLost) {
      characterGroup.updateMatrixWorld(true);
      particleHuman.update(elapsed, 1.0, 0.0, characterGroup.position.y - charHeight * 0.5, true);
      renderer.render(scene, camera);
    }
  }

  let resizeTimer = null;
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('orientationchange', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(handleViewportResize, 120);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleViewportResize);
  }

  // WebGL context loss & restoration recovery
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    showStatusOverlay('Graphics context paused', 'WebGL context was lost. Waiting for graphics to restore…', false);
  });

  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    hideStatusOverlay();
    particleHuman.refreshBoneTextures();
    handleViewportResize();
    lastTs = performance.now();
    if (!prefersReduced) {
      rafId = requestAnimationFrame(animate);
    } else {
      renderer.render(scene, camera);
    }
  });

  window.addEventListener('pagehide', () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    clearTimeout(resizeTimer);
    if (singleClickTimer) clearTimeout(singleClickTimer);
    mixer.stopAllAction();
    runSound.dispose();
    particleHuman.dispose();
    renderer.dispose();
  });

  let lastTs = performance.now();
  let fpsCount = 0;
  let fpsTime = 0;
  let avgFps = 0;
  let lowFpsAccum = 0;

  function animate(ts) {
    if (contextLost) return;
    if (manualOpen) {
      lastTs = ts;
      rafId = requestAnimationFrame(animate);
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    elapsed += dt;

    fpsCount++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      avgFps = Math.round(fpsCount / fpsTime);
      // Adaptive runtime safety net: only steps down after sustained low FPS post-intro (never on capable GPUs)
      if (!device.isWeakGpu && !gpuProbe.isSoftwareRenderer && introProgress >= 1.0 && avgFps < PERFORMANCE.lowFpsThreshold) {
        lowFpsAccum += fpsTime;
        if (lowFpsAccum >= PERFORMANCE.lowFpsWindowSec) {
          lowFpsAccum = 0;
          if (activeMaxDpr > PERFORMANCE.minDynamicDpr) {
            activeMaxDpr = Math.max(PERFORMANCE.minDynamicDpr, activeMaxDpr - 0.25);
            pixelRatio = Math.min(window.devicePixelRatio || 1, activeMaxDpr);
            renderer.setPixelRatio(pixelRatio);
            particleHuman.setPixelRatio(pixelRatio);
          } else if (particleHuman.getDrawScale() > PERFORMANCE.minDrawScale) {
            particleHuman.setDrawScale(Math.max(PERFORMANCE.minDrawScale, particleHuman.getDrawScale() - 0.15));
          }
        }
      } else {
        lowFpsAccum = 0;
      }
      fpsCount = 0;
      fpsTime = 0;
    }

    if (prefersReduced) {
      const floorY = characterGroup.position.y - charHeight * 0.5;
      particleHuman.update(elapsed, 1.0, 0.0, floorY);
      renderer.render(scene, camera);
      return;
    }

    // 8-second intro gather into body
    if (introProgress < 1.0) {
      introProgress = Math.min(1.0, introProgress + dt / INTRO_DURATION);
    }

    // Mouse held >= 230ms -> Swinging! (gated by FEATURES.enableHoldSwing)
    if (FEATURES.enableHoldSwing && ptr.leftDown && !ptr.holdSwingActive && !actionLocked && introProgress > 0.75) {
      if (performance.now() - ptr.leftDownAt >= HOLD_SWING_MS && actions.swing) {
        if (singleClickTimer) {
          clearTimeout(singleClickTimer);
          singleClickTimer = null;
        }
        pendingArrivalAction = null;
        goalPos.copy(characterGroup.position);
        vel.set(0, 0, 0);
        ptr.holdSwingActive = true;
        aimMode = false;
        setState('swing');
      }
    }

    // 1. Step AnimationMixer FIRST so bone poses advance before group movement & particle evaluation
    mixer.update(dt);

    // Release faded-out actions cleanly after crossfade finishes
    for (let i = fadingOut.length - 1; i >= 0; i--) {
      if (elapsed >= fadingOut[i].stopAt) {
        fadingOut[i].action.stop();
        fadingOut.splice(i, 1);
      }
    }

    // Start fading out one-time clips BEFORE they end so there is no frozen final frame
    if (actionLocked && oneShotKeys.has(currentKey) && currentAction) {
      if (currentKey === 'changeDir') {
        const exitTime = CHANGE_DIRECTION.endTime - CHANGE_DIRECTION.crossfade * CHANGE_DIRECTION.timeScale;
        if (currentAction.time >= Math.max(CHANGE_DIRECTION.startTime + 0.05, exitTime)) {
          finishCurrentAction('changeDir');
        }
      } else {
        const clipDur = assets.clips[currentKey]?.duration || 1.2;
        const lead = getExitFadeDuration(currentKey);
        if (currentAction.time >= Math.max(0.05, clipDur - lead)) {
          finishCurrentAction(currentKey);
        }
      }
    } else if (currentKey === 'idle' && !actionLocked && !isCrumbled && currentAction && actions.idle2) {
      // Short idle sequence (~3.5s total): Idle.fbx (1.5s) -> trimmed Idle 2.fbx look-around (2.0s) -> Laugh
      idleClipElapsed += dt;
      if (idleClipKey === 'idle' && idleClipElapsed >= IDLE_CYCLE.idle1DurSec) {
        advanceIdleClip();
      } else if (idleClipKey === 'idle2' && idleClipElapsed >= IDLE_CYCLE.idle2DurSec) {
        idleCycleCount = Math.max(idleCycleCount, 2);
        const curNearForFight =
          FEATURES.enableFight &&
          Boolean(actions.fight) &&
          ptr.hasMoved &&
          cursorMovedWhileIdle &&
          bodyDistPxCheck() <= scaledPx(FIGHT.enterPx);
        if (FEATURES.enableIdleLaugh && actions.laugh && introProgress >= 1.0 && !idleMovedSinceCycle && !curNearForFight) {
          console.log(`[TRIGGER LAUGH] idleCycleCount=${idleCycleCount} idleLaughTimer=${idleLaughTimer.toFixed(2)}`);
          startLaugh(false, false);
        } else {
          advanceIdleClip();
        }
      }
    } else if (currentKey === 'fight' && !actionLocked && currentAction && actions.fight2) {
      // Crossfade to the alternate fight clip just before this clip ends (without leaving 'fight' state)
      const clipDur = assets.clips[fightClipKey]?.duration || 2.13;
      if (currentAction.time >= Math.max(0.1, clipDur - FIGHT.cycleCrossfade)) {
        advanceFightClip();
      }
    }

    // Trigger punch sound once per hit timestamp inside Jab Cross.fbx & Fist Fight A.fbx
    if (currentKey === 'fight' && !manualOpen && !document.hidden && !actionLocked && currentAction) {
      const hitTimes = fightClipKey === 'fight2' ? AUDIO.fight2HitTimes : AUDIO.fightHitTimes;
      const ct = currentAction.time;
      for (let i = 0; i < hitTimes.length; i++) {
        if (!fightHitTriggered.has(i) && ct >= hitTimes[i]) {
          fightHitTriggered.add(i);
          runSound.playPunch();
        }
      }
    }

    // Re-arm edge turn only once the character leaves the edge margin band
    const rearmEps = charHeight * EDGE_MARGIN.turnBuffer;
    if (!turnArmed && !isAtEdgeMargin(characterGroup.position.x, characterGroup.position.y, rearmEps)) {
      turnArmed = true;
    }

    // Always keep the single target synced to the latest cursor/ball position (no forced rebound path)
    if (reboundGoal) reboundGoal = null;
    if (edgeWaitForMove) edgeWaitForMove = false;
    if (ptr.hasMoved && !pendingArrivalAction && !aimMode) {
      updateChestGoalFromCursor();
    }

    // 10s no movement -> crumble to floor beneath current character position (gated by FEATURES.enableIdleCrumble)
    const idleFor = elapsed - ptr.lastInputSec;
    if (FEATURES.enableIdleCrumble && introProgress >= 1.0 && !actionLocked && !ptr.leftDown && idleFor >= IDLE_CRUMBLE_SEC) {
      if (!isCrumbled) {
        isCrumbled = true;
        aimMode = false;
        pendingArrivalAction = null;
        goalPos.copy(characterGroup.position);
        vel.set(0, 0, 0);
        targetYaw = 0;
        if (currentKey !== 'idle') setState('idle');
      }
    }

    // Measure body-to-cursor distance every frame (from body, never fist) BEFORE any lock or preview!
    function bodyDistPxCheck() {
      if (!ptr.hasMoved) return 0;
      return Math.hypot(
        cursorWorld.x - characterGroup.position.x,
        cursorWorld.y - (characterGroup.position.y + stableChestOffsetY)
      ) / Math.max(pxToWorld, 1e-5);
    }
    const bodyDistPx = bodyDistPxCheck();

    // Stop fight immediately if cursor went beyond exitPx
    if (currentKey === 'fight' && ptr.hasMoved && bodyDistPx > scaledPx(FIGHT.exitPx)) {
      stopFightToIdle(`bodyDist=${Math.round(bodyDistPx)}px > ${Math.round(scaledPx(FIGHT.exitPx))}px`);
    }

    // Track fresh idle entry so arriving from a run NEVER triggers a fight
    if (currentKey === 'idle') {
      if (!wasIdleForFight) {
        wasIdleForFight = true;
        cursorMovedWhileIdle = false;
        cursorStillSec = 0;
        cursorStillAnchorPx.x = cursorPx.x;
        cursorStillAnchorPx.y = cursorPx.y;
      }
    } else {
      wasIdleForFight = false;
      if (currentKey !== 'fight') {
        cursorMovedWhileIdle = false;
      }
    }

    // Track cursor settle time for Fight trigger
    if (ptr.hasMoved) {
      cursorStillSec += dt;
    }

    // Interrupt Laughing immediately if the cursor moves away (unless actively shaking near his head)
    if (currentKey === 'laugh' && actionLocked && !laughPreviewActive && ptr.hasMoved && introProgress >= 0.88 && !isActivelyNearHeadForShake()) {
      updateChestGoalFromCursor();
      const lDist = Math.hypot(goalPos.x - characterGroup.position.x, goalPos.y - characterGroup.position.y);
      if (lDist > runStartDist) {
        console.log(`[INTERRUPT LAUGH] cursor dist=${lDist.toFixed(2)} -> run`);
        actionLocked = false;
        busyUntil = 0;
        idleLaughTimer = 0;
        idleTime = 0;
        reactions.resetLookFade(IDLE_LAUGH.lookFadeInSec);
        setState('run', { force: true, fadeDur: IDLE_LAUGH.crossfade, timeScale: Math.max(0.45, runTimeScale) });
      }
    }

    // Single runTime/idleTime update:
    // - Pause runTime during turn180, changeDir, fight, and laugh (never reset)
    // - Add dt while moving in run or tired state
    // - Reset runTime ONLY after being idle for >= DRUNK.idleResetSec
    // - Trigger Laughing.fbx once per 3s of continuous idle (never during fight)
    if (currentKey === 'idle' && !actionLocked && !tiredPreviewActive && !drunkPreviewActive && !fightPreviewActive) {
      idleTime += dt;
      if (idleTime >= DRUNK.idleResetSec) {
        runTime = 0;
      }
      const nearForFight =
        FEATURES.enableFight &&
        Boolean(actions.fight) &&
        ptr.hasMoved &&
        cursorMovedWhileIdle &&
        bodyDistPx <= scaledPx(FIGHT.enterPx);
      if (FEATURES.enableIdleLaugh && actions.laugh && introProgress >= 1.0 && !nearForFight) {
        idleLaughTimer += dt;
        // Laugh only after BOTH Idle.fbx and Idle 2.fbx have played once and cursor stayed unmoved
        const bothIdlesPlayed = actions.idle2 ? idleCycleCount >= 2 : idleLaughTimer >= IDLE_LAUGH.delaySec;
        if (bothIdlesPlayed && !idleMovedSinceCycle) {
          console.log(`[TRIGGER LAUGH] idleCycleCount=${idleCycleCount} idleLaughTimer=${idleLaughTimer.toFixed(2)}`);
          startLaugh(false, false);
        }
      } else if (nearForFight) {
        idleLaughTimer = 0;
      }
    } else if (currentKey === 'turn180' || currentKey === 'changeDir' || currentKey === 'drunkTurnLeft' || currentKey === 'drunkTurnRight' || currentKey === 'laugh' || currentKey === 'fight' || currentKey === 'hit') {
      idleTime = 0;
      idleLaughTimer = 0;
    } else if ((currentKey === 'run' || currentKey === 'tired') && !actionLocked && !tiredPreviewActive && !drunkPreviewActive) {
      idleTime = 0;
      idleLaughTimer = 0;
      if (smoothedSpeed > minMoveSpeed) {
        runTime += dt;
      }
    } else if (currentKey === 'drunk') {
      idleTime = 0;
      idleLaughTimer = 0;
    }

    // Smooth locomotion with strict priority:
    //   1. turn180 (screen sides/corners)
    //   2. changeDir (sudden reversal while running)
    //   3. fight (ONLY when already idle, cursor moved near body after becoming idle, <= enterPx for settleDelaySec)
    //   4. drunk / tired (drunk outranks tired when runTime >= 5s)
    //   5. run (cursor away)
    //   6. laugh (3s idle, never while fighting)
    //   7. idle (cursor reached)
    if (currentKey === 'fight') {
      // Stay completely stationary while fighting; only turn left or right to face the cursor
      vel.set(0, 0, 0);
      smoothedSpeed = 0;
      if (ptr.hasMoved && Math.abs(cursorWorld.x - characterGroup.position.x) > 0.005) {
        fightSide = characterGroup.position.x <= cursorWorld.x ? -1 : 1;
      }
      targetYaw = fightSide < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
    } else if ((tiredPreviewActive && currentKey === 'tired') || (drunkPreviewActive && currentKey === 'drunk')) {
      vel.multiplyScalar(Math.exp(-dt * TIRED.speedEaseRate));
      smoothedSpeed += (Math.hypot(vel.x, vel.y) - smoothedSpeed) * (1 - Math.exp(-dt * TIRED.speedEaseRate));
    } else if (introProgress >= 0.88 && !actionLocked && !isCrumbled && crumble < CRUMBLE.moveResumeThreshold && !aimMode && !ptr.holdSwingActive) {
      if (!pendingArrivalAction && !reboundGoal && !edgeWaitForMove && ptr.hasMoved) {
        updateChestGoalFromCursor();
      }
      const canStartFight =
        FEATURES.enableFight &&
        Boolean(actions.fight) &&
        currentKey === 'idle' &&
        cursorMovedWhileIdle &&
        ptr.hasMoved &&
        bodyDistPx <= scaledPx(FIGHT.enterPx) &&
        cursorStillSec >= FIGHT.settleDelaySec;

      if (canStartFight) {
        vel.set(0, 0, 0);
        smoothedSpeed = 0;
        fightSide = characterGroup.position.x <= cursorWorld.x ? -1 : 1;
        targetYaw = fightSide < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        reactions.clearLookAngles();
        console.log(`[TRIGGER FIGHT] side=${fightSide < 0 ? 'LEFT' : 'RIGHT'} bodyDist=${Math.round(bodyDistPx)}px`);
        setState('fight', { startTime: 0, fadeDur: FIGHT.crossfade });
      }

      if (currentKey !== 'fight') {
      const toGoalX = goalPos.x - characterGroup.position.x;
      const toGoalY = goalPos.y - characterGroup.position.y;
      const dist = Math.hypot(toGoalX, toGoalY);

      const hasRunClip = Boolean(actions.run);
      const isLocomoting = currentKey === 'run' || currentKey === 'tired' || currentKey === 'drunk';
      const waitingToFight =
        FEATURES.enableFight &&
        Boolean(actions.fight) &&
        currentKey === 'idle' &&
        cursorMovedWhileIdle &&
        bodyDistPx <= scaledPx(FIGHT.enterPx);
      const shakingNearFace = currentKey === 'idle' && isActivelyNearHeadForShake();
      const wantsRun =
        hasRunClip &&
        !edgeWaitForMove &&
        !waitingToFight &&
        !shakingNearFace &&
        (isLocomoting ? dist > runStopDist : dist > runStartDist);

      // Compute edge-turn check (Priority 1: Turn 180)
      const edgeBand = charHeight * 0.14;
      const maxX = Math.max(0, visW * 0.5 - charHeight * EDGE_MARGIN.x);
      const maxY = Math.max(0, visH * 0.5 - charHeight * EDGE_MARGIN.y);
      const nearX = Math.abs(characterGroup.position.x) >= maxX - edgeBand && Math.sign(vel.x) === Math.sign(characterGroup.position.x);
      const nearY = Math.abs(characterGroup.position.y) >= maxY - edgeBand && Math.sign(vel.y) === Math.sign(characterGroup.position.y);
      const atEdge = nearX || nearY || isAtEdgeMargin(characterGroup.position.x, characterGroup.position.y, edgeBand);
      const wantsTurn180 =
        FEATURES.enableTurn180 &&
        Boolean(actions.turn180) &&
        isLocomoting &&
        !reboundGoal &&
        wantsRun &&
        atEdge &&
        turnArmed &&
        smoothedSpeed >= maxRunSpeed * 0.25 &&
        (nearX || nearY);

      if (wantsTurn180) {
        tiredFarElapsed = 0;
        let rx = 0;
        let ry = 0;
        if (nearX) rx = -Math.sign(characterGroup.position.x);
        if (nearY) ry = -Math.sign(characterGroup.position.y);
        if (rx === 0 && ry === 0) {
          rx = -Math.sign(vel.x || 1);
        }
        const rLen = Math.hypot(rx, ry) || 1;
        turnReturnDir.set(rx / rLen, ry / rLen);
        turnArmed = false;
        edgeCursorPx.x = cursorPx.x;
        edgeCursorPx.y = cursorPx.y;
        if (currentKey === 'drunk') {
          if (elapsed >= drunkTurnCooldownUntil && actions.drunkTurnLeft) {
            const inwardYaw = Math.atan2(turnReturnDir.x, Math.max(0.28, Math.abs(turnReturnDir.y) * 0.45));
            startDrunkTurn(turnReturnDir.x, turnReturnDir.y, shortestAngleDelta(smoothYaw, inwardYaw), false);
          }
        } else {
          turnHoldWorldYaw = smoothYaw;
          console.log(`[TRIGGER TURN180] pos=[${characterGroup.position.x.toFixed(2)}, ${characterGroup.position.y.toFixed(2)}] return=[${turnReturnDir.x.toFixed(2)}, ${turnReturnDir.y.toFixed(2)}]`);
          setState('turn180', { startTime: 0 });
        }
      } else if (wantsRun) {
        const cursorAtEdge = isAtEdgeMargin(goalPos.x, goalPos.y, edgeBand);
        const cursorDist = dist;

        if (cursorAtEdge && cursorDist <= runStopDist && smoothedSpeed < maxRunSpeed * 0.25) {
          tiredFarElapsed = 0;
          targetYaw = 0;
          setState('idle');
        } else {
          // Prune movement direction history to CHANGE_DIRECTION.windowSec
          while (moveDirHistory.length && elapsed - moveDirHistory[0].t > CHANGE_DIRECTION.windowSec) {
            moveDirHistory.shift();
          }

          // Priority 2: Change Direction
          const cosThresh = Math.cos(THREE.MathUtils.degToRad(CHANGE_DIRECTION.angleDeg));
          const dirX = toGoalX / dist;
          const dirY = toGoalY / dist;
          const moveLen = Math.hypot(vel.x, vel.y);
          const moveDirX = moveLen > 0.001 ? vel.x / moveLen : dirX;
          const moveDirY = moveLen > 0.001 ? vel.y / moveLen : dirY;
          const dotNow = moveDirX * dirX + moveDirY * dirY;
          let recentOpposite = false;
          for (let i = moveDirHistory.length - 1; i >= 0; i--) {
            const s = moveDirHistory[i];
            if (s.dx * dirX + s.dy * dirY <= cosThresh) {
              recentOpposite = true;
              break;
            }
          }
          const cursorMovedRecently = (performance.now() - lastMovePerf) / 1000 <= CHANGE_DIRECTION.windowSec;
          const minTriggerSpeed = maxRunSpeed * CHANGE_DIRECTION.minSpeedMult;
          const minTriggerDist = pxToWorld * scaledPx(CHANGE_DIRECTION.minDistPx);
          const drunkTargetYaw = Math.atan2(dirX, Math.max(0.28, Math.abs(dirY) * 0.45));
          const drunkDeltaYaw = shortestAngleDelta(smoothYaw, drunkTargetYaw);
          if (
            currentKey === 'drunk' &&
            actions.drunkTurnLeft &&
            !reboundGoal &&
            elapsed >= drunkTurnCooldownUntil &&
            dist >= minTriggerDist &&
            Math.abs(drunkDeltaYaw) > THREE.MathUtils.degToRad(DRUNK_TURN.angleDeg)
          ) {
            tiredFarElapsed = 0;
            startDrunkTurn(dirX, dirY, drunkDeltaYaw, false);
          } else if (
            FEATURES.enableChangeDirection &&
            actions.changeDir &&
            currentKey !== 'drunk' &&
            isLocomoting &&
            !reboundGoal &&
            elapsed >= changeDirCooldownUntil &&
            smoothedSpeed >= minTriggerSpeed &&
            dist >= minTriggerDist &&
            cursorMovedRecently &&
            (dotNow <= cosThresh || recentOpposite)
          ) {
            tiredFarElapsed = 0;
            console.log(`[TRIGGER CHANGE_DIR] dot=${dotNow.toFixed(2)} speed=${smoothedSpeed.toFixed(2)} dist=${dist.toFixed(2)}`);
            startChangeDirection(dirX, dirY, false);
          } else {
            // Priority 3: Drunk run (outranks tired once runTime >= 5s; stays drunk across turns)
            const wantsDrunk =
              FEATURES.enableDrunkRun &&
              Boolean(actions.drunk) &&
              runTime >= DRUNK.delaySec;

            // Priority 4: Tired (hysteresis: enter > 50% width for > 0.5s, exit < 30% width)
            const tiredEnterDist = visW * TIRED.enterWidthFrac;
            const tiredExitDist = visW * TIRED.exitWidthFrac;
            if (dist > tiredEnterDist) {
              tiredFarElapsed += dt;
            } else {
              tiredFarElapsed = 0;
            }
            const wantsTired =
              FEATURES.enableTired &&
              Boolean(actions.tired) &&
              !reboundGoal &&
              (currentKey === 'tired'
                ? dist >= tiredExitDist
                : tiredFarElapsed > TIRED.enterDelaySec);

            const targetLocomotion = wantsDrunk ? 'drunk' : (wantsTired ? 'tired' : 'run');
            if (currentKey !== targetLocomotion) {
              if (targetLocomotion === 'drunk') {
                console.log(`[TRIGGER DRUNK] runTime=${runTime.toFixed(2)}`);
              }
              const enterScale = targetLocomotion === 'drunk'
                ? Math.max(DRUNK.minTimeScale, drunkTimeScale)
                : (targetLocomotion === 'tired' ? Math.max(TIRED.minTimeScale, tiredTimeScale) : Math.max(0.45, runTimeScale));
              setState(targetLocomotion, { timeScale: enterScale });
            }

            if (currentKey === 'run' || currentKey === 'tired' || currentKey === 'drunk') {
              if (smoothedSpeed >= minTriggerSpeed && moveLen > 0.001) {
                moveDirHistory.push({ t: elapsed, dx: moveDirX, dy: moveDirY });
              }
              let steerX = dirX;
              let steerY = dirY;
              if (currentKey === 'drunk') {
                // Slight side-to-side weave perpendicular to travel path, tapered off near cursor
                const perpX = -dirY;
                const perpY = dirX;
                const weaveFade = THREE.MathUtils.clamp(dist / Math.max(slowDownDist * 1.4, 0.01), 0, 1);
                const weave = Math.sin(elapsed * Math.PI * 2 * DRUNK.weaveFreqHz) * DRUNK.weaveAmp * weaveFade;
                steerX = dirX + perpX * weave;
                steerY = dirY + perpY * weave;
                const sLen = Math.hypot(steerX, steerY) || 1;
                steerX /= sLen;
                steerY /= sLen;
              }

              const activeMaxSpeed = currentKey === 'tired'
                ? maxRunSpeed * TIRED.speedMult
                : (currentKey === 'drunk' ? maxRunSpeed * DRUNK.speedMult : maxRunSpeed);
              const slowFactor = THREE.MathUtils.clamp(dist / Math.max(slowDownDist, 0.001), 0, 1);
              const easedSlow = slowFactor * slowFactor * (3 - 2 * slowFactor);
              const desiredSpeed = Math.min(activeMaxSpeed, Math.max(dist * FOLLOW.speedSlope, activeMaxSpeed * easedSlow));
              const accel = currentKey === 'tired'
                ? TIRED.speedEaseRate
                : (dist < slowDownDist ? FOLLOW.accelNear : FOLLOW.accelFar);
              // Smooth ONLY scalar speed; always steer straight along the live target direction (no curving / trail following)
              const sd = 1 - Math.exp(-dt * accel);
              smoothedSpeed += (desiredSpeed - smoothedSpeed) * sd;
              vel.set(steerX * smoothedSpeed, steerY * smoothedSpeed, 0);

              // Below small speed while near stop threshold -> halt cleanly & crossfade to idle
              if (smoothedSpeed < minMoveSpeed && dist < runStartDist) {
                tiredFarElapsed = 0;
                targetYaw = 0;
                setState('idle');
              } else {
                const stepX = vel.x * dt;
                const stepY = vel.y * dt;
                if (Math.hypot(stepX, stepY) >= dist) {
                  characterGroup.position.x = goalPos.x;
                  characterGroup.position.y = goalPos.y;
                  vel.set(0, 0, 0);
                  smoothedSpeed *= Math.exp(-dt * FOLLOW.accelNear);
                } else {
                  characterGroup.position.x += stepX;
                  characterGroup.position.y += stepY;
                }
                const clampedPos = clampToBounds(characterGroup.position.x, characterGroup.position.y);
                characterGroup.position.x = clampedPos.x;
                characterGroup.position.y = clampedPos.y;

                // Ease clip timeScale smoothly to actual ground speed / natural clip speed (no sliding!)
                if (currentKey === 'tired') {
                  const targetScale = THREE.MathUtils.clamp(
                    smoothedSpeed / Math.max(naturalTiredSpeed, 0.01),
                    TIRED.minTimeScale,
                    TIRED.maxTimeScale
                  );
                  tiredTimeScale += (targetScale - tiredTimeScale) * (1 - Math.exp(-dt * 8.0));
                  actions.tired.setEffectiveTimeScale(tiredTimeScale);
                } else if (currentKey === 'drunk') {
                  const targetScale = THREE.MathUtils.clamp(
                    smoothedSpeed / Math.max(naturalDrunkSpeed, 0.01),
                    DRUNK.minTimeScale,
                    DRUNK.maxTimeScale
                  );
                  drunkTimeScale += (targetScale - drunkTimeScale) * (1 - Math.exp(-dt * 8.0));
                  actions.drunk.setEffectiveTimeScale(drunkTimeScale);
                } else {
                  const targetScale = THREE.MathUtils.clamp(smoothedSpeed / Math.max(naturalRunSpeed, 0.01), 0.35, 2.2);
                  runTimeScale += (targetScale - runTimeScale) * (1 - Math.exp(-dt * 10.0));
                  actions.run.setEffectiveTimeScale(runTimeScale);
                }

                // Rotate smoothly toward movement direction
                targetYaw = Math.atan2(steerX, Math.max(0.28, Math.abs(steerY) * 0.45));
              }
            }
          }
        }
      } else {
        tiredFarElapsed = 0;
        // Ease velocity smoothly to zero instead of stopping instantaneously
        vel.multiplyScalar(Math.exp(-dt * 9.0));
        smoothedSpeed += (Math.hypot(vel.x, vel.y) - smoothedSpeed) * (1 - Math.exp(-dt * 9.0));

        if (pendingArrivalAction === 'catch' && dist <= runStartDist) {
          pendingArrivalAction = null;
          targetYaw = 0;
          setState('catch');
        } else if (pendingArrivalAction === 'kick' && dist <= runStartDist) {
          const spot = pendingFaceTarget;
          pendingArrivalAction = null;
          pendingFaceTarget = null;
          if (spot) {
            targetYaw = Math.atan2(spot.x - characterGroup.position.x, 0.35);
          }
          setState('kick');
        } else if (currentKey !== 'idle') {
          targetYaw = 0;
          setState('idle');
        } else {
          targetYaw = 0;
        }
      }
      } // end if (currentKey !== 'fight')
    } else if ((currentKey === 'drunkTurnLeft' || currentKey === 'drunkTurnRight') && actionLocked && currentAction) {
      // Keep target synced to the latest cursor/ball position during the turn
      if (ptr.hasMoved) {
        updateChestGoalFromCursor();
        const gx = goalPos.x - characterGroup.position.x;
        const gy = goalPos.y - characterGroup.position.y;
        const gDist = Math.hypot(gx, gy);
        if (gDist > runStartDist) {
          drunkTurnTargetDir.set(gx / gDist, gy / gDist);
        }
      }
      // Gradually apply the clip's turn curve to the parent group (zero snap / zero double rotation)
      const u = sampleDrunkTurnFrac(currentAction.time);
      const newYaw = drunkTurnStartYaw + drunkTurnDeltaYaw * u;
      characterGroup.rotation.y = newYaw;
      smoothYaw = newYaw;
      assets.root.rotation.y = 0;
      const drunkMaxSpd = maxRunSpeed * DRUNK.speedMult;
      smoothedSpeed += (drunkMaxSpd - smoothedSpeed) * (1 - Math.exp(-dt * 8.0));
      vel.set(drunkTurnTargetDir.x * smoothedSpeed, drunkTurnTargetDir.y * smoothedSpeed, 0);
      drunkTimeScale = THREE.MathUtils.clamp(
        smoothedSpeed / Math.max(naturalDrunkSpeed, 0.01),
        DRUNK.minTimeScale,
        DRUNK.maxTimeScale
      );
      currentAction.setEffectiveTimeScale(drunkTimeScale);
      characterGroup.position.x += vel.x * dt;
      characterGroup.position.y += vel.y * dt;
      const clampedPos = clampToBounds(characterGroup.position.x, characterGroup.position.y);
      characterGroup.position.x = clampedPos.x;
      characterGroup.position.y = clampedPos.y;
    } else if (currentKey === 'changeDir' && actionLocked && currentAction) {
      // Short plant & push-off (~0.5s): parent group eases shortest-angle yaw over 0.35s, hips have zero yaw
      changeDirElapsed += dt;
      const rotU = THREE.MathUtils.clamp(changeDirElapsed / Math.max(0.01, CHANGE_DIRECTION.rotateDurSec), 0, 1);
      const rotEased = rotU * rotU * (3 - 2 * rotU);
      const newYaw = changeDirStartYaw + changeDirDeltaYaw * rotEased;
      characterGroup.rotation.y = newYaw;
      smoothYaw = newYaw;
      assets.root.rotation.y = 0;

      if (changeDirElapsed < CHANGE_DIRECTION.decelSec) {
        const decelFrac = 1.0 - changeDirElapsed / CHANGE_DIRECTION.decelSec;
        vel.copy(changeDirStartVel).multiplyScalar(decelFrac * decelFrac);
      } else {
        const totalDur = Math.max(0.05, (CHANGE_DIRECTION.endTime - CHANGE_DIRECTION.startTime) / CHANGE_DIRECTION.timeScale);
        const accelU = THREE.MathUtils.clamp((changeDirElapsed - CHANGE_DIRECTION.decelSec) / Math.max(0.05, totalDur - CHANGE_DIRECTION.decelSec), 0, 1);
        const s = accelU * accelU * (3 - 2 * accelU);
        const targetSpd = maxRunSpeed * s;
        vel.set(changeDirTargetDir.x * targetSpd, changeDirTargetDir.y * targetSpd, 0);
      }
      const speed = Math.hypot(vel.x, vel.y);
      smoothedSpeed += (speed - smoothedSpeed) * (1 - Math.exp(-dt * FOLLOW.accelNear));
      const targetScale = THREE.MathUtils.clamp(
        smoothedSpeed / Math.max(naturalRunSpeed, 0.01),
        CHANGE_DIRECTION.minExitRunTimeScale,
        2.2
      );
      runTimeScale += (targetScale - runTimeScale) * (1 - Math.exp(-dt * 10.0));
      characterGroup.position.x += vel.x * dt;
      characterGroup.position.y += vel.y * dt;
      const clampedPos = clampToBounds(characterGroup.position.x, characterGroup.position.y);
      characterGroup.position.x = clampedPos.x;
      characterGroup.position.y = clampedPos.y;
    } else {
      // Smoothly ease speed down during non-running actions (turn180, footballCatch, aim, etc.)
      vel.multiplyScalar(Math.exp(-dt * 8.0));
      smoothedSpeed += (Math.hypot(vel.x, vel.y) - smoothedSpeed) * (1 - Math.exp(-dt * 8.0));
      if (aimMode) {
        targetYaw = Math.atan2(cursorWorld.x - characterGroup.position.x, 1.2) * 1.15;
      }
    }

    const targetCrumble = isCrumbled ? 1.0 : 0.0;
    crumble += (targetCrumble - crumble) * (1 - Math.exp(-dt * (isCrumbled ? CRUMBLE.fallRate : CRUMBLE.reformRate)));

    // 2. Smooth rotation & blended hip-yaw handover (for turn180 only; changeDir rotates parent group directly)
    if (turnBlendActive) {
      turnBlendElapsed += dt;
      const rawB = Math.min(1.0, turnBlendElapsed / Math.max(0.01, turnBlendDur));
      const b = rawB * rawB * (3 - 2 * rawB);
      const groupAdded = turnBlendGroupDelta * b;
      characterGroup.rotation.y = turnBlendStartGroupYaw + groupAdded;
      smoothYaw = turnBlendHoldWorldYaw + groupAdded;
      assets.root.rotation.y = shortestAngleDelta(turnBlendStartGroupYaw, turnBlendHoldWorldYaw);
      if (hipsBone) {
        // Cancel residual clip hip yaw smoothly in lockstep with parent group takeover and crossfade weight
        const blendAction = actions[turnBlendClipKey];
        const wTurn = blendAction ? blendAction.getEffectiveWeight() : 0;
        hipEulerTmp.setFromQuaternion(hipsBone.quaternion, 'YXZ');
        hipEulerTmp.y = hipEulerTmp.y + (1 - b - wTurn) * turnBlendStartClipHipYaw;
        hipQuatTmp.setFromEuler(hipEulerTmp);
        hipsBone.quaternion.copy(hipQuatTmp);
      }
      if (rawB >= 1.0) {
        turnBlendActive = false;
      }
    } else if (currentKey !== 'turn180' && currentKey !== 'changeDir' && currentKey !== 'drunkTurnLeft' && currentKey !== 'drunkTurnRight') {
      smoothYaw += shortestAngleDelta(smoothYaw, targetYaw) * (1 - Math.exp(-dt * FOLLOW.turnSpeed));
      assets.root.rotation.y = shortestAngleDelta(characterGroup.rotation.y, smoothYaw);
    }

    // 2b. Procedural reactions applied AFTER mixer.update(dt) so bone deltas never accumulate
    characterGroup.updateMatrixWorld(true);
    reactions.update({
      dt,
      elapsed,
      currentKey,
      actionLocked,
      isCrumbled: isCrumbled || crumble >= CRUMBLE.moveResumeThreshold,
      hasMoved: ptr.hasMoved,
      smoothYaw,
      smoothedSpeed,
      maxRunSpeed,
      charHeight,
      cursorWorld,
      fightHandHeightWorld: characterGroup.position.y + charHeight * fightReachNorm.heightY
    });

    // 3. Refresh full group hierarchy matrices, THEN compute particle positions AFTER mixer + group + procedural bones updated
    characterGroup.updateMatrixWorld(true);
    const floorY = characterGroup.position.y - charHeight * 0.5;
    particleHuman.update(elapsed, introProgress, crumble, floorY, true);
    // Running sound plays during Running.fbx AND drunk run / drunk turns (looping seamlessly, unsteady wobble while drunk)
    const isDrunkFootstep =
      currentKey === 'drunk' ||
      currentKey === 'drunkTurnLeft' ||
      currentKey === 'drunkTurnRight';
    const playRunAudio =
      !manualOpen &&
      !document.hidden &&
      isReady &&
      introProgress >= 0.88 &&
      ((currentKey === 'run' && !actionLocked) || isDrunkFootstep) &&
      !isCrumbled &&
      smoothedSpeed > minMoveSpeed;
    const activeStepRate = isDrunkFootstep
      ? drunkTimeScale * AUDIO.drunkBaseRate * (1 + Math.sin(elapsed * 7.3) * Math.sin(elapsed * 2.9) * AUDIO.drunkRateVar)
      : runTimeScale * AUDIO.baseRate;
    runSound.update(playRunAudio, activeStepRate);
    // Fade laugh sound out over 0.2s if laugh is interrupted, leaves state, or clip ends while sound is longer
    if (currentKey !== 'laugh' || manualOpen || document.hidden) {
      runSound.stopLaugh();
    } else if (currentAction) {
      const laughDur = assets.clips.laugh?.duration || 9.77;
      if (currentAction.time >= Math.max(0.1, laughDur - 0.25)) {
        runSound.stopLaugh();
      }
    }
    updateDebugLabel();
    renderer.render(scene, camera);

    rafId = requestAnimationFrame(animate);
  }

  // Initial pose — sample stable rest-pose chest (mixamorig Spine2) offset once so run bounce doesn't jitter tracking
  mixer.update(0.016);
  characterGroup.updateMatrixWorld(true);
  if (chestBone) {
    chestBone.getWorldPosition(chestWorldTmp);
    chestNormOffsetY = (chestWorldTmp.y - characterGroup.position.y) / Math.max(charHeight, 0.001);
    stableChestOffsetY = charHeight * chestNormOffsetY;
  }
  particleHuman.update(0, introProgress, 0, -charHeight * 0.5, true);
  renderer.render(scene, camera);
  if (device.isTouchDevice) {
    setBallPosition(logicW * 0.5, logicH * 0.5);
    cursorPx.x = ballX;
    cursorPx.y = ballY;
    cursorStillAnchorPx.x = ballX;
    cursorStillAnchorPx.y = ballY;
    screenToWorldOnPlane(ballX, ballY, cursorWorld);
  }
  isReady = true;
  setLoaderProgress(100, 'Ready');
  hideLoader();
  if (!prefersReduced) {
    rafId = requestAnimationFrame(animate);
  }

  // Verification hook (diagnostic metadata only)
  window.__HUMAN__ = {
    getMeta: () => ({
      ...assets.meta,
      visW: Number(visW.toFixed(2)),
      visH: Number(visH.toFixed(2)),
      charHeight: Number(charHeight.toFixed(2)),
      heightFraction: Number((charHeight / visH).toFixed(3)),
      totalParticles: particleHuman.totalParticles,
      activeParticles: particleHuman.getActiveParticles(),
      drawScale: Number(particleHuman.getDrawScale().toFixed(2)),
      pixelRatio: Number(pixelRatio.toFixed(2)),
      qualityTier: device.qualityTier,
      isMobile: device.isMobile,
      isTouchDevice: device.isTouchDevice,
      rotatedPortrait,
      logicSize: [logicW, logicH],
      pxScale: Number(pxScale.toFixed(3)),
      ballPx: [Math.round(ballX), Math.round(ballY)],
      isWeakGpu: device.isWeakGpu,
      webglVersion: gpuProbe.webglVersion,
      bonesFound: {
        hips: Boolean(hipsBone),
        spine: Boolean(spineBone),
        spine1: Boolean(spine1Bone),
        chest: Boolean(chestBone),
        neck: Boolean(neckBone),
        head: Boolean(headBone),
        headTop: Boolean(headTopBone),
        leftShoulder: Boolean(leftShoulderBone),
        rightShoulder: Boolean(rightShoulderBone)
      }
    }),
    getState: () => {
      characterGroup.updateMatrixWorld(true);
      getHeadCenterWorld(headWorldTmp);
      const hp = worldToScreenPx(headWorldTmp);
      const cp = chestBone ? worldToScreenPx(chestBone.getWorldPosition(chestWorldTmp)) : { x: 0, y: 0 };
      const groupPx = worldToScreenPx(characterGroup.position);
      const rs = reactions.getState();
      const lfp = leftFistBone ? worldToScreenPx(leftFistBone.getWorldPosition(fistWorldTmp)) : { x: 0, y: 0 };
      const rfp = rightFistBone ? worldToScreenPx(rightFistBone.getWorldPosition(fistWorldTmp)) : { x: 0, y: 0 };
      return {
        elapsed: Number(elapsed.toFixed(2)),
        introProgress: Number(introProgress.toFixed(3)),
        currentAction: currentKey,
        clipFile: currentKey === 'idle'
          ? (assets.loadedFiles?.[idleClipKey] || null)
          : (currentKey === 'fight' ? (assets.loadedFiles?.[fightClipKey] || null) : (assets.loadedFiles?.[currentKey] || null)),
        idleClipKey,
        idleCycleCount,
        fightClipKey,
        fightCycleCount,
        hitCooldownRemaining: Number(Math.max(0, hitCooldownUntil - elapsed).toFixed(2)),
        faceShakeCount: faceShakeReversals.length,
        headDistPx: ptr.hasMoved
          ? Math.round((() => { const hp = getLiveHeadPx(); return Math.hypot(cursorPx.x - hp.x, cursorPx.y - hp.y); })())
          : 0,
        clipTime: currentAction ? Number(currentAction.time.toFixed(2)) : 0,
        actionLocked,
        aimMode,
        isCrumbled,
        crumble: Number(crumble.toFixed(3)),
        idleFor: Number((elapsed - ptr.lastInputSec).toFixed(2)),
        pendingArrivalAction,
        runTimeScale: Number(runTimeScale.toFixed(3)),
        tiredTimeScale: Number(tiredTimeScale.toFixed(3)),
        drunkTimeScale: Number(drunkTimeScale.toFixed(3)),
        runTime: Number(runTime.toFixed(2)),
        idleTime: Number(idleTime.toFixed(2)),
        idleLaughTimer: Number(idleLaughTimer.toFixed(2)),
        cursorStillSec: Number(cursorStillSec.toFixed(2)),
        bodyDistPx: Math.round(
          ptr.hasMoved
            ? Math.hypot(cursorWorld.x - characterGroup.position.x, cursorWorld.y - (characterGroup.position.y + stableChestOffsetY)) / Math.max(pxToWorld, 1e-5)
            : 0
        ),
        cursorMovedWhileIdle,
        fightSide,
        leftFistPx: [Math.round(lfp.x), Math.round(lfp.y)],
        rightFistPx: [Math.round(rfp.x), Math.round(rfp.y)],
        smoothedSpeed: Number(smoothedSpeed.toFixed(3)),
        naturalRunSpeed: Number(naturalRunSpeed.toFixed(3)),
        naturalDrunkSpeed: Number(naturalDrunkSpeed.toFixed(3)),
        ...rs,
        debugLabelVisible: debugVisible,
        rotatedPortrait,
        logicSize: [logicW, logicH],
        ballPx: [Math.round(ballX), Math.round(ballY)],
        ballDragging,
        manualOpen,
        runSound: runSound.getState(),
        groupPos: characterGroup.position.toArray().map((n) => Number(n.toFixed(2))),
        goalPos: goalPos.toArray().map((n) => Number(n.toFixed(2))),
        headPx: [Math.round(hp.x), Math.round(hp.y)],
        chestPx: [Math.round(cp.x), Math.round(cp.y)],
        groupPx: [Math.round(groupPx.x), Math.round(groupPx.y)],
        yawDeg: Number(THREE.MathUtils.radToDeg(shortestAngleDelta(0, smoothYaw)).toFixed(1)),
        avgFps
      };
    },
    skipIntro: () => { introProgress = 1.0; ptr.lastInputSec = elapsed; },
    triggerCrumble: () => { isCrumbled = true; ptr.lastInputSec = elapsed - (IDLE_CRUMBLE_SEC + 1); }
  };
}

init().catch((err) => {
  console.error('Failed to initialize Particle Human:', err);
  hideLoader();
  showStatusOverlay(
    'Unable to start Particle Human',
    err?.message || 'An unexpected error occurred while initializing the scene. Please refresh and try again.'
  );
});
