// Loads Mixamo FBX master skeleton & mesh from Idle.fbx (character.fbx is FBX 6100, skipped)
// plus core locomotion/action FBX clips (space or underscore filename variants supported).
// Normalises bone names against Idle.fbx's master skeleton, locks horizontal hip translation (X & Z)
// while preserving vertical Y motion, and calibrates Running.fbx natural stride speed.

import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { FEATURES } from './config.js';

export const MODEL_FILES = {
  idle: 'Idle.fbx',
  idle2: 'Idle 2.fbx',
  run: 'Running.fbx',
  turn180: 'Running Turn 180.fbx',
  changeDir: 'Change Direction.fbx',
  tired: 'Running Tired.fbx',
  drunk: 'Drunk Running Left Turn.fbx',
  fight: 'Jab Cross.fbx',
  fight2: 'Fist Fight A.fbx',
  hit: 'Zombie Reaction Hit.fbx',
  laugh: 'Laughing.fbx',
  lookBack: 'Look Over Shoulder.fbx',
  dodge: 'Dodging.fbx',
  catch: 'Goalkeeper Catch.fbx',
  kick: 'Drop Kick.fbx',
  swing: 'Swinging.fbx',
  aim: 'Rifle Aiming Idle.fbx',
  standUp: 'Standing Up.fbx'
};

// Candidate exact filenames in /models (handles space vs underscore variants)
const MODEL_CANDIDATES = {
  idle2: ['Idle 2.fbx', 'Idle (1).fbx', 'Idle_1.fbx'],
  turn180: ['Running Turn 180.fbx', 'Running_Turn_180_1.fbx'],
  changeDir: ['Change Direction.fbx', 'Change_Direction.fbx'],
  tired: ['Running Tired.fbx', 'Running_Tired.fbx'],
  drunk: ['Drunk Running Left Turn.fbx', 'Drunk_Running_Left_Turn.fbx'],
  fight: ['Jab Cross.fbx', 'Jab_Cross.fbx'],
  fight2: ['Fist Fight A.fbx', 'Fist_Fight_A.fbx'],
  hit: ['Zombie Reaction Hit.fbx', 'Zombie_Reaction_Hit.fbx']
};

// Measure furthest forward punching-hand reach (+Z) and vertical height (+Y) in normalized character heights
function measurePunchReach(master, clip) {
  const skelBones = master.children.find((c) => c.isSkinnedMesh)?.skeleton?.bones || [];
  const findB = (re) => skelBones.find((b) => re.test(b.name));
  const lHand = findB(/lefthandmiddle1$/i) || findB(/lefthand$/i);
  const rHand = findB(/righthandmiddle1$/i) || findB(/righthand$/i);
  if (!lHand && !rHand) {
    return { forwardZ: 0.40, heightY: 0.21, peakTime: 0.43 };
  }
  const probeMixer = new THREE.AnimationMixer(master);
  const act = probeMixer.clipAction(clip);
  act.play();
  const p = new THREE.Vector3();
  let bestZ = -Infinity;
  let bestY = 0.21;
  let peakTime = 0;
  const step = 1 / 30;
  for (let t = 0; t <= clip.duration; t += step) {
    probeMixer.setTime(Math.min(t, clip.duration - 1e-4));
    master.updateMatrixWorld(true);
    for (const hb of [lHand, rHand]) {
      if (!hb) continue;
      hb.getWorldPosition(p);
      if (p.z > bestZ) {
        bestZ = p.z;
        bestY = p.y;
        peakTime = t;
      }
    }
  }
  probeMixer.stopAllAction();
  probeMixer.uncacheRoot(master);
  return {
    forwardZ: bestZ > 0.15 ? bestZ : 0.40,
    heightY: bestY,
    peakTime
  };
}

