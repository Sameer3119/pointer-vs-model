// GPU-accelerated SkinnedMesh Surface Particle System.
// Hides solid FBX meshes and samples particles uniformly (area-weighted barycentric)
// across every triangle surface, reading live Mixamo bone matrices via boneTexture
// every frame. Strong Fresnel rim lighting sculpts every muscle clearly on #05060A.
// Supports the 8-second scattered-screen intro gather AND the 10s idle floor crumble.

import * as THREE from 'three';
import { PARTICLES } from './config.js';

function makeMeshSurfaceSampler(mesh) {
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const nrmAttr = geo.attributes.normal;
  const siAttr = geo.attributes.skinIndex;
  const swAttr = geo.attributes.skinWeight;
  const index = geo.index;

  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  const cdf = new Float32Array(triCount);
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let totalArea = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    vA.fromBufferAttribute(posAttr, i0);
    vB.fromBufferAttribute(posAttr, i1);
    vC.fromBufferAttribute(posAttr, i2);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    const area = cross.crossVectors(e1, e2).length() * 0.5;
    totalArea += area;
    cdf[t] = totalArea;
  }

  return {
    totalArea,
    sample(out) {
      const target = Math.random() * totalArea;
      // Binary search CDF for O(log T) area-weighted triangle pick
      let lo = 0;
      let hi = triCount - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cdf[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const i0 = index ? index.getX(lo * 3) : lo * 3;
      const i1 = index ? index.getX(lo * 3 + 1) : lo * 3 + 1;
      const i2 = index ? index.getX(lo * 3 + 2) : lo * 3 + 2;

      let r1 = Math.random();
      let r2 = Math.random();
      if (r1 + r2 > 1) {
        r1 = 1 - r1;
        r2 = 1 - r2;
      }
      const r0 = 1 - r1 - r2;

      out.px = posAttr.getX(i0) * r0 + posAttr.getX(i1) * r1 + posAttr.getX(i2) * r2;
      out.py = posAttr.getY(i0) * r0 + posAttr.getY(i1) * r1 + posAttr.getY(i2) * r2;
      out.pz = posAttr.getZ(i0) * r0 + posAttr.getZ(i1) * r1 + posAttr.getZ(i2) * r2;

      if (nrmAttr) {
        let nx = nrmAttr.getX(i0) * r0 + nrmAttr.getX(i1) * r1 + nrmAttr.getX(i2) * r2;
        let ny = nrmAttr.getY(i0) * r0 + nrmAttr.getY(i1) * r1 + nrmAttr.getY(i2) * r2;
        let nz = nrmAttr.getZ(i0) * r0 + nrmAttr.getZ(i1) * r1 + nrmAttr.getZ(i2) * r2;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        out.nx = nx / nLen;
        out.ny = ny / nLen;
        out.nz = nz / nLen;
      } else {
        out.nx = 0; out.ny = 1; out.nz = 0;
      }

      // Copy skinning weights from closest barycentric vertex (crisp, zero NaN weights!)
      const bestI = r0 >= r1 && r0 >= r2 ? i0 : (r1 >= r2 ? i1 : i2);
      out.si0 = siAttr.getX(bestI);
      out.si1 = siAttr.getY(bestI);
      out.si2 = siAttr.getZ(bestI);
      out.si3 = siAttr.getW(bestI);
      out.sw0 = swAttr.getX(bestI);
      out.sw1 = swAttr.getY(bestI);
      out.sw2 = swAttr.getZ(bestI);
      out.sw3 = swAttr.getW(bestI);
    }
  };
}

