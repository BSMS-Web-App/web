/*
 * BSMS Chess Arena :: 3D Checkmate Beam Clash Cutscene (Yuta vs Ryu / Sendai Colony Inspired)
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import * as THREE from '/vendor/three/build/three.module.js';

function createStudioEnvScene() {
  const envScene = new THREE.Scene();
  const roomGeo = new THREE.BoxGeometry(30, 20, 30);
  const roomMat = new THREE.MeshBasicMaterial({ color: 0x161224, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(roomGeo, roomMat));
  const panelGeo = new THREE.PlaneGeometry(10, 6);
  const warmMat = new THREE.MeshBasicMaterial({ color: 0xffd1a3, side: THREE.DoubleSide });
  const coolMat = new THREE.MeshBasicMaterial({ color: 0x7db3ff, side: THREE.DoubleSide });
  const warmPanel = new THREE.Mesh(panelGeo, warmMat);
  warmPanel.position.set(10, 6, 8);
  warmPanel.lookAt(0, 0, 0);
  const coolPanel = new THREE.Mesh(panelGeo, coolMat);
  coolPanel.position.set(-10, 5, -6);
  coolPanel.lookAt(0, 0, 0);
  envScene.add(warmPanel, coolPanel);
  return {
    scene: envScene,
    dispose() {
      roomGeo.dispose();
      roomMat.dispose();
      panelGeo.dispose();
      warmMat.dispose();
      coolMat.dispose();
    },
  };
}

// Pre-allocated math scratchpads (zero per-frame GC)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camLook = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _colorTmp = new THREE.Color();

function createConcreteTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1b191d';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle rooftop tile grid & aggregate speckle
  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const v = 20 + Math.floor(Math.random() * 28);
    ctx.fillStyle = `rgb(${v},${v - 1},${v + 2})`;
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = 'rgba(8, 7, 10, 0.72)';
  ctx.lineWidth = 2;
  for (let g = 0; g <= 512; g += 64) {
    ctx.beginPath();
    ctx.moveTo(g, 0);
    ctx.lineTo(g, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, g);
    ctx.lineTo(512, g);
    ctx.stroke();
  }
  // Fractures & blast scorch lines
  ctx.strokeStyle = 'rgba(5, 5, 7, 0.9)';
  for (let c = 0; c < 18; c++) {
    let cx = Math.random() * 512;
    let cy = Math.random() * 512;
    ctx.lineWidth = 1 + Math.random() * 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let s = 0; s < 6; s++) {
      cx += (Math.random() - 0.5) * 60;
      cy += (Math.random() - 0.5) * 60;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  return tex;
}

function createEnergyStreakTexture(hexA, hexB) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, hexA);
  grad.addColorStop(0.5, '#ffffff');
  grad.addColorStop(1, hexB);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 128);

  for (let i = 0; i < 42; i++) {
    const y = Math.random() * 128;
    const h = 2 + Math.random() * 5;
    ctx.fillStyle = Math.random() > 0.45 ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.12)';
    ctx.fillRect(0, y, 256, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

function createRadialGlowTexture(inner, mid, outer) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFighterRig({
  coatColor,
  pantsColor,
  skinColor,
  hairColor,
  accentColor,
  emissiveColor,
  isYutaStyle,
  facingDir, // +1 looks toward +X, -1 looks toward -X
}) {
  const root = new THREE.Group();
  const track = (geo, mat) => ({ geo, mat });
  const disposables = [];

  const mkMat = (opts) => {
    const m = new THREE.MeshStandardMaterial(opts);
    disposables.push(m);
    return m;
  };

  const coatMat = mkMat({ color: coatColor, roughness: 0.72, metalness: 0.08 });
  const trimMat = mkMat({ color: 0x111216, roughness: 0.55, metalness: 0.25 });
  const pantsMat = mkMat({ color: pantsColor, roughness: 0.85, metalness: 0.04 });
  const skinMat = mkMat({ color: skinColor, roughness: 0.62, metalness: 0.02 });
  const hairMat = mkMat({ color: hairColor, roughness: 0.48, metalness: 0.14 });
  const auraMat = mkMat({
    color: accentColor,
    emissive: emissiveColor,
    emissiveIntensity: 2.2,
    roughness: 0.2,
    metalness: 0.1,
  });

  // 1. Boots + Legs grounded at y=0
  const legGeo = new THREE.CapsuleGeometry(0.16, 0.78, 6, 12);
  disposables.push(legGeo);
  const bootGeo = new THREE.BoxGeometry(0.34, 0.2, 0.28);
  disposables.push(bootGeo);

  const legL = new THREE.Mesh(legGeo, pantsMat);
  legL.position.set(-0.18 * facingDir, 0.56, 0.24);
  legL.rotation.z = 0.16 * facingDir;
  legL.castShadow = true;
  root.add(legL);

  const legR = new THREE.Mesh(legGeo, pantsMat);
  legR.position.set(0.22 * facingDir, 0.54, -0.24);
  legR.rotation.z = -0.2 * facingDir;
  legR.castShadow = true;
  root.add(legR);

  const bootL = new THREE.Mesh(bootGeo, trimMat);
  bootL.position.set(-0.24 * facingDir, 0.1, 0.24);
  bootL.castShadow = true;
  root.add(bootL);

  const bootR = new THREE.Mesh(bootGeo, trimMat);
  bootR.position.set(0.3 * facingDir, 0.1, -0.24);
  bootR.castShadow = true;
  root.add(bootR);

  // 2. Torso + Jacket / Hoodie
  const upperPivot = new THREE.Group();
  upperPivot.position.set(0, 1.05, 0);
  root.add(upperPivot);

  const torsoGeo = new THREE.CylinderGeometry(0.36, 0.31, 0.92, 16);
  disposables.push(torsoGeo);
  const torso = new THREE.Mesh(torsoGeo, coatMat);
  torso.position.y = 0.45;
  torso.castShadow = true;
  upperPivot.add(torso);

  // High collar / Hoodie rim
  const collarGeo = new THREE.TorusGeometry(0.26, 0.085, 10, 20);
  disposables.push(collarGeo);
  const collar = new THREE.Mesh(collarGeo, isYutaStyle ? coatMat : trimMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(-0.04 * facingDir, 0.89, 0);
  collar.castShadow = true;
  upperPivot.add(collar);

  // Belt / hoodie strings accent
  const beltGeo = new THREE.CylinderGeometry(0.325, 0.325, 0.1, 16);
  disposables.push(beltGeo);
  const belt = new THREE.Mesh(beltGeo, trimMat);
  belt.position.y = 0.08;
  upperPivot.add(belt);

  if (!isYutaStyle) {
    // Jason hoodie drawstrings & black watch on wrist
    const strGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.36, 8);
    const whiteMat = mkMat({ color: 0xe5e7eb, roughness: 0.4, metalness: 0.1 });
    disposables.push(strGeo);
    for (const zOff of [-0.09, 0.09]) {
      const s = new THREE.Mesh(strGeo, whiteMat);
      s.position.set(0.32 * facingDir, 0.68, zOff);
      s.rotation.z = -0.14 * facingDir;
      upperPivot.add(s);
    }
  } else {
    // Yuta white jujutsu sash/scarf drape
    const scarfGeo = new THREE.TorusGeometry(0.27, 0.055, 8, 18);
    const scarfMat = mkMat({ color: 0xf4f4f5, roughness: 0.6, metalness: 0.05 });
    disposables.push(scarfGeo);
    const scarf = new THREE.Mesh(scarfGeo, scarfMat);
    scarf.rotation.x = Math.PI / 2 + 0.15;
    scarf.position.set(0.02 * facingDir, 0.86, 0);
    upperPivot.add(scarf);
  }

  // 3. Head + Hair + Glowing Cursed Eyes
  const headGroup = new THREE.Group();
  headGroup.position.set(0.04 * facingDir, 1.15, 0);
  upperPivot.add(headGroup);

  const headGeo = new THREE.SphereGeometry(0.25, 20, 18);
  disposables.push(headGeo);
  const head = new THREE.Mesh(headGeo, skinMat);
  head.castShadow = true;
  headGroup.add(head);

  // Glowing eyes facing opponent
  const eyeGeo = new THREE.BoxGeometry(0.06, 0.045, 0.08);
  disposables.push(eyeGeo);
  for (const zOff of [-0.085, 0.085]) {
    const eye = new THREE.Mesh(eyeGeo, auraMat);
    eye.position.set(0.22 * facingDir, 0.03, zOff);
    headGroup.add(eye);
  }

  // Distinctive hair silhouettes (Yuta messy dark spikes vs Jason/Ryu curly blond pompadour)
  if (isYutaStyle) {
    const capGeo = new THREE.SphereGeometry(0.268, 16, 14, 0, Math.PI * 2, 0, Math.PI * 0.62);
    const spikeGeo = new THREE.ConeGeometry(0.09, 0.24, 6);
    disposables.push(capGeo, spikeGeo);
    const cap = new THREE.Mesh(capGeo, hairMat);
    cap.position.y = 0.03;
    headGroup.add(cap);
    for (let s = 0; s < 9; s++) {
      const a = (s / 9) * Math.PI * 2;
      const sp = new THREE.Mesh(spikeGeo, hairMat);
      sp.position.set(Math.cos(a) * 0.18, 0.18 + (s % 2) * 0.04, Math.sin(a) * 0.18);
      sp.rotation.z = -Math.cos(a) * 0.75;
      sp.rotation.x = Math.sin(a) * 0.75;
      headGroup.add(sp);
    }
  } else {
    // Ryu-inspired curly blond pompadour & sweeping side locks
    const puffGeo = new THREE.DodecahedronGeometry(0.145, 1);
    const cannonHairGeo = new THREE.CylinderGeometry(0.12, 0.16, 0.44, 12);
    disposables.push(puffGeo, cannonHairGeo);
    const pomp = new THREE.Mesh(cannonHairGeo, hairMat);
    pomp.position.set(0.08 * facingDir, 0.25, 0);
    pomp.rotation.z = -0.95 * facingDir;
    headGroup.add(pomp);
    for (let c = 0; c < 10; c++) {
      const a = (c / 10) * Math.PI * 2;
      const curl = new THREE.Mesh(puffGeo, hairMat);
      curl.position.set(
        Math.cos(a) * 0.14 - 0.03 * facingDir,
        0.15 + (c % 3) * 0.04,
        Math.sin(a) * 0.17
      );
      headGroup.add(curl);
    }
  }

  // 4. Articulated Left & Right Arm Rigs (shoulder -> upperArm -> elbow -> forearm -> palm -> chargeOrb)
  const makeArm = (zSide) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(0.05 * facingDir, 0.82, zSide * 0.42);
    upperPivot.add(shoulder);

    const upperArmGeo = new THREE.CapsuleGeometry(0.105, 0.36, 6, 10);
    const forearmGeo = new THREE.CapsuleGeometry(0.09, 0.34, 6, 10);
    const handGeo = new THREE.BoxGeometry(0.18, 0.16, 0.09);
    disposables.push(upperArmGeo, forearmGeo, handGeo);

    const upperArm = new THREE.Mesh(upperArmGeo, coatMat);
    upperArm.position.y = -0.22;
    upperArm.castShadow = true;
    shoulder.add(upperArm);

    const elbow = new THREE.Group();
    elbow.position.y = -0.44;
    shoulder.add(elbow);

    const forearm = new THREE.Mesh(forearmGeo, coatMat);
    forearm.position.y = -0.2;
    forearm.castShadow = true;
    elbow.add(forearm);

    const palm = new THREE.Mesh(handGeo, skinMat);
    palm.position.y = -0.44;
    elbow.add(palm);

    return { shoulder, elbow, palm };
  };

  const armLeft = makeArm(1);
  const armRight = makeArm(-1);

  // 5. Floating Stand/Shikigami Crown & Aura Rings behind character
  const auraGroup = new THREE.Group();
  auraGroup.position.set(-0.55 * facingDir, 1.85, 0);
  root.add(auraGroup);

  const ringGeo = new THREE.TorusGeometry(0.88, 0.038, 10, 40);
  const shardGeo = new THREE.OctahedronGeometry(0.18, 0);
  const auraRingMat = new THREE.MeshBasicMaterial({
    color: accentColor,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  disposables.push(ringGeo, shardGeo, auraRingMat);

  const mainRing = new THREE.Mesh(ringGeo, auraRingMat);
  mainRing.rotation.y = Math.PI / 2;
  auraGroup.add(mainRing);

  const shards = [];
  for (let i = 0; i < 6; i++) {
    const sh = new THREE.Mesh(shardGeo, auraMat);
    const ang = (i / 6) * Math.PI * 2;
    sh.position.set(0, Math.cos(ang) * 0.96, Math.sin(ang) * 0.96);
    auraGroup.add(sh);
    shards.push(sh);
  }

  // 6. Ground contact shadow disc
  const contactGeo = new THREE.CircleGeometry(0.95, 24);
  const contactMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  disposables.push(contactGeo, contactMat);
  const contact = new THREE.Mesh(contactGeo, contactMat);
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.02;
  root.add(contact);

  return {
    root,
    upperPivot,
    headGroup,
    armLeft,
    armRight,
    auraGroup,
    mainRing,
    shards,
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
}

export function mountBeamClash3D(container, clashRef) {
  if (!container) return () => {};

  // Detect Software WebGL per Three.js directives (only scales rendering cost)
  const isSoftwareGl = (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param) || '');
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    } catch {
      return false;
    }
  })();

  const width = Math.max(container.clientWidth || window.innerWidth, 320);
  const height = Math.max(container.clientHeight || window.innerHeight, 240);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0c0814);
  scene.fog = new THREE.FogExp2(0x160c1f, 0.021);

  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 140);
  camera.position.set(0, 3.6, 15.5);

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  container.appendChild(renderer.domElement);

  const disposables = [];
  const track = (obj) => {
    disposables.push(obj);
    return obj;
  };

  // Mandatory Studio Environment Reflection
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRig = createStudioEnvScene();
  const envTex = pmrem.fromScene(envRig.scene, 0.04).texture;
  scene.environment = envTex;
  envRig.dispose();
  pmrem.dispose();
  track(envTex);

  // Lighting Rig: Twilight Key + Cool Sky Hemi + Pink/Blue Cursed Energy PointLights + Clash Core Light
  const hemiLight = new THREE.HemisphereLight(0x7c83c8, 0x261510, 0.65);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffb878, 1.35);
  keyLight.position.set(8, 18, 12);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.left = -16;
  keyLight.shadow.camera.right = 16;
  keyLight.shadow.camera.top = 12;
  keyLight.shadow.camera.bottom = -12;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);

  const pinkLight = new THREE.PointLight(0xff38a8, 4.5, 22, 1.6);
  pinkLight.position.set(-7.2, 2.3, 0.4);
  scene.add(pinkLight);

  const blueLight = new THREE.PointLight(0x2898ff, 4.5, 22, 1.6);
  blueLight.position.set(7.2, 2.3, 0.4);
  scene.add(blueLight);

  const clashCoreLight = new THREE.PointLight(0xffffff, 0, 26, 1.4);
  clashCoreLight.position.set(0, 2.2, 0.3);
  scene.add(clashCoreLight);

  // Wasteland Rooftop Terrain & Destroyed Sendai Colony Pillars
  const concreteTex = track(createConcreteTexture());
  concreteTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const floorGeo = track(new THREE.PlaneGeometry(140, 140));
  const floorMat = track(
    new THREE.MeshStandardMaterial({
      map: concreteTex,
      roughness: 0.92,
      metalness: 0.08,
    })
  );
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // Rooftop battle platform slab + crumbling edge parapets
  const deckGeo = track(new THREE.BoxGeometry(24, 0.4, 13));
  const deckMat = track(
    new THREE.MeshStandardMaterial({
      map: concreteTex,
      color: 0x3b3540,
      roughness: 0.85,
      metalness: 0.12,
    })
  );
  const deck = new THREE.Mesh(deckGeo, deckMat);
  deck.position.set(0, -0.19, 0);
  deck.receiveShadow = true;
  scene.add(deck);

  // Shattered skyline silhouettes + broken concrete pillars around perimeter (never a box wall)
  const slabGeo = track(new THREE.BoxGeometry(1, 1, 1));
  const slabMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x26212c,
      roughness: 0.88,
      metalness: 0.14,
    })
  );
  const ruinCount = 34;
  const ruins = new THREE.InstancedMesh(slabGeo, slabMat, ruinCount);
  ruins.frustumCulled = false;
  ruins.castShadow = !isSoftwareGl;
  ruins.receiveShadow = true;
  const ruinData = [];
  for (let i = 0; i < ruinCount; i++) {
    const isFar = i >= 18;
    const x = isFar ? (Math.random() - 0.5) * 84 : (Math.random() - 0.5) * 24;
    const z = isFar ? -18 - Math.random() * 34 : (i % 2 === 0 ? -5.8 : 5.8) + (Math.random() - 0.5) * 2.5;
    const w = isFar ? 2.5 + Math.random() * 5 : 0.7 + Math.random() * 1.4;
    const h = isFar ? 6 + Math.random() * 18 : 0.45 + Math.random() * 2.1;
    const d = isFar ? 2.5 + Math.random() * 5 : 0.6 + Math.random() * 1.2;
    const tilt = isFar ? (Math.random() - 0.5) * 0.12 : (Math.random() - 0.5) * 0.45;
    ruinData.push({ x, y: h * 0.5 - 0.05, z, w, h, d, tilt, hoverAmp: isFar ? 0 : 0.05 + Math.random() * 0.14, phase: Math.random() * Math.PI * 2 });
    _dummy.position.set(x, h * 0.5 - 0.05, z);
    _dummy.rotation.set(tilt * 0.5, Math.random() * Math.PI, tilt);
    _dummy.scale.set(w, h, d);
    _dummy.updateMatrix();
    ruins.setMatrixAt(i, _dummy.matrix);
    _colorTmp.setHSL(0.74, 0.12, 0.16 + Math.random() * 0.12);
    ruins.setColorAt(i, _colorTmp);
  }
  ruins.instanceMatrix.needsUpdate = true;
  if (ruins.instanceColor) ruins.instanceColor.needsUpdate = true;
  scene.add(ruins);

  // Fighters: Player (Yuta-style left) and Jason (Ryu-style right)
  const playerPosX = -8.4;
  const jasonPosX = 8.4;

  const playerRig = createFighterRig({
    coatColor: 0xf4f4f5, // Iconic Yuta white Jujutsu Tech coat
    pantsColor: 0x18181b,
    skinColor: 0xf4d4c3,
    hairColor: 0x16161c,
    accentColor: 0xf472b6,
    emissiveColor: 0xec4899,
    isYutaStyle: true,
    facingDir: 1,
  });
  playerRig.root.position.set(playerPosX, 0, 0);
  scene.add(playerRig.root);

  const jasonRig = createFighterRig({
    coatColor: 0x141418, // Jason's black hoodie
    pantsColor: 0x1f2430,
    skinColor: 0xf5d6c6,
    hairColor: 0xe6c15a, // Curly blond hair
    accentColor: 0x38bdf8,
    emissiveColor: 0x2563eb,
    isYutaStyle: false,
    facingDir: -1,
  });
  jasonRig.root.position.set(jasonPosX, 0, 0);
  scene.add(jasonRig.root);

  // Charging Orbs at fighters' raised palms during buildup & firing
  const orbGeo = track(new THREE.SphereGeometry(0.45, 24, 24));
  const haloTex = track(createRadialGlowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0.65)', 'rgba(255,255,255,0)'));

  const makeChargeOrb = (coreColor, glowColor) => {
    const grp = new THREE.Group();
    const coreMat = track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
      })
    );
    const shellMat = track(
      new THREE.MeshBasicMaterial({
        color: coreColor,
        transparent: true,
        opacity: 0.58,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const ringGeo = track(new THREE.TorusGeometry(0.65, 0.032, 8, 36));
    const ringMat = track(
      new THREE.MeshBasicMaterial({
        color: glowColor,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const core = new THREE.Mesh(orbGeo, coreMat);
    core.scale.setScalar(0.56);
    const shell = new THREE.Mesh(orbGeo, shellMat);
    const ringA = new THREE.Mesh(ringGeo, ringMat);
    const ringB = new THREE.Mesh(ringGeo, ringMat);
    ringB.rotation.x = Math.PI / 2;
    const spriteMat = track(
      new THREE.SpriteMaterial({
        map: haloTex,
        color: coreColor,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const halo = new THREE.Sprite(spriteMat);
    halo.scale.set(2.4, 2.4, 1);

    grp.add(core, shell, ringA, ringB, halo);
    scene.add(grp);
    return { grp, ringA, ringB, shell, halo };
  };

  const pinkCharge = makeChargeOrb(0xff4db8, 0xf9a8d4);
  pinkCharge.grp.position.set(playerPosX + 1.15, 2.25, 0);

  const blueCharge = makeChargeOrb(0x38bdf8, 0x93c5fd);
  blueCharge.grp.position.set(jasonPosX - 1.15, 2.25, 0);

  // Volumetric 3D Energy Beams (Inner Core + Outer Sheath + Helical Spirals)
  const pinkTex = track(createEnergyStreakTexture('#be185d', '#f472b6'));
  const blueTex = track(createEnergyStreakTexture('#1d4ed8', '#38bdf8'));

  const makeHelixGeo = (turns = 4.5, radius = 0.52) => {
    const pts = [];
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const ang = t * Math.PI * 2 * turns;
      pts.push(new THREE.Vector3(t - 0.5, Math.cos(ang) * radius, Math.sin(ang) * radius));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    return track(new THREE.TubeGeometry(curve, 64, 0.048, 8, false));
  };

  const beamCoreGeo = track(new THREE.CylinderGeometry(0.18, 0.18, 1, 16, 1, true));
  beamCoreGeo.rotateZ(Math.PI / 2);
  const beamSheathGeo = track(new THREE.CylinderGeometry(0.42, 0.42, 1, 20, 1, true));
  beamSheathGeo.rotateZ(Math.PI / 2);
  const helixGeo = makeHelixGeo(4.5, 0.56);

  const makeBeamMesh = (colorHex, tex) => {
    const grp = new THREE.Group();
    const coreMat = track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const sheathMat = track(
      new THREE.MeshBasicMaterial({
        map: tex,
        color: colorHex,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const helixMat = track(
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const core = new THREE.Mesh(beamCoreGeo, coreMat);
    const sheath = new THREE.Mesh(beamSheathGeo, sheathMat);
    const helix = new THREE.Mesh(helixGeo, helixMat);
    grp.add(core, sheath, helix);
    grp.visible = false;
    scene.add(grp);
    return { grp, core, sheath, helix, tex };
  };

  const pinkBeam = makeBeamMesh(0xff52b5, pinkTex);
  const blueBeam = makeBeamMesh(0x38bdf8, blueTex);

  // Clash Collision Sphere + Shockwave Rings
  const clashGrp = new THREE.Group();
  clashGrp.position.set(0, 2.25, 0);
  clashGrp.visible = false;
  scene.add(clashGrp);

  const clashSphereGeo = track(new THREE.SphereGeometry(0.75, 24, 24));
  const clashCoreMesh = new THREE.Mesh(
    clashSphereGeo,
    track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
      })
    )
  );
  const clashOuterMesh = new THREE.Mesh(
    clashSphereGeo,
    track(
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  clashOuterMesh.scale.setScalar(1.45);
  const shockRingGeo = track(new THREE.RingGeometry(0.95, 1.18, 36));
  const shockRingA = new THREE.Mesh(
    shockRingGeo,
    track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  shockRingA.rotation.y = Math.PI / 2;
  const shockRingB = shockRingA.clone();
  shockRingB.rotation.set(0.4, Math.PI / 2, 0.4);
  const clashHalo = new THREE.Sprite(
    track(
      new THREE.SpriteMaterial({
        map: haloTex,
        color: 0xfef08a,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  clashHalo.scale.set(4.5, 4.5, 1);
  clashGrp.add(clashCoreMesh, clashOuterMesh, shockRingA, shockRingB, clashHalo);

  // Flying Sparks & Debris Particles (InstancedMesh)
  const sparkCount = 130;
  const sparkGeo = track(new THREE.OctahedronGeometry(0.08, 0));
  const sparkMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const sparks = new THREE.InstancedMesh(sparkGeo, sparkMat, sparkCount);
  sparks.frustumCulled = false;
  const sparkState = [];
  for (let i = 0; i < sparkCount; i++) {
    sparkState.push({
      pos: new THREE.Vector3((Math.random() - 0.5) * 16, Math.random() * 4, (Math.random() - 0.5) * 6),
      vel: new THREE.Vector3((Math.random() - 0.5) * 8, 1 + Math.random() * 5, (Math.random() - 0.5) * 8),
      life: Math.random(),
      kind: i % 3,
    });
    _colorTmp.setHex(i % 3 === 0 ? 0xf472b6 : i % 3 === 1 ? 0x38bdf8 : 0xfef08a);
    sparks.setColorAt(i, _colorTmp);
  }
  if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;
  scene.add(sparks);

  // Pre-compile shaders cleanly on GPU
  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  let disposed = false;
  let frameId = 0;
  let powerSmooth = 50;
  const clock = new THREE.Clock();

  function afterDraw(cb) {
    const gl = renderer.getContext();
    if (!gl || !gl.fenceSync) {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function handleResize() {
    if (disposed || !container) return;
    const w = Math.max(container.clientWidth || window.innerWidth, 320);
    const h = Math.max(container.clientHeight || window.innerHeight, 240);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  }
  window.addEventListener('resize', handleResize);

  const originLeft = playerPosX + 1.15;
  const originRight = jasonPosX - 1.15;

  function tick() {
    if (disposed) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.getElapsedTime();
    const st = clashRef.current || { phase: 'buildup', power: 50, resolved: null, taps: 0, lastTapAt: 0, lastJasonPulseAt: 0 };

    const targetPower = typeof st.power === 'number' ? st.power : 50;
    powerSmooth = THREE.MathUtils.damp(powerSmooth, targetPower, 14, dt);

    const isBuildup = st.phase === 'buildup';
    const isResolved = !!st.resolved;
    const clashX = THREE.MathUtils.lerp(originLeft + 0.6, originRight - 0.6, powerSmooth / 100);

    // 1. Articulated Fighter Poses: Smoothly raise hands toward opponent during buildup!
    const raiseProgress = isBuildup ? THREE.MathUtils.smoothstep(elapsed, 0.55, 2.55) : 1;
    const recoil = !isBuildup ? Math.sin(elapsed * 22) * 0.04 : 0;

    // Player (facing +X): resting arms down (-0.15z) -> stretched straight toward +X (+1.48 rad!)
    const pShoulderPitch = THREE.MathUtils.lerp(0.18, 1.48, raiseProgress) + recoil;
    const pElbowBend = THREE.MathUtils.lerp(-0.45, 0.1, raiseProgress);
    playerRig.armLeft.shoulder.rotation.set(-0.18 * raiseProgress, 0, pShoulderPitch);
    playerRig.armRight.shoulder.rotation.set(0.18 * raiseProgress, 0, pShoulderPitch);
    playerRig.armLeft.elbow.rotation.z = pElbowBend;
    playerRig.armRight.elbow.rotation.z = pElbowBend;
    playerRig.upperPivot.rotation.z = THREE.MathUtils.lerp(0.05, -0.14, raiseProgress);

    // Jason (facing -X): resting arms down -> raised forward toward -X (-1.48 rad!)
    const jShoulderPitch = THREE.MathUtils.lerp(-0.18, -1.48, raiseProgress) - recoil;
    const jElbowBend = THREE.MathUtils.lerp(0.45, -0.1, raiseProgress);
    jasonRig.armLeft.shoulder.rotation.set(-0.18 * raiseProgress, 0, jShoulderPitch);
    jasonRig.armRight.shoulder.rotation.set(0.18 * raiseProgress, 0, jShoulderPitch);
    jasonRig.armLeft.elbow.rotation.z = jElbowBend;
    jasonRig.armRight.elbow.rotation.z = jElbowBend;
    jasonRig.upperPivot.rotation.z = THREE.MathUtils.lerp(-0.05, 0.14, raiseProgress);

    // Rotate Shikigami / Granite Aura rings & shards
    playerRig.auraGroup.rotation.x = elapsed * 1.4;
    jasonRig.auraGroup.rotation.x = -elapsed * 1.6;
    for (let i = 0; i < 6; i++) {
      playerRig.shards[i].rotation.y = elapsed * 2.4 + i;
      jasonRig.shards[i].rotation.y = -elapsed * 2.4 + i;
    }

    // 2. Charging Orbs scale & spin
    const tapBoost = Math.max(0, 1 - (performance.now() - (st.lastTapAt || 0)) / 240);
    const jasonBoost = Math.max(0, 1 - (performance.now() - (st.lastJasonPulseAt || 0)) / 260);
    const orbScaleP = isBuildup ? 0.15 + raiseProgress * 1.15 + Math.sin(elapsed * 20) * 0.08 : 0.95 + tapBoost * 0.45;
    const orbScaleJ = isBuildup ? 0.15 + raiseProgress * 1.15 + Math.cos(elapsed * 20) * 0.08 : 0.95 + jasonBoost * 0.4;

    pinkCharge.grp.scale.setScalar(orbScaleP);
    pinkCharge.ringA.rotation.z = elapsed * 6;
    pinkCharge.ringB.rotation.y = elapsed * 8;
    blueCharge.grp.scale.setScalar(orbScaleJ);
    blueCharge.ringA.rotation.z = -elapsed * 6.5;
    blueCharge.ringB.rotation.y = -elapsed * 8.5;

    // 3. Beams + Collision Core visibility & stretch
    if (isBuildup) {
      pinkBeam.grp.visible = false;
      blueBeam.grp.visible = false;
      clashGrp.visible = false;
      clashCoreLight.intensity = 0;
      pinkLight.intensity = 3 + raiseProgress * 6;
      blueLight.intensity = 3 + raiseProgress * 6;
    } else {
      pinkBeam.grp.visible = true;
      blueBeam.grp.visible = true;
      clashGrp.visible = true;

      const pLen = Math.max(0.4, clashX - originLeft);
      const jLen = Math.max(0.4, originRight - clashX);

      pinkBeam.grp.position.set(originLeft + pLen * 0.5, 2.25, 0);
      const pThick = 0.85 + (powerSmooth / 100) * 0.65 + tapBoost * 0.45 + Math.sin(elapsed * 42) * 0.06;
      pinkBeam.grp.scale.set(pLen, pThick, pThick);
      pinkBeam.helix.rotation.x = elapsed * 14;
      pinkTex.offset.x -= dt * 4.5;

      blueBeam.grp.position.set(clashX + jLen * 0.5, 2.25, 0);
      const jThick = 0.85 + ((100 - powerSmooth) / 100) * 0.65 + jasonBoost * 0.35 + Math.cos(elapsed * 42) * 0.06;
      blueBeam.grp.scale.set(jLen, jThick, jThick);
      blueBeam.helix.rotation.x = -elapsed * 15;
      blueTex.offset.x += dt * 4.8;

      clashGrp.position.set(clashX, 2.25, 0);
      const clashSize = isResolved ? 2.6 + Math.sin(elapsed * 25) * 0.3 : 1.05 + (tapBoost + jasonBoost) * 0.35 + Math.sin(elapsed * 36) * 0.12;
      clashGrp.scale.setScalar(clashSize);
      shockRingA.rotation.z = elapsed * 7;
      shockRingB.rotation.x = elapsed * 9;
      clashCoreLight.position.set(clashX, 2.4, 0.8);
      clashCoreLight.intensity = 9 + Math.sin(elapsed * 30) * 3;
      clashCoreLight.color.setHex(powerSmooth > 55 ? 0xf472b6 : powerSmooth < 45 ? 0x38bdf8 : 0xfef08a);
    }

    // 4. Rubble hover during cursed energy pressure & Collision Sparks
    for (let i = 0; i < ruinCount; i++) {
      const r = ruinData[i];
      if (r.hoverAmp > 0) {
        const lift = r.hoverAmp * (isBuildup ? raiseProgress : 1) * (1 + Math.sin(elapsed * 3 + r.phase));
        _dummy.position.set(r.x, r.y + lift, r.z);
        _dummy.rotation.set(r.tilt * 0.5, r.phase, r.tilt);
        _dummy.scale.set(r.w, r.h, r.d);
        _dummy.updateMatrix();
        ruins.setMatrixAt(i, _dummy.matrix);
      }
    }
    ruins.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < sparkCount; i++) {
      const sp = sparkState[i];
      sp.life -= dt * (isBuildup ? 0.65 : 1.75);
      if (sp.life <= 0) {
        sp.life = 0.6 + Math.random() * 0.7;
        if (isBuildup) {
          const fromLeft = i % 2 === 0;
          sp.pos.set((fromLeft ? playerPosX : jasonPosX) + (Math.random() - 0.5) * 2.5, 0.2, (Math.random() - 0.5) * 2.5);
          sp.vel.set((Math.random() - 0.5) * 1.2, 2.2 + Math.random() * 2.8, (Math.random() - 0.5) * 1.2);
        } else {
          sp.pos.set(clashX + (Math.random() - 0.5) * 0.4, 2.25 + (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4);
          sp.vel.set((Math.random() - 0.5) * 14, (Math.random() - 0.3) * 10, (Math.random() - 0.5) * 12);
        }
      } else {
        sp.pos.addScaledVector(sp.vel, dt);
        if (!isBuildup) sp.vel.y -= 9.5 * dt;
      }
      _dummy.position.copy(sp.pos);
      const s = Math.max(0.01, sp.life * (isBuildup ? 0.8 : 1.3));
      _dummy.scale.set(s, s, s);
      _dummy.rotation.set(elapsed * 5 + i, elapsed * 3, 0);
      _dummy.updateMatrix();
      sparks.setMatrixAt(i, _dummy.matrix);
    }
    sparks.instanceMatrix.needsUpdate = true;

    // 5. Multi-Angle Cinematic Camera Direction (Yuta vs Ryu choreography!)
    let shake = 0;
    if (isBuildup) {
      if (elapsed < 1.15) {
        // Shot 1: Dramatic low sweeping intro over Yuta's shoulder toward Ryu/Jason
        const k = elapsed / 1.15;
        _camPos.set(THREE.MathUtils.lerp(-11.5, -9.8, k), THREE.MathUtils.lerp(1.65, 2.55, k), THREE.MathUtils.lerp(4.2, 5.2, k));
        _camLook.set(THREE.MathUtils.lerp(2.0, 7.8, k), 2.1, 0);
      } else if (elapsed < 2.25) {
        // Shot 2: Cut across to Ryu/Jason raising his hands & charging Granite Blast
        const k = (elapsed - 1.15) / 1.1;
        _camPos.set(THREE.MathUtils.lerp(4.6, 5.4, k), THREE.MathUtils.lerp(2.4, 2.75, k), THREE.MathUtils.lerp(4.8, 3.8, k));
        _camLook.set(jasonPosX - 0.5, 2.15, 0);
      } else {
        // Shot 3: Pull back into epic wide Sendai Colony clash frame as hands lock forward!
        const k = (elapsed - 2.25) / 0.95;
        _camPos.set(THREE.MathUtils.lerp(1.5, 0, k), THREE.MathUtils.lerp(3.2, 3.6, k), THREE.MathUtils.lerp(12.2, 15.2, k));
        _camLook.set(0, 2.05, 0);
        shake = k * 0.09;
      }
      camera.position.lerp(_camPos, Math.min(1, dt * 8));
      camera.lookAt(_camLook);
    } else if (isResolved) {
      const winnerX = st.resolved === 'player' ? jasonPosX : playerPosX;
      _camPos.set(winnerX * 0.35, 3.4, 12.2);
      _camLook.set(winnerX * 0.75, 2.1, 0);
      camera.position.lerp(_camPos, Math.min(1, dt * 4));
      camera.lookAt(_camLook);
      shake = 0.28;
    } else {
      // Active Beam Clash: subtle dynamic orbit tracking clashX + intense vibration
      _camPos.set(
        clashX * 0.28 + Math.sin(elapsed * 0.75) * 1.8,
        3.15 + Math.cos(elapsed * 0.55) * 0.45,
        14.6 - (tapBoost + jasonBoost) * 0.45
      );
      _camLook.set(clashX * 0.55, 2.15, 0);
      camera.position.lerp(_camPos, Math.min(1, dt * 6));
      camera.lookAt(_camLook);
      shake = 0.08 + tapBoost * 0.16 + jasonBoost * 0.12;
    }

    if (shake > 0) {
      camera.position.x += (Math.random() - 0.5) * shake;
      camera.position.y += (Math.random() - 0.5) * shake;
    }

    renderer.render(scene, camera);
    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }
  }

  frameId = requestAnimationFrame(tick);

  return () => {
    disposed = true;
    cancelAnimationFrame(frameId);
    window.clearTimeout(frameId);
    window.removeEventListener('resize', handleResize);
    playerRig.dispose();
    jasonRig.dispose();
    disposables.forEach((d) => {
      try { d.dispose(); } catch {}
    });
    renderer.dispose();
    if (renderer.domElement && renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
  };
}