// Measure natural horizontal hip speed (in normalized character heights per second)
// BEFORE locking hips, then strip horizontal X/Z drift while preserving vertical Y motion.
function measureAndLockHip(clip, baseScale, useArcLength = false) {
  const cloned = clip.clone();
  let horizDist = 0;
  let hipLocked = false;
  for (const track of cloned.tracks) {
    if (/hips\.position$/i.test(track.name)) {
      const vals = track.values;
      if (vals.length >= 6) {
        const x0 = vals[0];
        const z0 = vals[2];
        if (useArcLength) {
          for (let i = 3; i < vals.length; i += 3) {
            horizDist += Math.hypot(vals[i] - vals[i - 3], vals[i + 2] - vals[i - 1]) * baseScale;
          }
        } else {
          const xEnd = vals[vals.length - 3];
          const zEnd = vals[vals.length - 1];
          horizDist = Math.hypot(xEnd - x0, zEnd - z0) * baseScale;
        }
        for (let i = 0; i < vals.length; i += 3) {
          vals[i] = x0;
          // Preserve vals[i + 1] (vertical Y height!)
          vals[i + 2] = z0;
        }
        hipLocked = true;
      }
    }
  }
  const naturalSpeedNormalized =
    cloned.duration > 0.05 && horizDist > 0.15
      ? horizDist / cloned.duration
      : 2.15; // fallback Mixamo in-place run ground speed (~2.15 body-heights/sec)
  return {
    clip: cloned,
    naturalSpeedNormalized,
    strideLengthNormalized: horizDist,
    hipLocked
  };
}

// Extract normalized hip yaw turn curve [0..1] BEFORE stripping yaw so parent group rotates smoothly with zero double rotation.
function extractYawCurve(clip) {
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  for (const track of clip.tracks) {
    if (/hips\.quaternion$/i.test(track.name)) {
      const vals = track.values;
      const times = track.times;
      const n = times.length;
      if (n < 2) return [{ t: 0, frac: 0 }, { t: clip.duration || 1, frac: 1 }];
      const yaws = [];
      let prev = 0;
      let accum = 0;
      for (let i = 0; i < n; i++) {
        q.set(vals[i * 4], vals[i * 4 + 1], vals[i * 4 + 2], vals[i * 4 + 3]);
        const y = e.setFromQuaternion(q, 'YXZ').y;
        if (i === 0) {
          prev = y;
          yaws.push(0);
        } else {
          let d = (y - prev) % (Math.PI * 2);
          if (d > Math.PI) d -= Math.PI * 2;
          if (d < -Math.PI) d += Math.PI * 2;
          accum += d;
          prev = y;
          yaws.push(accum);
        }
      }
      const total = Math.abs(accum) > 1e-3 ? accum : 1;
      return Array.from(times, (t, i) => ({
        t,
        frac: THREE.MathUtils.clamp(yaws[i] / total, 0, 1)
      }));
    }
  }
  return [{ t: 0, frac: 0 }, { t: clip.duration || 1, frac: 1 }];
}

// Mirror a Mixamo animation across the YZ plane by swapping Left/Right bone names
// and reflecting quaternions (x, -y, -z, w) and position X (-x).
function mirrorClipLR(clip) {
  const mirrored = clip.clone();
  for (const track of mirrored.tracks) {
    const dot = track.name.indexOf('.');
    if (dot >= 0) {
      const node = track.name.slice(0, dot);
      const prop = track.name.slice(dot);
      let swapped = node;
      if (/left/i.test(node)) swapped = node.replace(/left/i, (m) => (m[0] === 'L' ? 'Right' : 'right'));
      else if (/right/i.test(node)) swapped = node.replace(/right/i, (m) => (m[0] === 'R' ? 'Left' : 'left'));
      track.name = swapped + prop;
    }
    const vals = track.values;
    if (track.name.endsWith('.quaternion')) {
      for (let i = 0; i < vals.length; i += 4) {
        vals[i + 1] = -vals[i + 1];
        vals[i + 2] = -vals[i + 2];
      }
    } else if (track.name.endsWith('.position')) {
      for (let i = 0; i < vals.length; i += 3) {
        vals[i] = -vals[i];
      }
    }
  }
  return mirrored;
}

// Strip hip yaw (Y rotation in YXZ order) so turning clips keep pitch/roll body sway while code controls facing.
function stripHipYaw(clip) {
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  for (const track of clip.tracks) {
    if (/hips\.quaternion$/i.test(track.name)) {
      const vals = track.values;
      for (let i = 0; i < vals.length; i += 4) {
        q.set(vals[i], vals[i + 1], vals[i + 2], vals[i + 3]);
        e.setFromQuaternion(q, 'YXZ');
        e.y = 0;
        q.setFromEuler(e);
        vals[i] = q.x;
        vals[i + 1] = q.y;
        vals[i + 2] = q.z;
        vals[i + 3] = q.w;
      }
    }
  }
  return clip;
}