export function createParticleHuman(parentGroup, scene, root, skinnedMeshes, options = {}) {
  const isMobile = typeof options === 'boolean' ? options : Boolean(options.isMobile);
  const initialDpr = typeof options === 'object' && options.pixelRatio
    ? options.pixelRatio
    : Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2.0);
  const initialDrawScale = typeof options === 'object' && typeof options.drawScale === 'number'
    ? THREE.MathUtils.clamp(options.drawScale, 0.35, 1.0)
    : 1.0;

  const totalBudget = isMobile ? PARTICLES.mobileBudget : PARTICLES.desktopBudget;
  const ambientCount = isMobile ? PARTICLES.ambientMobile : PARTICLES.ambientDesktop;

  // Hide all solid FBX meshes while keeping skeletons updating cleanly.
  // Sample BOTH Beta_Surface (chest/limbs) AND Beta_Joints (waist/neck/joint fills)
  // so there are zero missing gaps at the waist, elbows, or knees!
  for (const mesh of skinnedMeshes) {
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.visible = false;
    if (!mesh.skeleton.boneTexture) {
      mesh.skeleton.computeBoneTexture();
    }
  }

  const samplers = skinnedMeshes.map((mesh) => ({
    mesh,
    isJoint: /joint/i.test(mesh.name),
    sampler: makeMeshSurfaceSampler(mesh)
  }));

  const totalArea = samplers.reduce((acc, s) => acc + s.sampler.totalArea, 0) || 1;
  const particleSystems = [];

  const vertShader = /* glsl */ `
    attribute vec3 aNormal;
    attribute vec4 aSkinIndex;
    attribute vec4 aSkinWeight;
    attribute vec3 aScatter;
    attribute vec3 aSeed; // x: intro delay (0..0.38), y: swirl sign/amp, z: crumble seed
    attribute float aSize;

    uniform sampler2D uBoneTexture;
    uniform float uBoneTextureSize;
    uniform mat4 uBindMatrix;
    uniform mat4 uBindMatrixInverse;
    uniform mat4 uMeshWorldMatrix;
    uniform float uIntro;     // 0..1 over ~8s
    uniform float uCrumble;   // 0..1 gravity floor spill on 10s idle
    uniform float uFloorY;    // local floor Y directly beneath characterGroup's feet
    uniform float uTime;
    uniform float uPixelRatio;
    uniform float uPointSizeScale;
    uniform float uPointSizeMin;
    uniform float uPointSizeMax;
    uniform vec3 uScatterScale;

    varying float vRim;
    varying float vKey;
    varying float vAlpha;
    varying float vIntro;

    mat4 getBoneMatrix(const in float i) {
      float j = floor(i + 0.5) * 4.0;
      float x = mod(j, uBoneTextureSize);
      float y = floor(j / uBoneTextureSize);
      float dx = 1.0 / uBoneTextureSize;
      float dy = 1.0 / uBoneTextureSize;
      float v = dy * (y + 0.5);
      vec4 v1 = texture2D(uBoneTexture, vec2(dx * (x + 0.5), v));
      vec4 v2 = texture2D(uBoneTexture, vec2(dx * (x + 1.5), v));
      vec4 v3 = texture2D(uBoneTexture, vec2(dx * (x + 2.5), v));
      vec4 v4 = texture2D(uBoneTexture, vec2(dx * (x + 3.5), v));
      return mat4(v1, v2, v3, v4);
    }

    float easeInOutCubic(float t) {
      return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
    }

    void main() {
      // Skin each particle vertex once using one combined bone matrix
      mat4 skinMat =
        getBoneMatrix(aSkinIndex.x) * aSkinWeight.x +
        getBoneMatrix(aSkinIndex.y) * aSkinWeight.y +
        getBoneMatrix(aSkinIndex.z) * aSkinWeight.z +
        getBoneMatrix(aSkinIndex.w) * aSkinWeight.w;

      vec4 bindPos = uBindMatrix * vec4(position, 1.0);
      vec4 localPos = uBindMatrixInverse * (skinMat * bindPos);
      vec4 worldTarget = uMeshWorldMatrix * localPos;

      // Exact skinned surface normal for smooth muscular rim lighting
      vec3 localNormal = mat3(uBindMatrixInverse) * (mat3(skinMat) * (mat3(uBindMatrix) * aNormal));
      vec3 worldNormal = normalize(mat3(uMeshWorldMatrix) * localNormal + vec3(1e-5));

      // --- 1. 8-second scattered-screen intro gather; strictly locked to body once gathered ---
      float stagger = aSeed.x; // 0..0.36
      float rawT = clamp((uIntro - stagger) / max(0.01, 1.0 - stagger), 0.0, 1.0);
      float t = easeInOutCubic(rawT);

      vec3 posW = worldTarget.xyz;
      if (t < 0.9999) {
        vec3 startPos = aScatter * uScatterScale + vec3(
          sin(uTime * 0.45 + aSeed.z * 21.0) * 0.14,
          cos(uTime * 0.38 + aSeed.x * 18.0) * 0.14,
          sin(uTime * 0.32 + aSeed.y * 14.0) * 0.08
        );
        vec3 delta = worldTarget.xyz - startPos;
        float arc = sin(t * 3.14159265) * aSeed.y * 0.65;
        vec3 swirlOffset = vec3(-delta.z * 0.15 + arc * 0.45, abs(arc) * 0.32, delta.x * 0.15);
        posW = mix(startPos, worldTarget.xyz, t) + swirlOffset * (1.0 - t);
      }

      // --- 2. 10-second idle crumble to the floor beneath the character's current position ---
      if (uCrumble > 0.001) {
        float cDelay = aSeed.z * 0.25;
        float ct = clamp((uCrumble - cDelay) / 0.75, 0.0, 1.0);
        float cEase = ct * ct;
        float angle = aSeed.z * 6.2831853 + aSeed.x * 9.0;
        float spread = (0.18 + aSeed.z * 0.74) * (0.45 + max(0.0, worldTarget.y - uFloorY) * 0.48);
        vec3 floorPos = vec3(
          worldTarget.x + cos(angle) * spread,
          uFloorY + 0.015 + aSeed.x * 0.055,
          worldTarget.z + sin(angle) * spread
        );
        posW = mix(posW, floorPos, cEase);
      }

      // Smooth rim & directional key lighting (gentle falloff prevents brightness flicker while moving)
      vec3 viewDir = normalize(cameraPosition - posW);
      float ndv = abs(dot(worldNormal, viewDir));
      vRim = pow(max(smoothstep(0.0, 1.0, clamp(1.0 - ndv, 0.0, 1.0)), 0.0001), 2.05);

      vec3 keyDir = normalize(vec3(0.45, 0.72, 0.55));
      float fill = smoothstep(0.0, 1.0, max(0.0, dot(worldNormal, keyDir)));
      vec3 backRimDir = normalize(vec3(-0.7, 0.45, -0.55));
      float backRim = pow(max(clamp(dot(worldNormal, backRimDir), 0.0, 1.0), 0.0001), 2.0);
      vKey = fill * 0.44 + backRim * 0.46;

      // Steady brightness once formed (no running shimmer/flicker)
      float introTwinkle = 0.88 + 0.12 * sin(uTime * 1.4 + aSeed.z * 19.0);
      float settleGlow = mix(introTwinkle, 1.0, t);
      vAlpha = settleGlow * mix(0.32, 1.0, t) * (1.0 - uCrumble * 0.22);
      vIntro = t;

      // posW already includes parentGroup's world transform via uMeshWorldMatrix!
      vec4 mvPosition = viewMatrix * vec4(posW, 1.0);
      gl_Position = projectionMatrix * mvPosition;

      float dist = max(-mvPosition.z, 0.35);
      float rimScale = 1.0 + vRim * 0.34;
      gl_PointSize = clamp((aSize * rimScale * uPixelRatio * uPointSizeScale) / dist, uPointSizeMin, uPointSizeMax);
    }
  `;

  const fragShader = /* glsl */ `
    uniform float uSoftness;
    varying float vRim;
    varying float vKey;
    varying float vAlpha;
    varying float vIntro;

    void main() {
      vec2 c = gl_PointCoord - 0.5;
      float r2 = dot(c, c);
      if (r2 > 0.25) discard;
      float soft = exp(-r2 * uSoftness);

      // Pure cool monochrome sculptural lighting (bright smooth muscle rims, dim slate interior)
      vec3 shadowCol = vec3(0.38, 0.47, 0.60);
      vec3 brightCol = vec3(0.92, 0.96, 1.00);
      float lum = smoothstep(0.0, 1.0, clamp(0.20 + vKey * 0.45 + vRim * 0.92, 0.18, 1.0));
      vec3 col = mix(shadowCol, brightCol, lum);

      float outAlpha = soft * vAlpha * clamp(0.24 + vRim * 0.58 + vKey * 0.24, 0.18, 0.84);
      gl_FragColor = vec4(col, outAlpha);
    }
  `;

  const tmp = {};
  for (const { mesh, isJoint, sampler } of samplers) {
    // Slightly gentler density on internal Beta_Joints so waist/joints connect cleanly without glowing brighter than outer muscles
    const weightMul = isJoint ? 0.65 : 1.0;
    const count = Math.max(800, Math.round(totalBudget * (sampler.totalArea / totalArea) * weightMul));
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const skinIndices = new Float32Array(count * 4);
    const skinWeights = new Float32Array(count * 4);
    const scatters = new Float32Array(count * 3);
    const seeds = new Float32Array(count * 3);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      sampler.sample(tmp);
      positions[i * 3] = tmp.px;
      positions[i * 3 + 1] = tmp.py;
      positions[i * 3 + 2] = tmp.pz;
      normals[i * 3] = tmp.nx;
      normals[i * 3 + 1] = tmp.ny;
      normals[i * 3 + 2] = tmp.nz;
      skinIndices[i * 4] = tmp.si0;
      skinIndices[i * 4 + 1] = tmp.si1;
      skinIndices[i * 4 + 2] = tmp.si2;
      skinIndices[i * 4 + 3] = tmp.si3;
      skinWeights[i * 4] = tmp.sw0;
      skinWeights[i * 4 + 1] = tmp.sw1;
      skinWeights[i * 4 + 2] = tmp.sw2;
      skinWeights[i * 4 + 3] = tmp.sw3;

      // Full-screen normalized scatter field scaled to the live viewport aspect via uScatterScale
      scatters[i * 3] = (Math.random() - 0.5) * 2.0;
      scatters[i * 3 + 1] = (Math.random() - 0.5) * 2.0;
      scatters[i * 3 + 2] = (Math.random() - 0.5) * 2.0;

      seeds[i * 3] = Math.random() * 0.36;              // intro stagger delay
      seeds[i * 3 + 1] = (Math.random() - 0.5) * 2.0;   // curved swirl arc
      seeds[i * 3 + 2] = Math.random();                 // crumble & intro seed
      sizes[i] = PARTICLES.pointBaseMin + Math.random() * PARTICLES.pointBaseRange;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aNormal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('aSkinIndex', new THREE.BufferAttribute(skinIndices, 4));
    geo.setAttribute('aSkinWeight', new THREE.BufferAttribute(skinWeights, 4));
    geo.setAttribute('aScatter', new THREE.BufferAttribute(scatters, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 12);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uBoneTexture: { value: mesh.skeleton.boneTexture },
        uBoneTextureSize: { value: mesh.skeleton.boneTexture.image.width },
        uBindMatrix: { value: mesh.bindMatrix.clone() },
        uBindMatrixInverse: { value: mesh.bindMatrixInverse.clone() },
        uMeshWorldMatrix: { value: mesh.matrixWorld.clone() },
        uIntro: { value: 0.0 },
        uCrumble: { value: 0.0 },
        uFloorY: { value: -0.9 },
        uTime: { value: 0.0 },
        uPixelRatio: { value: initialDpr },
        uPointSizeScale: { value: PARTICLES.pointSizeScale },
        uPointSizeMin: { value: PARTICLES.pointSizeMin },
        uPointSizeMax: { value: PARTICLES.pointSizeMax },
        uScatterScale: { value: new THREE.Vector3(4.6, 2.6, 1.2) },
        uSoftness: { value: PARTICLES.softnessFalloff }
      },
      vertexShader: vertShader,
      fragmentShader: fragShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    // Placed inside parentGroup alongside model; shader uses worldMatrix directly so no double transform!
    parentGroup.add(pts);
    particleSystems.push({ mesh, pts, geo, mat, count });
  }

  // Sparse ambient background dust particles drifting softly around the stage
  const ambPos = new Float32Array(ambientCount * 3);
  const ambPhase = new Float32Array(ambientCount);
  for (let i = 0; i < ambientCount; i++) {
    ambPos[i * 3] = (Math.random() - 0.5) * 11.5;
    ambPos[i * 3 + 1] = (Math.random() - 0.5) * 6.4;
    ambPos[i * 3 + 2] = -2.0 + Math.random() * 3.2;
    ambPhase[i] = Math.random() * Math.PI * 2;
  }
  const ambGeo = new THREE.BufferGeometry();
  ambGeo.setAttribute('position', new THREE.BufferAttribute(ambPos, 3));
  ambGeo.setAttribute('aPhase', new THREE.BufferAttribute(ambPhase, 1));
  const ambMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: initialDpr }
    },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vA;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.22 + aPhase) * 0.22;
        p.y += cos(uTime * 0.18 + aPhase * 1.3) * 0.18;
        vA = 0.12 + 0.14 * sin(uTime * 1.1 + aPhase);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((3.2 * uPixelRatio) / max(-mv.z, 0.5), 1.0, 4.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        gl_FragColor = vec4(vec3(0.76, 0.84, 0.94), exp(-r2 * 14.0) * vA);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const ambPts = new THREE.Points(ambGeo, ambMat);
  scene.add(ambPts);

  let activeDrawScale = 1.0;

  function setDrawScale(scale) {
    activeDrawScale = THREE.MathUtils.clamp(scale, 0.35, 1.0);
    for (const ps of particleSystems) {
      ps.geo.setDrawRange(0, Math.max(1, Math.round(ps.count * activeDrawScale)));
    }
    ambGeo.setDrawRange(0, Math.max(1, Math.round(ambientCount * activeDrawScale)));
  }

  function setScatterBounds(visW, visH) {
    const sx = Math.max(2.0, visW * 0.58);
    const sy = Math.max(2.0, visH * 0.58);
    const sz = 1.2;
    for (const ps of particleSystems) {
      ps.mat.uniforms.uScatterScale.value.set(sx, sy, sz);
    }
  }

  function refreshBoneTextures() {
    for (const ps of particleSystems) {
      if (ps.mesh.skeleton && ps.mesh.skeleton.boneTexture) {
        ps.mesh.skeleton.boneTexture.needsUpdate = true;
      } else if (ps.mesh.skeleton) {
        ps.mesh.skeleton.computeBoneTexture();
      }
    }
  }

  if (initialDrawScale < 0.999) {
    setDrawScale(initialDrawScale);
  }
  if (typeof options === 'object' && options.visW && options.visH) {
    setScatterBounds(options.visW, options.visH);
  }

  const totalParticles = particleSystems.reduce((s, p) => s + p.count, 0) + ambientCount;

  return {
    totalParticles,
    getActiveParticles: () => Math.round(totalParticles * activeDrawScale),
    getDrawScale: () => activeDrawScale,
    setDrawScale,
    setScatterBounds,
    refreshBoneTextures,
    update(timeSec, introProgress, crumbleProgress, floorY = -0.9, matricesReady = false) {
      if (!matricesReady) parentGroup.updateMatrixWorld(true);
      for (const ps of particleSystems) {
        ps.mesh.skeleton.update();
        if (ps.mesh.skeleton.boneTexture) {
          ps.mat.uniforms.uBoneTexture.value = ps.mesh.skeleton.boneTexture;
          ps.mat.uniforms.uBoneTextureSize.value = ps.mesh.skeleton.boneTexture.image.width;
        }
        ps.mat.uniforms.uBindMatrix.value.copy(ps.mesh.bindMatrix);
        ps.mat.uniforms.uBindMatrixInverse.value.copy(ps.mesh.bindMatrixInverse);
        ps.mat.uniforms.uMeshWorldMatrix.value.copy(ps.mesh.matrixWorld);
        ps.mat.uniforms.uTime.value = timeSec;
        ps.mat.uniforms.uIntro.value = introProgress;
        ps.mat.uniforms.uCrumble.value = crumbleProgress;
        ps.mat.uniforms.uFloorY.value = floorY;
      }
      ambMat.uniforms.uTime.value = timeSec;
    },
    setPixelRatio(pr) {
      for (const ps of particleSystems) ps.mat.uniforms.uPixelRatio.value = pr;
      ambMat.uniforms.uPixelRatio.value = pr;
    },
    dispose() {
      for (const ps of particleSystems) {
        parentGroup.remove(ps.pts);
        ps.geo.dispose();
        ps.mat.dispose();
        if (ps.mesh.skeleton?.boneTexture) {
          ps.mesh.skeleton.boneTexture.dispose();
        }
      }
      scene.remove(ambPts);
      ambGeo.dispose();
      ambMat.dispose();
    }
  };
}
