// Code-only procedural bone reactions applied every frame AFTER mixer.update(dt)
// so adjustments never accumulate. All tuning constants come from config.js.

import * as THREE from 'three';
import { PROCEDURAL, FLINCH, LAUGH, FIGHT } from './config.js';

function shortestAngleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function createProceduralReactions(bones) {
  const {
    spineBone,
    spine1Bone,
    chestBone,
    neckBone,
    headBone,
    leftShoulderBone,
    rightShoulderBone
  } = bones;

  const worldUp = new THREE.Vector3(0, 1, 0);
  const charFwdTmp = new THREE.Vector3(0, 0, 1);
  const charRightTmp = new THREE.Vector3(1, 0, 0);
  const toCursorTmp = new THREE.Vector3();
  const headWorldTmp = new THREE.Vector3();
  const qWorld = new THREE.Quaternion();
  const qParent = new THREE.Quaternion();
  const qDelta = new THREE.Quaternion();
  const qDelta2 = new THREE.Quaternion();

  // Smooth state
  let prevYaw = 0;
  let smoothedTurnRate = 0;
  let lookWeight = 1.0;
  let lookFadeInDur = 0;
  let lookFadeInElapsed = 0;
  let headYaw = 0;
  let headPitch = 0;
  let chestYaw = 0;
  let chestPitch = 0;

  function stepToward(current, target, maxStep) {
    const delta = target - current;
    if (Math.abs(delta) <= maxStep) return target;
    return current + Math.sign(delta) * maxStep;
  }

  function clearLookAngles() {
    headYaw = 0;
    headPitch = 0;
    chestYaw = 0;
    chestPitch = 0;
    lookWeight = 0;
  }

  function resetLookFade(durationSec) {
    clearLookAngles();
    lookFadeInDur = Math.max(0.01, durationSec);
    lookFadeInElapsed = 0;
  }
  let runLeanPitch = 0;
  let runLeanBank = 0;
  let breathWeight = 1.0;
  let breathValue = 0;
  let fightUpperPitch = 0;

  // Flinch impulse state
  let flinchActive = false;
  let flinchAge = 0;
  let flinchSide = 1; // +1 away to viewer right, -1 away to viewer left
  let flinchStrength = 0;

  // Laugh shake state (triggered by rapid cursor shaking)
  let laughActive = false;
  let laughAge = 0;
  let laughCooldownUntil = 0;
  let laughStrength = 0;
  let lastShakeDir = 0;
  let lastMoveX = null;
  let lastMoveT = null;
  const reversalTimes = [];

  function applyWorldDelta(bone, deltaQuat) {
    if (!bone || !bone.parent) return;
    bone.updateWorldMatrix(true, false);
    bone.getWorldQuaternion(qWorld);
    bone.parent.getWorldQuaternion(qParent);
    qWorld.premultiply(deltaQuat);
    qParent.invert();
    bone.quaternion.copy(qParent.multiply(qWorld));
  }

  function triggerFlinch(clickSideSign) {
    flinchActive = true;
    flinchAge = 0;
    flinchSide = clickSideSign === 0 ? 1 : Math.sign(clickSideSign);
  }

  function triggerLaugh(elapsed) {
    laughActive = true;
    laughAge = 0;
    laughCooldownUntil = elapsed + LAUGH.durationSec + LAUGH.cooldownSec;
    reversalTimes.length = 0;
    lastShakeDir = 0;
  }

  function recordCursorMotion(clientX, clientY, elapsed, blocked) {
    if (lastMoveX !== null && lastMoveT !== null) {
      const dt = elapsed - lastMoveT;
      if (dt >= 0.006 && dt <= 0.2) {
        const vx = (clientX - lastMoveX) / dt;
        const speed = Math.abs(vx);
        if (speed >= LAUGH.minSpeedPx) {
          const dir = Math.sign(vx);
          if (lastShakeDir !== 0 && dir !== lastShakeDir) {
            reversalTimes.push(elapsed);
            while (reversalTimes.length && elapsed - reversalTimes[0] > LAUGH.reversalWindowSec) {
              reversalTimes.shift();
            }
            if (
              !blocked &&
              !laughActive &&
              elapsed >= laughCooldownUntil &&
              reversalTimes.length >= LAUGH.minReversals
            ) {
              triggerLaugh(elapsed);
            }
          }
          lastShakeDir = dir;
        }
      } else if (dt > 0.25) {
        lastShakeDir = 0;
        reversalTimes.length = 0;
      }
    }
    lastMoveX = clientX;
    lastMoveT = elapsed;
  }

  function update(ctx) {
    const {
      dt,
      elapsed,
      currentKey,
      actionLocked,
      isCrumbled,
      hasMoved,
      smoothYaw,
      smoothedSpeed,
      maxRunSpeed,
      charHeight,
      cursorWorld,
      fightHandHeightWorld
    } = ctx;

    const rawTurnRate = shortestAngleDelta(prevYaw, smoothYaw) / Math.max(dt, 0.001);
    prevYaw = smoothYaw;
    smoothedTurnRate += (rawTurnRate - smoothedTurnRate) * (1 - Math.exp(-dt * PROCEDURAL.runLeanDamp));

    charFwdTmp.set(Math.sin(smoothYaw), 0, Math.cos(smoothYaw)).normalize();
    charRightTmp.set(Math.cos(smoothYaw), 0, -Math.sin(smoothYaw)).normalize();

    const reactionsAllowed =
      !actionLocked &&
      !isCrumbled &&
      currentKey !== 'turn180' &&
      currentKey !== 'changeDir' &&
      currentKey !== 'drunkTurnLeft' &&
      currentKey !== 'drunkTurnRight' &&
      currentKey !== 'laugh' &&
      currentKey !== 'fight' &&
      currentKey !== 'hit';

    // 1. Gentle breathing when idle
    const targetBreathW = currentKey === 'idle' && reactionsAllowed ? 1.0 : 0.0;
    breathWeight += (targetBreathW - breathWeight) * (1 - Math.exp(-dt * PROCEDURAL.breathBlendRate));
    breathValue = Math.sin(elapsed * Math.PI * 2 * PROCEDURAL.breathFreqHz) * breathWeight;
    if (Math.abs(breathValue) > 0.002) {
      if (spine1Bone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(-PROCEDURAL.breathSpinePitchDeg * breathValue));
        applyWorldDelta(spine1Bone, qDelta);
      }
      if (chestBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(-PROCEDURAL.breathChestPitchDeg * breathValue));
        applyWorldDelta(chestBone, qDelta);
      }
      const shAng = THREE.MathUtils.degToRad(PROCEDURAL.breathShoulderLiftDeg * breathValue);
      if (leftShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, shAng);
        applyWorldDelta(leftShoulderBone, qDelta);
      }
      if (rightShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, -shAng);
        applyWorldDelta(rightShoulderBone, qDelta);
      }
    }

    // 2. Lean forward while running and into turns
    const isMovingState = currentKey === 'run' || currentKey === 'tired' || currentKey === 'drunk';
    const runFrac = isMovingState && reactionsAllowed
      ? THREE.MathUtils.clamp(smoothedSpeed / Math.max(maxRunSpeed, 0.01), 0, 1)
      : 0;
    const targetLeanPitch = THREE.MathUtils.degToRad(PROCEDURAL.runForwardLeanDeg) * runFrac;
    const maxBankRad = THREE.MathUtils.degToRad(PROCEDURAL.runBankMaxDeg);
    const targetLeanBank = runFrac > 0.04
      ? THREE.MathUtils.clamp(-smoothedTurnRate * PROCEDURAL.runBankTurnGain, -maxBankRad, maxBankRad) * runFrac
      : 0;
    const leanDamp = 1 - Math.exp(-dt * PROCEDURAL.runLeanDamp);
    runLeanPitch += (targetLeanPitch - runLeanPitch) * leanDamp;
    runLeanBank += (targetLeanBank - runLeanBank) * leanDamp;

    if (Math.abs(runLeanPitch) > 0.001 || Math.abs(runLeanBank) > 0.001) {
      const leanShares = [
        [spineBone, 0.40],
        [spine1Bone, 0.35],
        [chestBone, 0.25]
      ];
      for (const [bone, share] of leanShares) {
        if (!bone) continue;
        qDelta.setFromAxisAngle(charRightTmp, runLeanPitch * share);
        qDelta2.setFromAxisAngle(charFwdTmp, runLeanBank * share);
        qDelta.premultiply(qDelta2);
        applyWorldDelta(bone, qDelta);
      }
    }

    // 3. Chest & head turn to watch the cursor with natural angle and rotation-speed limits
    const disableLookState =
      currentKey === 'changeDir' ||
      currentKey === 'drunkTurnLeft' ||
      currentKey === 'drunkTurnRight' ||
      currentKey === 'laugh' ||
      currentKey === 'fight' ||
      currentKey === 'hit';
    const targetLookW = (currentKey === 'idle' || currentKey === 'run' || currentKey === 'tired' || currentKey === 'drunk') && reactionsAllowed && hasMoved ? 1.0 : 0.0;
    if (disableLookState) {
      clearLookAngles();
      lookFadeInDur = 0;
    } else if (lookFadeInDur > 0 && targetLookW > 0.5) {
      lookFadeInElapsed += dt;
      const f = Math.min(1.0, lookFadeInElapsed / lookFadeInDur);
      lookWeight = f;
      if (f >= 1.0) lookFadeInDur = 0;
    } else {
      lookWeight += (targetLookW - lookWeight) * (1 - Math.exp(-dt * PROCEDURAL.lookBlendRate));
    }

    let desChestYaw = 0;
    let desChestPitch = 0;
    let desHeadYaw = 0;
    let desHeadPitch = 0;
    if (headBone && targetLookW > 0.5) {
      headBone.updateWorldMatrix(true, false);
      headBone.getWorldPosition(headWorldTmp);
      // Scale virtual Z depth down when turned sideways so running gaze stays aligned with direction of travel
      const depthScale = Math.max(0.28, Math.abs(Math.cos(smoothYaw)));
      toCursorTmp.set(
        cursorWorld.x - headWorldTmp.x,
        cursorWorld.y - headWorldTmp.y,
        charHeight * PROCEDURAL.headLookDepthFrac * depthScale
      );
      const rawLocalZ = toCursorTmp.dot(charFwdTmp);
      // Ignore targets behind him instead of flipping between left and right angle limits
      if (rawLocalZ > 0) {
        const localX = toCursorTmp.dot(charRightTmp);
        const fullYaw = Math.atan2(localX, rawLocalZ);
        const fullPitch = Math.atan2(toCursorTmp.y, Math.hypot(toCursorTmp.x, toCursorTmp.z));

        const maxChestY = THREE.MathUtils.degToRad(PROCEDURAL.chestMaxYawDeg);
        const maxChestP = THREE.MathUtils.degToRad(PROCEDURAL.chestMaxPitchDeg);
        const maxHeadY = THREE.MathUtils.degToRad(PROCEDURAL.headMaxYawDeg);
        const maxHeadP = THREE.MathUtils.degToRad(PROCEDURAL.headMaxPitchDeg);

        desChestYaw = THREE.MathUtils.clamp(fullYaw * PROCEDURAL.chestLookShare, -maxChestY, maxChestY);
        desChestPitch = THREE.MathUtils.clamp(fullPitch * PROCEDURAL.chestLookShare, -maxChestP, maxChestP);
        desHeadYaw = THREE.MathUtils.clamp(fullYaw - desChestYaw, -maxHeadY, maxHeadY);
        desHeadPitch = THREE.MathUtils.clamp(fullPitch - desChestPitch, -maxHeadP, maxHeadP);
      }
    }

    if (!disableLookState) {
      const lkDamp = 1 - Math.exp(-dt * PROCEDURAL.headDamp);
      const maxChestStep = THREE.MathUtils.degToRad(PROCEDURAL.chestMaxRateDegPerSec) * dt;
      const maxHeadStep = THREE.MathUtils.degToRad(PROCEDURAL.headMaxRateDegPerSec) * dt;
      chestYaw = stepToward(chestYaw, chestYaw + (desChestYaw - chestYaw) * lkDamp, maxChestStep);
      chestPitch = stepToward(chestPitch, chestPitch + (desChestPitch - chestPitch) * lkDamp, maxChestStep);
      headYaw = stepToward(headYaw, headYaw + (desHeadYaw - headYaw) * lkDamp, maxHeadStep);
      headPitch = stepToward(headPitch, headPitch + (desHeadPitch - headPitch) * lkDamp, maxHeadStep);
    }

    if (lookWeight > 0.002) {
      // Chest first (so head derives cleanly on top of rotated chest)
      if (Math.abs(chestYaw) > 0.001 || Math.abs(chestPitch) > 0.001) {
        const cy = chestYaw * lookWeight;
        const cp = -chestPitch * lookWeight;
        if (spine1Bone) {
          qDelta.setFromAxisAngle(worldUp, cy * 0.45);
          qDelta2.setFromAxisAngle(charRightTmp, cp * 0.45);
          qDelta.multiply(qDelta2);
          applyWorldDelta(spine1Bone, qDelta);
        }
        if (chestBone) {
          qDelta.setFromAxisAngle(worldUp, cy * 0.55);
          qDelta2.setFromAxisAngle(charRightTmp, cp * 0.55);
          qDelta.multiply(qDelta2);
          applyWorldDelta(chestBone, qDelta);
        }
      }
      if (Math.abs(headYaw) > 0.001 || Math.abs(headPitch) > 0.001) {
        const hy = headYaw * lookWeight;
        const hp = -headPitch * lookWeight;
        if (neckBone) {
          qDelta.setFromAxisAngle(worldUp, hy * PROCEDURAL.headNeckShare);
          qDelta2.setFromAxisAngle(charRightTmp, hp * PROCEDURAL.headNeckShare);
          qDelta.multiply(qDelta2);
          applyWorldDelta(neckBone, qDelta);
        }
        if (headBone) {
          qDelta.setFromAxisAngle(worldUp, hy * PROCEDURAL.headHeadShare);
          qDelta2.setFromAxisAngle(charRightTmp, hp * PROCEDURAL.headHeadShare);
          qDelta.multiply(qDelta2);
          applyWorldDelta(headBone, qDelta);
        }
      }
    }

    // 4. Small flinch recoil when clicking near him
    if (flinchActive) {
      flinchAge += dt;
      const u = flinchAge / Math.max(FLINCH.durationSec, 0.05);
      if (u >= 1.0) {
        flinchActive = false;
        flinchStrength = 0;
      } else {
        const rise = Math.sin(Math.min(1.0, u * 5.0) * Math.PI * 0.5);
        const decay = Math.exp(-u * 4.8);
        flinchStrength = Math.min(1.0, rise * decay * 1.45);
      }
    } else {
      flinchStrength = 0;
    }
    if (flinchStrength > 0.002 && reactionsAllowed) {
      const f = flinchStrength;
      if (spine1Bone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(-FLINCH.backPitchDeg * 0.45 * f));
        qDelta2.setFromAxisAngle(charFwdTmp, THREE.MathUtils.degToRad(-FLINCH.sideSwayDeg * 0.45 * flinchSide * f));
        qDelta.multiply(qDelta2);
        applyWorldDelta(spine1Bone, qDelta);
      }
      if (chestBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(-FLINCH.backPitchDeg * 0.55 * f));
        qDelta2.setFromAxisAngle(charFwdTmp, THREE.MathUtils.degToRad(-FLINCH.sideSwayDeg * 0.55 * flinchSide * f));
        qDelta.multiply(qDelta2);
        applyWorldDelta(chestBone, qDelta);
      }
      const shAng = THREE.MathUtils.degToRad(FLINCH.shoulderLiftDeg * f);
      if (leftShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, shAng);
        applyWorldDelta(leftShoulderBone, qDelta);
      }
      if (rightShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, -shAng);
        applyWorldDelta(rightShoulderBone, qDelta);
      }
      if (headBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(FLINCH.headDuckDeg * f));
        applyWorldDelta(headBone, qDelta);
      }
    }

    // 5. Laugh shake of chest & head on rapid cursor shake
    if (laughActive) {
      laughAge += dt;
      const u = laughAge / Math.max(LAUGH.durationSec, 0.05);
      if (u >= 1.0) {
        laughActive = false;
        laughStrength = 0;
      } else {
        const rise = Math.min(1.0, u / 0.12);
        const decay = Math.pow(1.0 - u, 1.35);
        laughStrength = rise * decay;
      }
    } else {
      laughStrength = 0;
    }
    if (laughStrength > 0.002 && reactionsAllowed) {
      const env = laughStrength;
      const phase = laughAge * Math.PI * 2 * LAUGH.freqHz;
      const bounce = Math.sin(phase);
      const bounceHalf = Math.sin(phase * 0.5 + 0.4);
      if (spine1Bone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(LAUGH.chestPitchDeg * 0.4 * bounce * env));
        applyWorldDelta(spine1Bone, qDelta);
      }
      if (chestBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(LAUGH.chestPitchDeg * 0.6 * bounce * env));
        applyWorldDelta(chestBone, qDelta);
      }
      const shAng = THREE.MathUtils.degToRad(LAUGH.shoulderBounceDeg * Math.abs(bounce) * env);
      if (leftShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, shAng);
        applyWorldDelta(leftShoulderBone, qDelta);
      }
      if (rightShoulderBone) {
        qDelta.setFromAxisAngle(charFwdTmp, -shAng);
        applyWorldDelta(rightShoulderBone, qDelta);
      }
      if (neckBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad(-LAUGH.headTiltBackDeg * 0.4 * env));
        applyWorldDelta(neckBone, qDelta);
      }
      if (headBone) {
        qDelta.setFromAxisAngle(charRightTmp, THREE.MathUtils.degToRad((-LAUGH.headTiltBackDeg * 0.6 + LAUGH.headPitchDeg * bounce) * env));
        qDelta2.setFromAxisAngle(charFwdTmp, THREE.MathUtils.degToRad(LAUGH.headRollDeg * bounceHalf * env));
        qDelta.multiply(qDelta2);
        applyWorldDelta(headBone, qDelta);
      }
    }

    // 6. Upper-body vertical pitch toward cursor height while fighting (within natural limits)
    let targetFightPitch = 0;
    if (currentKey === 'fight' && !isCrumbled && hasMoved) {
      const dy = cursorWorld.y - fightHandHeightWorld;
      const horiz = Math.max(charHeight * 0.25, Math.abs(cursorWorld.x - (chestBone ? chestBone.getWorldPosition(headWorldTmp).x : 0)));
      const maxPitchRad = THREE.MathUtils.degToRad(FIGHT.upperPitchMaxDeg);
      targetFightPitch = THREE.MathUtils.clamp(-Math.atan2(dy, horiz), -maxPitchRad, maxPitchRad);
    }
    fightUpperPitch += (targetFightPitch - fightUpperPitch) * (1 - Math.exp(-dt * FIGHT.upperPitchRate));
    if (Math.abs(fightUpperPitch) > 0.001) {
      if (spine1Bone) {
        qDelta.setFromAxisAngle(charRightTmp, fightUpperPitch * 0.45);
        applyWorldDelta(spine1Bone, qDelta);
      }
      if (chestBone) {
        qDelta.setFromAxisAngle(charRightTmp, fightUpperPitch * 0.55);
        applyWorldDelta(chestBone, qDelta);
      }
    }
  }

  return {
    recordCursorMotion,
    triggerFlinch,
    triggerLaugh,
    clearLookAngles,
    resetLookFade,
    update,
    getState: () => ({
      headLookDeg: [
        Number(THREE.MathUtils.radToDeg(headYaw).toFixed(1)),
        Number(THREE.MathUtils.radToDeg(headPitch).toFixed(1))
      ],
      chestLookDeg: [
        Number(THREE.MathUtils.radToDeg(chestYaw).toFixed(1)),
        Number(THREE.MathUtils.radToDeg(chestPitch).toFixed(1))
      ],
      leanDeg: [
        Number(THREE.MathUtils.radToDeg(runLeanPitch).toFixed(2)),
        Number(THREE.MathUtils.radToDeg(runLeanBank).toFixed(2))
      ],
      breath: Number(breathValue.toFixed(3)),
      flinch: Number(flinchStrength.toFixed(3)),
      laugh: Number(laughStrength.toFixed(3))
    })
  };
}