// Remove linear hip yaw drift across a fight combo clip so punches keep facing forward (+Z)
// while preserving the natural stance angle and quick organic punch twists.
function removeHipYawDrift(clip) {
  const q = new THREE.Quaternion();
  const qCorr = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  const yAxis = new THREE.Vector3(0, 1, 0);
  const dur = Math.max(clip.duration, 1e-5);
  for (const track of clip.tracks) {
    if (/hips\.quaternion$/i.test(track.name)) {
      const vals = track.values;
      const times = track.times;
      const n = times.length;
      if (n < 2) continue;
      q.set(vals[0], vals[1], vals[2], vals[3]);
      const y0 = e.setFromQuaternion(q, 'YXZ').y;
      q.set(vals[(n - 1) * 4], vals[(n - 1) * 4 + 1], vals[(n - 1) * 4 + 2], vals[(n - 1) * 4 + 3]);
      const yEnd = e.setFromQuaternion(q, 'YXZ').y;
      let drift = (yEnd - y0) % (Math.PI * 2);
      if (drift > Math.PI) drift -= Math.PI * 2;
      if (drift < -Math.PI) drift += Math.PI * 2;
      for (let i = 0; i < n; i++) {
        const u = times[i] / dur;
        q.set(vals[i * 4], vals[i * 4 + 1], vals[i * 4 + 2], vals[i * 4 + 3]);
        qCorr.setFromAxisAngle(yAxis, -drift * u);
        q.premultiply(qCorr);
        vals[i * 4] = q.x;
        vals[i * 4 + 1] = q.y;
        vals[i * 4 + 2] = q.z;
        vals[i * 4 + 3] = q.w;
      }
    }
  }
  return clip;
}

// Ensure animation track node names match the base skeleton bone names reliably (mixamorig normalisation)
function remapTrackNames(clip, boneNameSet) {
  const byStripped = new Map();
  for (const b of boneNameSet) {
    byStripped.set(b.replace(/^.*\|/, '').replace(/^mixamorig\d*:?/i, '').toLowerCase(), b);
  }
  let remapped = 0;
  const unmatched = [];
  for (const track of clip.tracks) {
    const dot = track.name.indexOf('.');
    if (dot < 0) continue;
    const node = track.name.slice(0, dot);
    const prop = track.name.slice(dot);
    if (boneNameSet.has(node)) continue;

    const clean = node.replace(/^.*\|/, '').replace(/^mixamorig\d*:?/i, '').toLowerCase();
    const mapped = byStripped.get(clean);
    if (mapped) {
      track.name = mapped + prop;
      remapped++;
    } else {
      unmatched.push(track.name);
    }
  }
  return { clip, remapped, unmatched };
}

// Deterministic content-hash query strings injected by Vite (immutable CDN caching + automatic bust on change).
function getModelUrl(baseUrl, fileName) {
  const versions = typeof __ASSET_VERSIONS__ !== 'undefined' ? __ASSET_VERSIONS__ : null;
  const ver = versions && versions[fileName] ? `?v=${versions[fileName]}` : '';
  return baseUrl + encodeURIComponent(fileName) + ver;
}

function loadFbxWithProgress(loader, url, onByteProgress) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (obj) => resolve(obj),
      (evt) => {
        if (onByteProgress && evt) {
          if (evt.lengthComputable && evt.total > 0) {
            onByteProgress(evt.loaded / evt.total);
          }
        }
      },
      (err) => reject(err)
    );
  });
}

export async function loadMixamoAssets(onProgress) {
  const loader = new FBXLoader();
  const basePath = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL)
    ? import.meta.env.BASE_URL
    : '/';
  const baseUrl = `${basePath.endsWith('/') ? basePath : `${basePath}/`}models/`;

  const coreKeys = new Set(['idle2', 'run', 'turn180', 'changeDir', 'tired', 'drunk', 'fight', 'fight2', 'hit', 'laugh']);
  const entries = Object.entries(MODEL_FILES).filter(([k]) => {
    if (k === 'idle') return false;
    if (coreKeys.has(k)) return true;
    return FEATURES.loadExtraClips;
  });

  const totalFiles = 1 + entries.length;
  const fileProgress = new Float32Array(totalFiles);
  let doneCount = 0;

  function report(slot, frac, label) {
    fileProgress[slot] = Math.min(1, Math.max(fileProgress[slot], frac));
    if (!onProgress) return;
    let sum = 0;
    for (let i = 0; i < totalFiles; i++) sum += fileProgress[i];
    onProgress({
      percent: Math.round((sum / totalFiles) * 100),
      done: doneCount,
      total: totalFiles,
      label
    });
  }

  // 1. Load Idle.fbx first as the master SkinnedMesh + Skeleton + Idle clip
  report(0, 0.02, 'Loading character rig…');
  let master;
  try {
    master = await loadFbxWithProgress(
      loader,
      getModelUrl(baseUrl, MODEL_FILES.idle),
      (frac) => report(0, frac, 'Loading character rig…')
    );
  } catch (err) {
    throw new Error('Could not load the character model (Idle.fbx). Please check your connection and try again.');
  }
  doneCount = 1;
  report(0, 1, 'Loading animations…');

  const skinnedMeshes = [];
  const boneNameSet = new Set();
  master.traverse((child) => {
    if (child.isBone) boneNameSet.add(child.name);
    if (child.isSkinnedMesh) {
      skinnedMeshes.push(child);
      if (child.skeleton) {
        for (const b of child.skeleton.bones) boneNameSet.add(b.name);
      }
    }
  });

  if (skinnedMeshes.length === 0) {
    throw new Error('Character model data is incomplete. Missing skinned mesh.');
  }

  // Normalize scale so standing character height is 1.0 unit (main.js scales to exact 30% screen height)
  // and center horizontally/vertically around torso center so XY-plane travel hits all 4 corners cleanly.
  master.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(master);
  const rawSize = rawBox.getSize(new THREE.Vector3());
  const baseScale = rawSize.y > 0.001 ? 1.0 / rawSize.y : 0.01;
  master.scale.setScalar(baseScale);
  master.updateMatrixWorld(true);
  const normBox = new THREE.Box3().setFromObject(master);
  const normCenter = normBox.getCenter(new THREE.Vector3());
  master.position.set(-normCenter.x, -normCenter.y, -normCenter.z);
  master.updateMatrixWorld(true);

  const clips = {};
  const loadedFiles = { idle: MODEL_FILES.idle };
  const trackStats = {};
  let naturalRunSpeedNormalized = 2.15;
  let naturalTiredSpeedNormalized = 0;
  let naturalDrunkSpeedNormalized = 1.27;
  let drunkTurnYawCurve = [{ t: 0, frac: 0 }, { t: 1.5, frac: 1 }];
  let runStrideLengthNormalized = 0;
  let fightReachNorm = { forwardZ: 0.40, heightY: 0.21, peakTime: 0.43 };

  if (master.animations && master.animations.length > 0) {
    let bestIdle = master.animations[0];
    for (const a of master.animations) {
      if (a.duration > bestIdle.duration) bestIdle = a;
    }
    const locked = measureAndLockHip(bestIdle, baseScale);
    const norm = remapTrackNames(locked.clip, boneNameSet);
    norm.clip.name = 'idle';
    clips.idle = norm.clip;
    trackStats.idle = { tracks: norm.clip.tracks.length, remapped: norm.remapped, unmatched: norm.unmatched.length, hipLocked: locked.hipLocked };
    if (norm.unmatched.length) {
      console.warn(`[FBX TRACK WARNING] 'idle' unmatched tracks:`, norm.unmatched);
    }
  }

  // 2. Load Running.fbx (mandatory), turn180, changeDir, tired, drunk, fight, laugh (always loaded), plus optional extra clips
  const missingFiles = [];

  await Promise.all(
    entries.map(async ([key, fileName], idx) => {
      const slot = idx + 1;
      const candidates = MODEL_CANDIDATES[key] || [fileName];
      let loadedFbx = null;
      let loadedName = fileName;
      let lastErr = null;
      for (const cand of candidates) {
        try {
          loadedFbx = await loadFbxWithProgress(
            loader,
            getModelUrl(baseUrl, cand),
            (frac) => report(slot, frac, `Loading animations (${doneCount}/${totalFiles})…`)
          );
          loadedName = cand;
          break;
        } catch (err) {
          lastErr = err;
        }
      }

      if (!loadedFbx) {
        if (key === 'run') {
          throw new Error('Could not load the required running animation (Running.fbx).');
        }
        missingFiles.push(candidates.join(' | '));
        console.error(`[FBX LOAD ERROR] '${key}' failed for [${candidates.join(', ')}]:`, lastErr);
        doneCount++;
        report(slot, 1, `Loading animations (${doneCount}/${totalFiles})…`);
        return;
      }

      if (!loadedFbx.animations || loadedFbx.animations.length === 0) {
        console.error(`[FBX LOAD ERROR] No animation clip found inside /models/${loadedName}`);
        if (key === 'run') throw new Error(`No animation data found inside ${loadedName}.`);
        doneCount++;
        report(slot, 1, `Loading animations (${doneCount}/${totalFiles})…`);
        return;
      }

      // Prefer the longest clip (some FBX exports include a tiny T-pose take)
      let best = loadedFbx.animations[0];
      for (const a of loadedFbx.animations) {
        if (a.duration > best.duration) best = a;
      }
      const locked = measureAndLockHip(best, baseScale, key === 'drunk');
      const norm = remapTrackNames(locked.clip, boneNameSet);
      const processed = norm.clip;
      if (key === 'drunk') {
        // Reuse the identical Drunk Running Left Turn clip for straight drunk run + left/right drunk turns
        drunkTurnYawCurve = extractYawCurve(processed);
        const turnLeft = stripHipYaw(processed.clone());
        turnLeft.name = 'drunkTurnLeft';
        clips.drunkTurnLeft = turnLeft;
        loadedFiles.drunkTurnLeft = loadedName;
        const turnRight = stripHipYaw(mirrorClipLR(processed));
        turnRight.name = 'drunkTurnRight';
        clips.drunkTurnRight = turnRight;
        loadedFiles.drunkTurnRight = loadedName;
        stripHipYaw(processed);
      }
      if (key === 'changeDir') stripHipYaw(processed);
      if (key === 'fight2') removeHipYawDrift(processed);
      processed.name = key;
      clips[key] = processed;
      loadedFiles[key] = loadedName;
      trackStats[key] = {
        tracks: processed.tracks.length,
        remapped: norm.remapped,
        unmatched: norm.unmatched.length,
        hipLocked: locked.hipLocked
      };
      if (norm.unmatched.length) {
        console.warn(`[FBX TRACK WARNING] '${key}' unmatched tracks:`, norm.unmatched);
      }
      if (key === 'run') {
        naturalRunSpeedNormalized = locked.naturalSpeedNormalized;
        runStrideLengthNormalized = locked.strideLengthNormalized;
        console.log(
          `[RUN STRIDE CALIBRATED] dur=${processed.duration.toFixed(3)}s stride=${runStrideLengthNormalized.toFixed(3)} charH naturalSpeed=${naturalRunSpeedNormalized.toFixed(3)} charH/s hipLocked=${locked.hipLocked}`
        );
      } else if (key === 'tired') {
        naturalTiredSpeedNormalized = locked.naturalSpeedNormalized;
      } else if (key === 'drunk') {
        naturalDrunkSpeedNormalized = locked.naturalSpeedNormalized;
      } else if (key === 'fight') {
        fightReachNorm = measurePunchReach(master, processed);
        console.log(
          `[FIGHT REACH MEASURED] forwardZ=${fightReachNorm.forwardZ.toFixed(3)} charH heightY=${fightReachNorm.heightY.toFixed(3)} charH peakT=${fightReachNorm.peakTime.toFixed(2)}s`
        );
      }
      doneCount++;
      report(slot, 1, `Loading animations (${doneCount}/${totalFiles})…`);
      console.log(
        `[FBX LOADED] '${key}' <- /models/${loadedName} (${processed.duration.toFixed(2)}s, ${processed.tracks.length} tracks, remapped=${norm.remapped}, unmatched=${norm.unmatched.length})`
      );
    })
  );

  if (!clips.run) {
    throw new Error('Required animation Running.fbx could not be loaded.');
  }

  // Measure basic metadata for debugging/verification
  const clipMeta = Object.fromEntries(
    Object.entries(clips).map(([k, c]) => [k, Number(c.duration.toFixed(2))])
  );

  return {
    root: master,
    skinnedMeshes,
    clips,
    loadedFiles,
    naturalRunSpeedNormalized,
    naturalTiredSpeedNormalized,
    naturalDrunkSpeedNormalized,
    drunkTurnYawCurve,
    runStrideLengthNormalized,
    fightReachNorm,
    missingFiles,
    meta: {
      scale: Number(baseScale.toFixed(5)),
      meshCount: skinnedMeshes.length,
      meshNames: skinnedMeshes.map((m) => m.name),
      boneCount: boneNameSet.size,
      clipDurations: clipMeta,
      loadedFiles,
      trackStats,
      naturalRunSpeedNormalized: Number(naturalRunSpeedNormalized.toFixed(3)),
      runStrideLengthNormalized: Number(runStrideLengthNormalized.toFixed(3)),
      fightReachNorm: {
        forwardZ: Number(fightReachNorm.forwardZ.toFixed(3)),
        heightY: Number(fightReachNorm.heightY.toFixed(3)),
        peakTime: Number(fightReachNorm.peakTime.toFixed(2))
      },
      missingFiles
    }
  };
}
