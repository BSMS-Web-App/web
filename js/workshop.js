/*
 * BSMS Web — Elf & Co.
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * A workshop tycoon set in Santa's factory: make toys at the machines, stock
 * the shelves and serve the queue at the counter, then pour the takings back
 * into new production lines, wider shelves, faster belts and more elf hands.
 * There is no closing time and no way to lose — only a bigger shop to build.
 * The world is drawn with the tiny WebGL renderer in js/workshop-engine.js;
 * everything else — shoppers, helpers, upgrades and the HUD — lives here.
 *
 * === NEW: ELF & CO. === the Frostfall tower defense has been replaced.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var rgb = function (hex) { return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]; };
  var TAU = Math.PI * 2;

  var FF = window.FFEngine;
  var mat = FF ? FF.mat : null;

  /* ---------------------------------------------------------------- tuning */
  var START_COINS = 200;
  var DAY_SECONDS = 170;      /* one trading day, 8 AM to 8 PM */
  var PLAYER_SPEED = 5.7;
  var CARRY_CAP = 5;
  var SERVE_ZONE = { x: 0.7, z: 6.0, r: 2.9 };
  var PICK_REACH = 2.05;
  var SHELF_REACH = 2.15;
  var MACHINE_Z = -6.9;
  var SHELF_Z = -0.6;

  /* Coins earned in total to reach each rank. Rank 5 relights the Wonderworks. */
  var RANKS = [0, 1200, 4000, 11000, 36000];
  var RANK_TITLES = ['CORNER STALL', 'LITTLE SHOP', 'FACTORY FLOOR', 'POLE FAVOURITE', 'THE WONDERWORKS'];
  var GLOW_RATE = 1.12;       /* the endless light: +12% on every gift, compounding */

  var TOY = {
    teddy: { name: 'TEDDY BEAR', short: 'TEDDY', price: 20, color: rgb(0xc98a4b), trim: rgb(0x8a5a2b) },
    train: { name: 'TOY TRAIN', short: 'TRAIN', price: 37, color: rgb(0xd4402f), trim: rgb(0x8f2318) },
    doll: { name: 'DOLL', short: 'DOLL', price: 62, color: rgb(0xf2a0b5), trim: rgb(0x8a3a52) }
  };
  var TYPE_ORDER = ['teddy', 'train', 'doll'];

  var C = {
    night: rgb(0x140c18),
    snow: rgb(0xdde8f2),
    snow2: rgb(0xc4d5e6),
    floorA: rgb(0xa9743f),
    floorB: rgb(0x95623a),
    floorDark: rgb(0x6b4526),
    wall: rgb(0x6d4a33),
    wallDark: rgb(0x51361f),
    wainscot: rgb(0x805736),
    trim: rgb(0x40291a),
    cream: rgb(0xf7ead0),
    red: rgb(0xc33a30),
    redDark: rgb(0x8c2620),
    green: rgb(0x2f7a52),
    greenDark: rgb(0x1d5236),
    gold: rgb(0xffc247),
    goldDark: rgb(0xc9871f),
    star: rgb(0xfff2a8),
    wood: rgb(0x8a5a32),
    woodDark: rgb(0x5c3a1f),
    metal: rgb(0x9aa6b0),
    metalDark: rgb(0x5b6873),
    skin: rgb(0xe9bb90),
    skin2: rgb(0xc58d62),
    black: rgb(0x1a1210),
    glass: rgb(0x9fd8f2),
    glassDark: rgb(0x5c9ec2),
    rug: rgb(0xa33128),
    rugDark: rgb(0x74221c),
    toyTeddy: rgb(0xc98a4b),
    toyTrain: rgb(0xd4402f),
    toyDoll: rgb(0xf2a0b5),
    fur: rgb(0xeef3f7),
    furShade: rgb(0xd2dde8),
    beak: rgb(0xf0a03a)
  };

  /* ---------------------------------------------------------------- layout */
  /* A lane is a machine on the back wall plus the shelf that sells its toys.
     The teddy line is open on day one; the other two have to be bought. */
  var LANES = [
    { type: 'teddy', x: -9.2, build: 0, rank: 1 },
    { type: 'train', x: 0, build: 1350, rank: 2 },
    { type: 'doll', x: 9.2, build: 3600, rank: 3 }
  ];
  var COUNTER = { x: 0, z: 6.6 };
  var DOOR = { x: -13.4, z: 10.2 };
  var SPAWN = { x: -13.4, z: 9.0 };
  var PLAYER_START = { x: 0, z: 3.0 };

  function upgradeCost(def, level) {
    return Math.round(def.base * Math.pow(def.growth, level) / 5) * 5;
  }

  var UPGRADES = [
    {
      id: 'stocker', name: 'HIRE STOCKER', desc: 'An elf stocks the shelves', max: 4, base: 360, growth: 1.7,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="9" y="2" width="12" height="5" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="8" y="8" width="14" height="7" fill="#f1caa1" stroke="#0e0704" stroke-width="2"/><circle cx="12" cy="11" r="1" fill="#1a1210"/><circle cx="18" cy="11" r="1" fill="#1a1210"/><rect x="6" y="16" width="18" height="11" fill="#2f7a52" stroke="#0e0704" stroke-width="2"/><rect x="12" y="19" width="6" height="8" fill="#f7ead0" stroke="#0e0704" stroke-width="1.5"/><rect x="2" y="22" width="8" height="7" fill="#c98a4b" stroke="#0e0704" stroke-width="2"/></svg>'
    },
    {
      id: 'cashier', name: 'HIRE CASHIER', desc: 'An elf runs the register', max: 2, base: 800, growth: 2.2,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="10" y="2" width="12" height="5" fill="#c33a30" stroke="#0e0704" stroke-width="2"/><rect x="9" y="8" width="13" height="7" fill="#f1caa1" stroke="#0e0704" stroke-width="2"/><circle cx="13" cy="11" r="1" fill="#1a1210"/><circle cx="19" cy="11" r="1" fill="#1a1210"/><rect x="7" y="16" width="17" height="11" fill="#2f7a52" stroke="#0e0704" stroke-width="2"/><circle cx="25" cy="23" r="5" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="24" y="20" width="2" height="6" fill="#8f5f13"/></svg>'
    },
    {
      id: 'tune', name: 'MACHINE TUNE-UP', desc: 'All machines run faster', max: 6, base: 240, growth: 1.5,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="8" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><circle cx="16" cy="16" r="3" fill="#1a1210"/><rect x="14" y="1" width="4" height="6" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><rect x="14" y="25" width="4" height="6" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><rect x="1" y="14" width="6" height="4" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><rect x="25" y="14" width="6" height="4" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/></svg>'
    },
    {
      id: 'shelf', name: 'WIDER SHELVES', desc: '+2 slots on every shelf', max: 3, base: 360, growth: 1.8,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="4" width="26" height="24" fill="#8a5a32" stroke="#0e0704" stroke-width="2"/><rect x="5" y="8" width="22" height="3" fill="#f7ead0"/><rect x="5" y="18" width="22" height="3" fill="#f7ead0"/><rect x="7" y="11" width="5" height="7" fill="#ffc247" stroke="#0e0704" stroke-width="1.5"/><rect x="14" y="11" width="5" height="7" fill="#c33a30" stroke="#0e0704" stroke-width="1.5"/><rect x="21" y="11" width="4" height="7" fill="#2f7a52" stroke="#0e0704" stroke-width="1.5"/><rect x="8" y="21" width="6" height="5" fill="#f2a0b5" stroke="#0e0704" stroke-width="1.5"/><rect x="18" y="21" width="6" height="5" fill="#9fd8f2" stroke="#0e0704" stroke-width="1.5"/></svg>'
    },
    {
      id: 'price', name: 'PRICE TAGS', desc: '+15% on every sale', max: 5, base: 560, growth: 1.75,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="4" y="4" width="18" height="18" fill="#f7ead0" stroke="#0e0704" stroke-width="2" transform="rotate(-8 13 13)"/><rect x="20" y="20" width="9" height="9" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><circle cx="10" cy="10" r="2" fill="#c33a30"/><rect x="8" y="16" width="10" height="2" fill="#8a5a2b"/><rect x="8" y="19" width="7" height="2" fill="#8a5a2b"/></svg>'
    },
    {
      id: 'ads', name: 'MARKETING', desc: 'More shoppers, more often', max: 4, base: 440, growth: 1.8,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 12h6l10-6v20l-10-6H4z" fill="#c33a30" stroke="#0e0704" stroke-width="2"/><rect x="20" y="12" width="6" height="8" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><rect x="26" y="9" width="4" height="3" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="26" y="15" width="4" height="3" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="26" y="21" width="4" height="3" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="8" y="18" width="4" height="8" fill="#8a5a2b" stroke="#0e0704" stroke-width="2"/></svg>'
    },
    {
      /* No ceiling: once the shop is built out this is what the coins go into. */
      id: 'glow', name: 'WONDERWORKS GLOW', desc: '+12% on every gift, forever', max: Infinity, base: 14000, growth: 1.22, rank: RANKS.length,
      icon: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="26" width="26" height="4" fill="#8a5a32" stroke="#0e0704" stroke-width="2"/><path d="M8 26V16a8 8 0 0 1 16 0v10z" fill="#ffc247" stroke="#0e0704" stroke-width="2"/><rect x="14" y="20" width="4" height="6" fill="#8c2620"/><path d="M16 2v5M3 10l4 2M29 10l-4 2" stroke="#ffe6a8" stroke-width="2"/></svg>'
    }
  ];

  var CUSTOMER_KINDS = [
    { id: 'elf-red', coat: C.red, coatDark: C.redDark, hat: C.red, hatTrim: C.cream, skin: C.skin, scale: 1, ears: true },
    { id: 'elf-green', coat: C.green, coatDark: C.greenDark, hat: C.green, hatTrim: C.cream, skin: C.skin, scale: 0.96, ears: true },
    { id: 'yeti', coat: C.fur, coatDark: C.furShade, hat: null, hatTrim: null, skin: C.fur, scale: 1.14, ears: false, yeti: true },
    { id: 'penguin', coat: C.black, coatDark: rgb(0x0f0b0a), hat: null, hatTrim: null, skin: C.fur, scale: 0.9, ears: false, penguin: true }
  ];

  /* ---------------------------------------------------------------- DOM */
  var ui = {};
  var coarsePointer = false;
  try {
    coarsePointer = window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0;
  } catch (error) { coarsePointer = false; }

  function cacheDom() {
    ui.stage = $('ec-stage');
    ui.canvas = $('ec-canvas');
    ui.fx = $('ec-fx');
    ui.banner = $('ec-banner');
    ui.bannerTitle = $('ec-banner-title');
    ui.bannerSub = $('ec-banner-sub');
    ui.hud = $('ec-hud');
    ui.coins = $('ec-coins');
    ui.earned = $('ec-earned');
    ui.goal = $('ec-goal');
    ui.rank = $('ec-rank');
    ui.progress = $('ec-progress');
    ui.day = $('ec-day');
    ui.clock = $('ec-clock');
    ui.pauseButton = $('ec-pause');
    ui.hint = $('ec-hint');
    ui.hintText = $('ec-hint-text');
    ui.shop = $('ec-shop');
    ui.cards = $('ec-cards');
    ui.title = $('ec-title');
    ui.start = $('ec-start');
    ui.pauseScreen = $('ec-pause-screen');
    ui.resume = $('ec-resume');
    ui.pauseRestart = $('ec-pause-restart');
    ui.pauseTitle = $('ec-pause-title');
    ui.fallback = $('ec-fallback');
  }

  /* ---------------------------------------------------------------- renderer */
  var renderer = null;
  var fxCtx = null;
  var view = { w: 1, h: 1, dpr: 1 };
  var cam = { eye: [0, 30, 25], target: [0, 0, 0.6], ortho: 20 };
  var camRig = { x: 0, follow: false };
  var camProj = null;
  var camView = null;
  var staticObjects = [];

  function resize() {
    if (!renderer) return;
    var w = ui.stage.clientWidth || window.innerWidth;
    var h = ui.stage.clientHeight || window.innerHeight;
    view.w = w;
    view.h = h;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    ui.fx.width = Math.max(1, Math.floor(w * view.dpr));
    ui.fx.height = Math.max(1, Math.floor(h * view.dpr));
    ui.fx.style.width = w + 'px';
    ui.fx.style.height = h + 'px';
    fxCtx = ui.fx.getContext('2d');
    fxCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    applyCamera();
  }

  function applyCamera() {
    if (!renderer) return;
    var aspect = view.w / Math.max(1, view.h);
    camRig.follow = aspect < 0.95;
    var ortho = camRig.follow ? 22 : Math.max(32 / aspect, 17);
    cam.ortho = ortho;
    var halfH = ortho / 2;
    var halfW = halfH * aspect;
    var focusX = camRig.follow ? player.x : 0;
    var maxX = Math.max(0, 17.6 - halfW);
    camRig.x = clamp(focusX, -maxX, maxX);
    if (camRig.follow) camRig.x = lerp(camRig.x, clamp(focusX, -maxX, maxX), 0.35);
    cam.eye = [camRig.x, 22, 27];
    cam.target = [camRig.x, 0, 0];
    camProj = mat.ortho(-halfW, halfW, -halfH, halfH, 0.1, 220);
    camView = mat.lookAt(cam.eye, cam.target, [0, 1, 0]);
    renderer.setCamera(cam.eye, cam.target, 0, ortho);
  }

  function project(x, y, z) {
    if (!camProj || !camView) return null;
    var vx = camView[0] * x + camView[4] * y + camView[8] * z + camView[12];
    var vy = camView[1] * x + camView[5] * y + camView[9] * z + camView[13];
    var vz = camView[2] * x + camView[6] * y + camView[10] * z + camView[14];
    var cw = camProj[3] * vx + camProj[7] * vy + camProj[11] * vz + camProj[15];
    if (cw <= 0.0001) return null;
    var cx = camProj[0] * vx + camProj[4] * vy + camProj[8] * vz + camProj[12];
    var cy = camProj[1] * vx + camProj[5] * vy + camProj[9] * vz + camProj[13];
    return { x: (cx / cw * 0.5 + 0.5) * view.w, y: (1 - (cy / cw * 0.5 + 0.5)) * view.h };
  }

  function worldFromScreen(px, py) {
    var o = project(0, 0, 0);
    var ex = project(1, 0, 0);
    var ez = project(0, 0, 1);
    if (!o || !ex || !ez) return null;
    var ax = ex.x - o.x, az = ez.x - o.x;
    var bx = ex.y - o.y, bz = ez.y - o.y;
    var det = ax * bz - az * bx;
    if (Math.abs(det) < 0.00001) return null;
    var dx = px - o.x, dy = py - o.y;
    return { x: (dx * bz - az * dy) / det, z: (ax * dy - dx * bx) / det };
  }

  function addPart(list, geo, color, pos, size, opts) {
    var o = { geo: geo, color: color, model: mat.compose(pos, (opts && opts.rot) || [0, 0, 0], size) };
    if (opts) {
      if (opts.alpha !== undefined) o.alpha = opts.alpha;
      if (opts.pattern) { o.pattern = true; o.tile = opts.tile || 1; }
    }
    list.push(o);
    return o;
  }

  function addBatch(name, matrices, color) {
    if (!matrices.length) return;
    var geo = renderer.batchGeometry(name, matrices);
    if (!geo) return;
    staticObjects.push({ geo: geo, color: color, model: mat.identity() });
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------------------------------------------------------------- world */
  function buildStaticWorld() {
    staticObjects.length = 0;

    /* Snowbank outside, then the workshop floor. */
    addPart(staticObjects, 'cube', C.snow, [0, -1.4, 4], [140, 2, 140]);

    addPart(staticObjects, 'cube', C.floorDark, [0, -0.15, 0], [36, 0.4, 22]);
    var planksA = [], planksB = [];
    for (var pz = -10.4; pz <= 10.6; pz += 1.0) {
      var target = (Math.round(pz * 2) % 2 === 0) ? planksA : planksB;
      target.push(mat.compose([0, 0.05, pz], [0, 0, 0], [35.4, 0.12, 0.92]));
    }
    addBatch('cube', planksA, C.floorA);
    addBatch('cube', planksB, C.floorB);

    /* Front door rug. */
    addPart(staticObjects, 'cube', C.goldDark, [-13.4, 0.13, 9.4], [4.6, 0.08, 2.4]);
    addPart(staticObjects, 'cube', C.rug, [-13.4, 0.17, 9.4], [4.1, 0.08, 2.0]);
    addPart(staticObjects, 'cube', C.rugDark, [-13.4, 0.2, 9.4], [3.3, 0.06, 1.4]);

    /* Runner from the shelves to the counter, plus workshop clutter. */
    addPart(staticObjects, 'cube', C.gold, [0, 0.18, 3.1], [3.5, 0.06, 4.4]);
    addPart(staticObjects, 'cube', C.greenDark, [0, 0.22, 3.1], [3.0, 0.06, 3.9]);
    addPart(staticObjects, 'cube', C.green, [0, 0.26, 3.1], [2.2, 0.04, 3.0]);
    addPart(staticObjects, 'cylinder', C.woodDark, [-14.0, 0.55, 1.0], [1.1, 1.1, 1.1]);
    addPart(staticObjects, 'cylinder', C.wood, [-14.0, 1.12, 1.0], [1.2, 0.1, 1.2]);
    addPart(staticObjects, 'cube', C.wood, [14.6, 0.45, 1.2], [1.2, 0.8, 1.2], { rot: [0, 0.3, 0] });
    addPart(staticObjects, 'cube', C.woodDark, [14.6, 0.87, 1.2], [1.25, 0.1, 1.25], { rot: [0, 0.3, 0] });
    addPart(staticObjects, 'cube', C.wood, [13.9, 1.05, 1.2], [0.8, 0.6, 0.8], { rot: [0, -0.2, 0] });

    /* Back wall with wainscot, trims, windows and garland. */
    addPart(staticObjects, 'cube', C.wall, [0, 1.7, -10.5], [36, 3.4, 0.5]);
    addPart(staticObjects, 'cube', C.wainscot, [0, 0.62, -10.18], [35.4, 1.2, 0.14]);
    addPart(staticObjects, 'cube', C.trim, [0, 1.28, -10.16], [35.6, 0.14, 0.18]);
    addPart(staticObjects, 'cube', C.trim, [0, 3.34, -10.16], [35.6, 0.2, 0.22]);
    addPart(staticObjects, 'cube', C.snow, [0, 3.52, -10.5], [36.4, 0.18, 0.9]);

    var winXs = [-13.6, -4.6, 4.6, 13.6];
    var glass = [], frames = [];
    for (var wi = 0; wi < winXs.length; wi++) {
      var wx = winXs[wi];
      glass.push(mat.compose([wx, 2.32, -10.2], [0, 0, 0], [3.0, 1.5, 0.1]));
      frames.push(mat.compose([wx, 2.32, -10.13], [0, 0, 0], [3.3, 0.16, 0.14]));
      frames.push(mat.compose([wx, 2.32, -10.13], [0, 0, 0], [0.16, 1.7, 0.14]));
      frames.push(mat.compose([wx - 0.72, 2.32, -10.12], [0, 0, 0], [0.1, 1.5, 0.12]));
      frames.push(mat.compose([wx + 0.72, 2.32, -10.12], [0, 0, 0], [0.1, 1.5, 0.12]));
      frames.push(mat.compose([wx, 2.0, -10.12], [0, 0, 0], [3.0, 0.1, 0.12]));
    }
    addBatch('cube', glass, C.glass);
    addBatch('cube', frames, C.cream);

    /* Garland with berries along the wall. */
    var garland = [], berries = [];
    for (var gx = -17; gx <= 17; gx += 0.55) {
      var sway = Math.sin(gx * 1.4) * 0.12;
      garland.push(mat.compose([gx, 3.02 + sway, -10.1], [0, 0, 0], [0.7, 0.34, 0.26]));
      if (Math.round(gx * 2) % 5 === 0) berries.push(mat.compose([gx, 2.92 + sway, -9.96], [0, 0, 0], [0.16, 0.16, 0.16]));
    }
    addBatch('cube', garland, C.green);
    addBatch('cube', berries, C.red);

    /* String lights. */
    var lightsA = [], lightsB = [], lightsC = [];
    for (var lx = -16.5; lx <= 16.5; lx += 1.35) {
      var ly = 3.28 + Math.sin(lx * 0.9) * 0.14;
      var bucket = Math.round(lx) % 3 === 0 ? lightsA : (Math.round(lx) % 3 === 1 ? lightsB : lightsC);
      bucket.push(mat.compose([lx, ly, -9.94], [0, 0, 0], [0.16, 0.2, 0.16]));
    }
    addBatch('cube', lightsA, C.gold);
    addBatch('cube', lightsB, C.red);
    addBatch('cube', lightsC, C.green);

    /* Side walls keep the camera from seeing past the room. */
    addPart(staticObjects, 'cube', C.wallDark, [-17.8, 1.35, 0], [0.55, 2.7, 22]);
    addPart(staticObjects, 'cube', C.wallDark, [17.8, 1.35, 0], [0.55, 2.7, 22]);
    addPart(staticObjects, 'cube', C.wainscot, [-17.5, 0.55, 0], [0.14, 1.1, 21.6]);
    addPart(staticObjects, 'cube', C.wainscot, [17.5, 0.55, 0], [0.14, 1.1, 21.6]);
    addPart(staticObjects, 'cube', C.snow, [-17.8, 2.78, 0], [0.9, 0.16, 22.2]);
    addPart(staticObjects, 'cube', C.snow, [17.8, 2.78, 0], [0.9, 0.16, 22.2]);

    /* Door frame and wreath on the front-left. */
    addPart(staticObjects, 'cube', C.woodDark, [DOOR.x - 2.05, 1.45, DOOR.z], [0.45, 2.9, 0.5]);
    addPart(staticObjects, 'cube', C.woodDark, [DOOR.x + 2.05, 1.45, DOOR.z], [0.45, 2.9, 0.5]);
    addPart(staticObjects, 'cube', C.woodDark, [DOOR.x, 2.95, DOOR.z], [4.55, 0.42, 0.55]);
    addPart(staticObjects, 'cube', C.snow, [DOOR.x, 3.24, DOOR.z], [4.7, 0.16, 0.7]);
    addPart(staticObjects, 'cube', C.cream, [DOOR.x, 2.62, DOOR.z + 0.1], [3.2, 0.22, 0.1]);
    addPart(staticObjects, 'cylinder', C.green, [DOOR.x, 2.1, DOOR.z + 0.16], [1.15, 0.28, 1.15], { rot: [Math.PI / 2, 0, 0] });
    addPart(staticObjects, 'cube', C.red, [DOOR.x, 1.86, DOOR.z + 0.34], [0.42, 0.42, 0.2], { rot: [0, 0, Math.PI / 4] });

    /* The counter. */
    addPart(staticObjects, 'cube', C.woodDark, [COUNTER.x, 0.5, COUNTER.z], [9.0, 1.0, 1.4]);
    addPart(staticObjects, 'cube', C.wood, [COUNTER.x, 1.02, COUNTER.z], [9.4, 0.18, 1.7]);
    addPart(staticObjects, 'cube', C.goldDark, [COUNTER.x, 1.12, COUNTER.z + 0.82], [9.4, 0.08, 0.1]);
    for (var ci = 0; ci < 5; ci++) {
      var cxx = COUNTER.x - 3.4 + ci * 1.7;
      addPart(staticObjects, 'cube', ci % 2 === 0 ? C.red : C.green, [cxx, 0.56, COUNTER.z + 0.72], [1.44, 0.8, 0.1]);
    }
    addPart(staticObjects, 'cube', C.metalDark, [COUNTER.x + 1.7, 1.24, COUNTER.z - 0.1], [0.8, 0.24, 0.7]);
    addPart(staticObjects, 'cube', C.metal, [COUNTER.x + 1.7, 1.62, COUNTER.z - 0.32], [0.72, 0.52, 0.16], { rot: [-0.22, 0, 0] });
    addPart(staticObjects, 'cube', C.green, [COUNTER.x + 1.7, 1.62, COUNTER.z - 0.41], [0.5, 0.3, 0.04], { rot: [-0.22, 0, 0] });
    addPart(staticObjects, 'cube', C.metalDark, [COUNTER.x + 1.7, 1.3, COUNTER.z + 0.24], [0.74, 0.08, 0.34]);
    addPart(staticObjects, 'cylinder', C.gold, [COUNTER.x - 2.6, 1.2, COUNTER.z - 0.1], [0.34, 0.18, 0.34]);
    addPart(staticObjects, 'cube', C.gold, [COUNTER.x - 2.6, 1.36, COUNTER.z - 0.1], [0.12, 0.24, 0.12]);
    addPart(staticObjects, 'cylinder', C.red, [COUNTER.x - 0.9, 1.17, COUNTER.z + 0.2], [0.24, 0.7, 0.24], { rot: [0, 0, Math.PI / 2] });
    addPart(staticObjects, 'cylinder', C.gold, [COUNTER.x + 0.2, 1.17, COUNTER.z + 0.24], [0.24, 0.7, 0.24], { rot: [0, 0, Math.PI / 2] });

    /* Bench / wrapping table behind the counter. */
    addPart(staticObjects, 'cube', C.wood, [COUNTER.x - 5.6, 0.55, 7.6], [3.2, 0.24, 1.6]);
    addPart(staticObjects, 'cube', C.woodDark, [COUNTER.x - 6.9, 0.25, 7.6], [0.18, 0.6, 1.4]);
    addPart(staticObjects, 'cube', C.woodDark, [COUNTER.x - 4.3, 0.25, 7.6], [0.18, 0.6, 1.4]);
    addPart(staticObjects, 'cube', C.green, [COUNTER.x - 5.9, 0.75, 7.5], [0.9, 0.16, 0.8], { rot: [0, 0.2, 0] });
    addPart(staticObjects, 'cube', C.red, [COUNTER.x - 4.9, 0.75, 7.75], [0.8, 0.16, 0.7], { rot: [0, -0.3, 0] });

    /* Christmas tree, right-hand corner. */
    var tx = 14.4, tz = -7.2;
    addPart(staticObjects, 'cylinder', C.woodDark, [tx, 0.55, tz], [0.9, 0.8, 0.9]);
    addPart(staticObjects, 'cone6', C.greenDark, [tx, 0.55, tz], [5.2, 2.3, 5.2]);
    addPart(staticObjects, 'cone6', C.green, [tx, 1.85, tz], [4.1, 2.1, 4.1]);
    addPart(staticObjects, 'cone6', C.green, [tx, 3.05, tz], [2.9, 1.9, 2.9]);
    addPart(staticObjects, 'cone6', C.greenDark, [tx, 3.95, tz], [1.6, 1.5, 1.6]);
    addPart(staticObjects, 'cube', C.star, [tx, 5.05, tz], [0.6, 0.6, 0.6], { rot: [0, Math.PI / 4, 0] });
    addPart(staticObjects, 'cube', C.gold, [tx, 5.05, tz], [0.95, 0.95, 0.95], { alpha: 0.2 });
    var orn = [
      [-1.7, 1.3, 1.2], [1.6, 1.4, 0.9], [-1.0, 2.4, 1.5], [1.2, 2.6, 1.1],
      [-0.7, 3.2, 0.9], [0.8, 3.5, -0.6], [0.1, 1.8, -1.7], [-1.3, 2.9, -1.2]
    ];
    for (var oi = 0; oi < orn.length; oi++) {
      addPart(staticObjects, 'cube', oi % 2 ? C.red : C.gold, [tx + orn[oi][0], orn[oi][1], tz + orn[oi][2]], [0.26, 0.26, 0.26]);
    }

    /* Gift piles. */
    var gifts = [
      [11.6, -3.6, C.red, 1.2, 0.9], [12.9, -3.2, C.green, 0.9, 1.1], [12.2, -2.6, C.gold, 0.8, 0.7],
      [15.6, 3.4, C.red, 1.1, 1.0], [14.7, 3.9, C.green, 0.8, 0.8],
      [-15.4, 4.6, C.red, 1.0, 0.9], [-15.0, 5.6, C.gold, 0.8, 0.7],
      [-10.4, 7.7, C.green, 0.9, 0.8]
    ];
    for (var gi = 0; gi < gifts.length; gi++) {
      var gf = gifts[gi];
      addPart(staticObjects, 'cube', gf[2], [gf[0], gf[4] / 2 + 0.14, gf[1]], [gf[3], gf[4], gf[3]]);
      addPart(staticObjects, 'cube', C.gold, [gf[0], gf[4] / 2 + 0.14, gf[1]], [gf[3] * 0.22, gf[4] + 0.02, gf[3] * 1.01]);
    }

    /* Sleigh waiting outside. */
    addPart(staticObjects, 'cube', C.red, [4.5, 0.75, 12.4], [4.6, 0.9, 1.7], { rot: [0, -0.12, 0] });
    addPart(staticObjects, 'cube', C.redDark, [6.7, 1.2, 12.2], [0.6, 1.6, 1.6], { rot: [0, -0.12, 0] });
    addPart(staticObjects, 'cube', C.gold, [4.5, 1.26, 12.4], [4.7, 0.12, 1.8], { rot: [0, -0.12, 0] });
    addPart(staticObjects, 'cube', C.woodDark, [4.4, 0.28, 11.5], [4.4, 0.14, 0.22], { rot: [0, -0.12, 0] });
    addPart(staticObjects, 'cube', C.woodDark, [4.4, 0.28, 13.3], [4.4, 0.14, 0.22], { rot: [0, -0.12, 0] });
    addPart(staticObjects, 'cube', C.red, [3.4, 1.5, 12.4], [1.5, 0.8, 1.4]);
    addPart(staticObjects, 'cube', C.cream, [3.4, 1.5, 12.4], [1.55, 0.12, 1.45]);
    addPart(staticObjects, 'cube', C.snow, [3.4, 1.94, 12.4], [1.4, 0.1, 1.3]);

    /* Lamp post outside, warm light on the snow. */
    addPart(staticObjects, 'cube', C.woodDark, [-4.5, 1.5, 12.2], [0.22, 3.0, 0.22]);
    addPart(staticObjects, 'cube', C.gold, [-4.5, 3.1, 12.2], [0.55, 0.6, 0.55]);
    addPart(staticObjects, 'cube', C.star, [-4.5, 3.1, 12.2], [0.9, 1.0, 0.9], { alpha: 0.25 });

    /* Snow drifts at the front edge. */
    var drifts = [];
    for (var dx = -17; dx <= 17; dx += 2.6) {
      drifts.push(mat.compose([dx, 0.02, 10.9], [0, dx * 0.3, 0], [2.2, 0.35, 1.1]));
    }
    addBatch('cone6', drifts, C.snow2);
  }

  /* ---------------------------------------------------------------- state */
  var game = {
    mode: 'title',
    clock: 0,
    day: 1,
    coins: START_COINS,
    earned: 0,
    dayEarned: 0,
    gifts: 0,
    missed: 0,
    paused: false,
    machines: [],
    shelves: [],
    customers: [],
    queue: [],
    helpers: [],
    jj: null,
    floats: [],
    sparks: [],
    confetti: [],
    upgrades: { tune: 0, shelf: 0, stocker: 0, cashier: 0, price: 0, ads: 0, glow: 0 },
    spawnT: 2.2,
    serveT: 0,
    pickT: 0,
    stockT: 0,
    soldT: 0,
    nextId: 1,
    rank: 1,
    built: { teddy: true }
  };

  var player = {
    x: PLAYER_START.x, z: PLAYER_START.z, yaw: 0.2,
    sack: [], anim: 0, moving: false, speed: PLAYER_SPEED, boost: 1,
    target: null, role: 'player'
  };

  var worldTime = 0;
  var lastFrame = 0;
  var manual = false;
  var botOn = false;
  var bannerTimer = 0;

  function money(n) {
    return '$' + Math.floor(n).toLocaleString('en-US');
  }

  /* Build the floor from the lanes the player has paid for. */
  function rebuildStations() {
    var previous = {};
    for (var k = 0; k < game.machines.length; k++) previous[game.machines[k].type] = game.machines[k];
    for (var j = 0; j < game.shelves.length; j++) previous['shelf:' + game.shelves[j].type] = game.shelves[j];
    game.machines = [];
    game.shelves = [];
    for (var i = 0; i < LANES.length; i++) {
      var lane = LANES[i];
      if (!game.built[lane.type]) continue;
      var oldMachine = previous[lane.type];
      var oldShelf = previous['shelf:' + lane.type];
      game.machines.push({
        type: lane.type, x: lane.x, z: MACHINE_Z,
        tray: oldMachine ? oldMachine.tray : [],
        timer: oldMachine ? oldMachine.timer : machineRate() * 0.6,
        pulse: 0
      });
      game.shelves.push({
        type: lane.type, x: lane.x, z: SHELF_Z,
        stock: oldShelf ? oldShelf.stock : 2,
        cap: shelfCap()
      });
    }
  }

  function resetRun() {
    game.mode = 'title';
    game.clock = 0;
    game.day = 1;
    game.coins = START_COINS;
    game.earned = 0;
    game.dayEarned = 0;
    game.gifts = 0;
    game.missed = 0;
    game.paused = false;
    game.customers = [];
    game.queue = [];
    game.helpers = [];
    game.floats = [];
    game.sparks = [];
    game.confetti = [];
    game.upgrades = { tune: 0, shelf: 0, stocker: 0, cashier: 0, price: 0, ads: 0, glow: 0 };
    game.built = { teddy: true };
    game.rank = 1;
    game.spawnT = 2.2;
    game.serveT = 0;
    game.pickT = 0;
    game.stockT = 0;
    game.soldT = 0;
    rebuildStations();
    player.x = PLAYER_START.x;
    player.z = PLAYER_START.z;
    player.yaw = 0.2;
    player.sack = [];
    player.anim = 0;
    player.target = null;
    player.boost = 1;
    resetNPC();
    ui.pauseScreen.hidden = true;
    ui.shop.hidden = true;
    ui.banner.hidden = true;
    syncHud();
    renderCards();
    updateHint();
  }

  /* ---------------------------------------------------------------- run flow */
  function startRun() {
    resetRun();
    game.mode = 'playing';
    ui.title.hidden = true;
    ui.hud.hidden = false;
    ui.hint.hidden = false;
    ui.shop.hidden = false;
    banner('OPEN FOR BUSINESS', 'MAKE A TOY · SELL IT · BUY SOMETHING BETTER');
    syncHud();
    updateHint();
  }

  function quitToTitle() {
    resetRun();
    game.mode = 'title';
    ui.title.hidden = false;
    ui.hud.hidden = true;
    ui.hint.hidden = true;
    ui.shop.hidden = true;
  }

  function setPaused(on) {
    if (game.mode !== 'playing') return;
    game.paused = !!on;
    ui.pauseScreen.hidden = !game.paused;
    ui.shop.hidden = game.paused;
    ui.hint.hidden = game.paused;
  }

  /* There is no closing time and no losing here: the shop keeps trading, the
     day clock rolls over and the only score is what the workshop is worth. */

  /* ---------------------------------------------------------------- HUD */
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function clockLabel() {
    var t = clamp(game.clock / DAY_SECONDS, 0, 1);
    var minutes = Math.floor(t * 720);
    var hour = 8 + Math.floor(minutes / 60);
    var minute = minutes % 60;
    var suffix = hour >= 12 ? 'PM' : 'AM';
    var shown = ((hour + 11) % 12) + 1;
    return shown + ':' + (minute < 10 ? '0' + minute : minute) + ' ' + suffix;
  }

  function syncHud() {
    if (!ui.coins) return;
    setText(ui.coins, money(game.coins));
    setText(ui.day, 'DAY ' + game.day);
    setText(ui.clock, clockLabel());
    var lastRank = RANKS.length - 1;
    var rankName = RANK_TITLES[Math.min(game.rank, RANK_TITLES.length) - 1];
    setText(ui.rank, view.w < 720 ? 'RANK ' + game.rank : 'RANK ' + game.rank + ' · ' + rankName);
    var goal = RANKS[game.rank] || RANKS[lastRank];
    var base = RANKS[game.rank - 1] || 0;
    setText(ui.earned, money(game.earned));
    setText(ui.goal, money(goal));
    var pct = clamp((game.earned - base) / Math.max(1, goal - base), 0, 1) * 100;
    ui.progress.style.width = pct + '%';
    ui.progress.setAttribute('data-pct', String(Math.round(pct)));
    syncCards();
    if (game.mode === 'playing') ui.clock.classList.toggle('urgent', DAY_SECONDS - game.clock < 30);
  }

  function machineRate() {
    return Math.max(1.5, 4.4 - game.upgrades.tune * 0.5);
  }

  function shelfCap() {
    return 5 + game.upgrades.shelf * 2;
  }

  function priceFor(type) {
    return Math.round(TOY[type].price * (1 + game.upgrades.price * 0.15) * Math.pow(GLOW_RATE, game.upgrades.glow || 0));
  }

  function customerCap() {
    return 3 + game.rank;
  }

  function spawnInterval() {
    return Math.max(1.5, 6.2 - (game.rank - 1) * 0.45 - game.upgrades.ads * 0.7);
  }

  function helperCount(kind) {
    var n = 0;
    for (var i = 0; i < game.helpers.length; i++) if (game.helpers[i].kind === kind) n++;
    return n;
  }

  var BUILD_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="12" width="26" height="10" fill="#9aa6b0" stroke="#0e0704" stroke-width="2"/><rect x="6" y="6" width="10" height="7" fill="#c33a30" stroke="#0e0704" stroke-width="2"/><rect x="19" y="4" width="8" height="9" fill="#2f7a52" stroke="#0e0704" stroke-width="2"/><circle cx="7" cy="25" r="3" fill="#1a1210"/><circle cx="25" cy="25" r="3" fill="#1a1210"/><rect x="12" y="15" width="8" height="3" fill="#ffc247"/></svg>';
  var cardDefs = [];

  function cardList() {
    var list = [];
    for (var i = 1; i < LANES.length; i++) {
      var lane = LANES[i];
      if (game.built[lane.type]) continue;
      list.push({
        id: 'build:' + lane.type,
        kind: 'build',
        lane: lane,
        name: 'OPEN ' + TOY[lane.type].short + ' LINE',
        desc: 'New machine + shelf · ' + money(priceFor(lane.type)) + ' a gift',
        cost: lane.build,
        max: 1,
        icon: BUILD_ICON
      });
    }
    for (var u = 0; u < UPGRADES.length; u++) {
      var up = UPGRADES[u];
      if (up.rank && game.rank < up.rank) continue;
      list.push(up);
    }
    return list;
  }

  function renderCards() {
    if (!ui.cards) return;
    cardDefs = cardList();
    var html = '';
    for (var i = 0; i < cardDefs.length; i++) {
      var def = cardDefs[i];
      var pips = '';
      if (def.max > 1 && isFinite(def.max)) {
        pips = '<span class="ec-card-pips">';
        for (var p = 0; p < def.max; p++) pips += '<i></i>';
        pips += '</span>';
      }
      html += '<button class="ec-card' + (def.kind === 'build' ? ' is-build' : '') + '" type="button" data-card="' + def.id + '">' +
        '<span class="ec-card-icon">' + def.icon + '</span>' +
        '<span class="ec-card-info"><b>' + def.name + '</b><small>' + def.desc + '</small></span>' +
        '<span class="ec-card-cost"></span>' + pips + '</button>';
    }
    ui.cards.innerHTML = html;
    ui.cards.classList.toggle('is-six', cardDefs.length === 6);
    syncCards();
  }

  function syncCards() {
    if (!ui.cards || !cardDefs.length) return;
    var cards = ui.cards.querySelectorAll('.ec-card');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var def = null;
      for (var d = 0; d < cardDefs.length; d++) if (cardDefs[d].id === card.getAttribute('data-card')) def = cardDefs[d];
      if (!def) continue;
      var isBuild = def.kind === 'build';
      var level = isBuild ? 0 : game.upgrades[def.id];
      var maxed = !isBuild && level >= def.max;
      var cost = isBuild ? def.cost : upgradeCost(def, level);
      var locked = isBuild && game.rank < def.lane.rank;
      var costEl = card.querySelector('.ec-card-cost');
      costEl.textContent = maxed ? 'MAX' : locked ? 'RANK ' + def.lane.rank : money(cost);
      costEl.classList.toggle('is-max', maxed);
      card.classList.toggle('is-locked', locked);
      card.classList.toggle('is-can', !maxed && !locked && game.coins >= cost);
      card.disabled = maxed || locked || game.mode !== 'playing' || game.paused || game.coins < cost;
      var pips = card.querySelectorAll('.ec-card-pips i');
      for (var p = 0; p < pips.length; p++) pips[p].classList.toggle('on', p < level);
      if (def.id === 'glow') {
        var sub = card.querySelector('.ec-card-info small');
        var bonus = Math.round((Math.pow(GLOW_RATE, level) - 1) * 100);
        if (sub) sub.textContent = level ? 'GLOW ' + level + ' · +' + bonus + '% on every gift' : def.desc;
      }
    }
  }

  function buyCard(id) {
    if (game.mode !== 'playing' || game.paused) return;
    var def = null;
    for (var i = 0; i < cardDefs.length; i++) if (cardDefs[i].id === id) def = cardDefs[i];
    if (!def) return;
    if (def.kind === 'build') { buildLane(def.lane); return; }
    var level = game.upgrades[def.id];
    if (level >= def.max) return;
    var cost = upgradeCost(def, level);
    if (game.coins < cost) {
      flashHint('NOT ENOUGH COINS — SELL A FEW MORE GIFTS');
      return;
    }
    game.coins -= cost;
    game.upgrades[def.id] = level + 1;
    if (def.id === 'stocker') {
      spawnHelper('stocker');
      banner('STOCKER CLOCKED IN', 'THE SHELVES WILL LOOK AFTER THEMSELVES');
    } else if (def.id === 'cashier') {
      spawnHelper('cashier');
      banner('CASHIER CLOCKED IN', 'THE QUEUE IS COVERED');
    } else if (def.id === 'tune') {
      banner('MACHINES TUNED', 'TOYS FINISH FASTER');
    } else if (def.id === 'shelf') {
      for (var s = 0; s < game.shelves.length; s++) game.shelves[s].cap = shelfCap();
      banner('SHELVES WIDENED', '+2 SLOTS ON EVERY SHELF');
    } else if (def.id === 'price') {
      banner('PRICE TAGS RAISED', '+' + (game.upgrades.price * 15) + '% ON EVERY GIFT');
    } else if (def.id === 'ads') {
      banner('MARKETING PUSH', 'MORE SHOPPERS ARE FINDING THE DOOR');
    } else if (def.id === 'glow') {
      seedConfetti();
      banner('THE WONDERWORKS GLOWS', 'GLOW ' + game.upgrades.glow + ' · +' + Math.round((Math.pow(GLOW_RATE, game.upgrades.glow) - 1) * 100) + '% ON EVERY GIFT');
    }
    addFloat(player.x, 2.9, player.z, '-' + money(cost), '#ffc247');
    syncHud();
    renderCards();
  }

  function buildLane(lane) {
    if (game.rank < lane.rank) {
      flashHint('REACH RANK ' + lane.rank + ' TO OPEN THE ' + TOY[lane.type].short + ' LINE');
      return;
    }
    if (game.coins < lane.build) {
      flashHint('THE ' + TOY[lane.type].short + ' LINE COSTS ' + money(lane.build));
      return;
    }
    game.coins -= lane.build;
    game.built[lane.type] = true;
    rebuildStations();
    var machine = null;
    for (var i = 0; i < game.machines.length; i++) if (game.machines[i].type === lane.type) machine = game.machines[i];
    if (machine) machine.tray.push(lane.type);
    addFloat(lane.x, 2.6, MACHINE_Z + 1.2, 'LINE OPEN', '#8ff0b0');
    banner(TOY[lane.type].short + ' LINE OPEN', 'A NEW MACHINE AND SHELF ARE ON THE FLOOR');
    syncHud();
    renderCards();
  }

  /* Rank is the tycoon's scoreboard: every coin earned counts, and passing a
     threshold unlocks a bigger shop. The last rank relights the Wonderworks. */
  function checkRank() {
    while (game.rank < RANKS.length && game.earned >= RANKS[game.rank]) {
      game.rank += 1;
      renderCards();
      if (game.rank >= RANKS.length) {
        seedConfetti();
        banner('THE WONDERWORKS WAKES', 'RANK 5 · CHRISTMAS IS BACK ON — KEEP IT GLOWING');
      } else {
        banner('RANK ' + game.rank + ' · ' + RANK_TITLES[game.rank - 1], 'NEW LINES AND UPGRADES HAVE OPENED');
      }
    }
  }

  function closeDay() {
    var taken = game.dayEarned;
    game.day += 1;
    game.clock -= DAY_SECONDS;
    game.dayEarned = 0;
    banner('DAY ' + (game.day - 1) + ' CLOSED', money(taken) + ' IN THE TILL · OPEN AGAIN');
    syncHud();
  }

  /* ---------------------------------------------------------------- entities */
  function spawnHelper(kind) {
    if (kind === 'cashier') {
      game.helpers.push({
        kind: 'cashier', x: 1.7, z: 5.9, yaw: 0, anim: 0, moving: false,
        sack: [], role: 'helper', seed: Math.random() * TAU
      });
      return;
    }
    game.helpers.push({
      kind: 'stocker', x: -3 + Math.random() * 2, z: 2.6 + Math.random(), yaw: Math.PI,
      anim: 0, moving: false, sack: [], role: 'helper', seed: Math.random() * TAU,
      cool: 0
    });
  }

  /* ---------------------------------------------------------------- JJ */
  /* JJ is the shop's floor mascot: paces the front of the store, waves at the
     boss and chats between laps. Adds company, never takes a sale. */
  var JJ_KIND = {
    id: 'jj', coat: rgb(0x2f6f8c), coatDark: rgb(0x1d4a60), skin: C.skin,
    hat: rgb(0x8a5aa8), hatTrim: C.gold, scale: 1.02, ears: true
  };
  var JJ_WAYPOINTS = [
    { x: -7.0, z: 8.8 }, { x: 7.0, z: 8.8 }, { x: 9.6, z: 4.6 }, { x: -9.6, z: 4.6 }
  ];
  var JJ_LINES = ['BUSY DAY, EH?', 'KEEP HER LIT!', 'NICE SHELVES.', 'TAKE FIVE, BOSS.'];

  function resetNPC() {
    game.jj = {
      kind: JJ_KIND, x: JJ_WAYPOINTS[0].x, z: JJ_WAYPOINTS[0].z, yaw: 0,
      anim: 0, moving: false, sack: [], role: 'npc',
      point: 1, wait: 1.6, say: '', sayT: 0, wave: 0
    };
  }

  function updateNPC(dt) {
    var jj = game.jj;
    if (!jj) return;
    jj.sayT = Math.max(0, jj.sayT - dt);
    jj.wave = Math.max(0, jj.wave - dt);
    if (jj.wait > 0) {
      jj.wait -= dt;
      jj.moving = false;
      jj.anim += dt * 1.2;
      var dx = player.x - jj.x, dz = player.z - jj.z;
      if (Math.hypot(dx, dz) > 0.5) jj.yaw = Math.atan2(dx, dz);
      return;
    }
    var goal = JJ_WAYPOINTS[jj.point];
    if (moveToward(jj, goal.x, goal.z, 2.1, dt)) {
      jj.point = (jj.point + 1) % JJ_WAYPOINTS.length;
      jj.wait = 2.2 + Math.random() * 3.6;
      if (Math.random() < 0.5) {
        jj.wave = 1.2;
        jj.say = JJ_LINES[Math.floor(Math.random() * JJ_LINES.length)];
        jj.sayT = 3;
      }
    }
  }

  function spawnCustomer() {
    var stocked = game.shelves.filter(function (s) { return s.stock > 0; });
    var type;
    if (stocked.length) {
      var pick = stocked[Math.floor(Math.random() * stocked.length)];
      type = pick.type;
    } else {
      type = TYPE_ORDER[Math.floor(Math.random() * TYPE_ORDER.length)];
    }
    var kind = CUSTOMER_KINDS[Math.floor(Math.random() * CUSTOMER_KINDS.length)];
    var c = {
      id: game.nextId++,
      kind: kind,
      x: SPAWN.x + (Math.random() - 0.5) * 1.4,
      z: SPAWN.z + Math.random() * 0.5,
      yaw: Math.PI,
      anim: Math.random() * TAU,
      moving: true,
      state: 'toShelf',
      shelfType: type,
      shelfX: 0,
      wait: 7.5,
      patience: 30,
      slot: -1,
      toy: null,
      happy: false,
      bubble: 0.5,
      scale: kind.scale
    };
    var shelf = shelfFor(type);
    c.shelfX = shelf ? shelf.x : 0;
    game.customers.push(c);
  }

  function shelfFor(type) {
    for (var i = 0; i < game.shelves.length; i++) if (game.shelves[i].type === type) return game.shelves[i];
    return null;
  }

  function queueSlot(index) {
    return { x: 2.6 + index * 1.18, z: 4.9 };
  }

  function moveToward(ent, tx, tz, speed, dt) {
    var dx = tx - ent.x, dz = tz - ent.z;
    var dist = Math.hypot(dx, dz);
    if (dist < 0.06) { ent.moving = false; return true; }
    var step = Math.min(dist, speed * dt);
    ent.x += dx / dist * step;
    ent.z += dz / dist * step;
    ent.yaw = Math.atan2(dx, dz);
    ent.anim += dt * 9;
    ent.moving = true;
    return dist - step < 0.08;
  }

  function collide(ent, radius) {
    var rects = [
      [COUNTER.x, COUNTER.z, 4.7, 0.85],
      [14.4, -7.2, 2.4, 2.2],
      [COUNTER.x - 5.6, 7.6, 1.7, 0.9]
    ];
    for (var mi = 0; mi < game.machines.length; mi++) rects.push([game.machines[mi].x, MACHINE_Z, 1.9, 1.0]);
    for (var si = 0; si < game.shelves.length; si++) rects.push([game.shelves[si].x, SHELF_Z, 2.1, 0.75]);
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      var dx = ent.x - r[0], dz = ent.z - r[1];
      var ox = r[2] + radius - Math.abs(dx);
      var oz = r[3] + radius - Math.abs(dz);
      if (ox > 0 && oz > 0) {
        if (ox < oz) ent.x += (dx >= 0 ? 1 : -1) * ox;
        else ent.z += (dz >= 0 ? 1 : -1) * oz;
      }
    }
    ent.x = clamp(ent.x, -16.8, 16.8);
    ent.z = clamp(ent.z, -9.2, 10.2);
  }

  /* ---------------------------------------------------------------- input */
  var keys = {};
  var stick = { active: false, id: null, ox: 0, oy: 0, x: 0, y: 0, dx: 0, dy: 0 };
  var mouseDown = false;
  var pointerTarget = null;

  function playerInput(dt) {
    var mx = 0, mz = 0;
    if (keys.a || keys.arrowleft) mx -= 1;
    if (keys.d || keys.arrowright) mx += 1;
    if (keys.w || keys.arrowup) mz -= 1;
    if (keys.s || keys.arrowdown) mz += 1;
    if (mx || mz) {
      pointerTarget = null;
      var len = Math.hypot(mx, mz);
      mx /= len; mz /= len;
    } else if (stick.active && (stick.dx || stick.dy)) {
      pointerTarget = null;
      var ox = project(0, 0, 0);
      var moved = worldFromScreen(ox.x + stick.dx, ox.y + stick.dy);
      var origin = worldFromScreen(ox.x, ox.y);
      if (moved && origin) {
        mx = moved.x - origin.x;
        mz = moved.z - origin.z;
        var ml = Math.hypot(mx, mz);
        if (ml > 0.001) {
          var magnitude = Math.min(1, ml / 2.6);
          mx = mx / ml * magnitude;
          mz = mz / ml * magnitude;
        }
      }
    } else if (pointerTarget) {
      var dx = pointerTarget.x - player.x, dz = pointerTarget.z - player.z;
      var d = Math.hypot(dx, dz);
      if (d < 0.15) {
        pointerTarget = null;
      } else {
        mx = dx / d;
        mz = dz / d;
        var amount = Math.min(1, d / 0.9);
        mx *= amount;
        mz *= amount;
      }
    }
    if (mx || mz) {
      player.moving = true;
      player.anim += dt * 10;
      player.yaw = Math.atan2(mx, mz);
      var speed = player.speed * player.boost;
      player.x += mx * speed * dt;
      player.z += mz * speed * dt;
      collide(player, 0.55);
    } else {
      player.moving = false;
    }
  }

  function botInput() {
    var goal = null;
    if (game.queue.length) {
      goal = { x: SERVE_ZONE.x, z: SERVE_ZONE.z - 0.6 };
    }
    if (player.sack.length) {
      var type = player.sack[0];
      var sh = shelfFor(type);
      if (sh && sh.stock < sh.cap) goal = { x: sh.x, z: 1.4 };
    }
    if (!goal) {
      var machine = null;
      for (var i = 0; i < game.machines.length; i++) {
        if (game.machines[i].tray.length && player.sack.length < CARRY_CAP) { machine = game.machines[i]; break; }
      }
      if (machine) goal = { x: machine.x, z: machine.z + 1.4 };
    }
    if (!goal && game.queue.length) goal = { x: SERVE_ZONE.x, z: SERVE_ZONE.z - 0.6 };
    if (!goal) {
      var low = null;
      for (var s = 0; s < game.shelves.length; s++) {
        if (game.shelves[s].stock < 1) low = game.shelves[s];
      }
      if (low) goal = { x: low.x, z: 1.4 };
    }
    if (!goal) goal = { x: 0, z: 2.4 };
    var dx = goal.x - player.x, dz = goal.z - player.z;
    var d = Math.hypot(dx, dz);
    if (d > 0.25) {
      player.x += dx / d * PLAYER_SPEED * 1.1 / 30;
      player.z += dz / d * PLAYER_SPEED * 1.1 / 30;
      player.yaw = Math.atan2(dx, dz);
      player.moving = true;
      player.anim += 0.33;
    } else {
      player.moving = false;
    }
  }

  /* ---------------------------------------------------------------- interactions */
  function inServeZone() {
    return Math.hypot(player.x - SERVE_ZONE.x, player.z - SERVE_ZONE.z) < SERVE_ZONE.r;
  }

  function updatePlayerSack(dt) {
    game.pickT -= dt;
    game.stockT -= dt;
    if (game.pickT <= 0 && player.sack.length < CARRY_CAP) {
      for (var i = 0; i < game.machines.length; i++) {
        var m = game.machines[i];
        if (!m.tray.length) continue;
        if (Math.hypot(player.x - m.x, player.z - (m.z + 1.4)) > PICK_REACH) continue;
        player.sack.push(m.tray.pop());
        game.pickT = 0.16;
        addFloat(m.x, 2.2, -6.4, '+1 ' + TOY[m.type].short, '#ffe6a8');
        break;
      }
    }
    if (game.stockT <= 0 && player.sack.length) {
      for (var s = 0; s < game.shelves.length; s++) {
        var sh = game.shelves[s];
        if (sh.stock >= sh.cap) continue;
        if (Math.hypot(player.x - sh.x, player.z - (sh.z + 1.8)) > SHELF_REACH) continue;
        var idx = player.sack.indexOf(sh.type);
        if (idx < 0) continue;
        player.sack.splice(idx, 1);
        sh.stock += 1;
        game.stockT = 0.14;
        addFloat(sh.x, 2.6, 0.4, TOY[sh.type].short + ' ' + sh.stock + '/' + sh.cap, '#8ff0b0');
        break;
      }
    }
  }

  function updateMachines(dt) {
    var rate = machineRate();
    for (var i = 0; i < game.machines.length; i++) {
      var m = game.machines[i];
      m.pulse = Math.max(0, m.pulse - dt * 2);
      if (m.tray.length >= 3) continue;
      m.timer -= dt;
      if (m.timer <= 0) {
        m.tray.push(m.type);
        m.timer = rate;
        m.pulse = 1;
      }
    }
  }

  function updateShoppers(dt) {
    game.spawnT -= dt;
    if (game.spawnT <= 0 && game.mode === 'playing') {
      if (game.customers.length < customerCap()) spawnCustomer();
      game.spawnT = spawnInterval();
    }

    for (var i = game.customers.length - 1; i >= 0; i--) {
      var c = game.customers[i];
      c.anim += c.moving ? dt * 8 : dt * 2;

      if (c.state === 'toShelf') {
        var shop = shelfFor(c.shelfType);
        var targetX = shop ? shop.x + (c.id % 2 ? 0.55 : -0.55) : c.shelfX;
        var arrive = moveToward(c, targetX, shop ? shop.z + 2.0 : 1.4, 3.5, dt);
        if (arrive) c.state = 'browse';
      } else if (c.state === 'browse') {
        c.wait -= dt;
        var shelf = shelfFor(c.shelfType);
        if (shelf && shelf.stock > 0) {
          shelf.stock -= 1;
          c.toy = c.shelfType;
          c.state = 'toQueue';
          c.slot = game.queue.length;
          game.queue.push(c);
          c.patience = 30;
          c.bubble = 1.2;
        } else if (c.wait <= 0) {
          c.state = 'leaving';
          c.happy = false;
          game.missed += 1;
          addFloat(c.x, 2.6, c.z, 'NO STOCK', '#ff8a7a');
        }
      } else if (c.state === 'toQueue') {
        var slot = queueSlot(c.slot);
        var arrived = moveToward(c, slot.x, slot.z, 3.2, dt);
        c.patience -= dt;
        if (c.patience <= 0) {
          leaveQueue(c);
          c.state = 'leaving';
          game.missed += 1;
          addFloat(c.x, 2.8, c.z, 'TOO SLOW', '#ff8a7a');
        } else if (!arrived) {
          c.moving = true;
        }
        if (c.state === 'toQueue' && arrived) c.state = 'waiting';
      } else if (c.state === 'waiting') {
        var slot2 = queueSlot(c.slot);
        moveToward(c, slot2.x, slot2.z, 2.6, dt);
        if (Math.hypot(c.x - slot2.x, c.z - slot2.z) < 0.35) c.yaw = 0;
        c.patience -= dt;
        if (c.patience <= 0) {
          leaveQueue(c);
          c.state = 'leaving';
          game.missed += 1;
          addFloat(c.x, 2.8, c.z, 'GAVE UP', '#ff8a7a');
        }
      } else if (c.state === 'paying') {
        c.wait -= dt;
        if (c.wait <= 0) {
          c.state = 'leaving';
          c.happy = true;
          var pay = priceFor(c.toy);
          game.coins += pay;
          game.earned += pay;
          game.dayEarned += pay;
          game.gifts += 1;
          game.soldT = 0.4;
          addFloat(c.x, 2.9, c.z, '+' + money(pay), '#ffd76a');
          spawnSparks(c.x, 2.4, c.z, TOY[c.toy].color);
          checkRank();
          syncHud();
          updateHint();
          if (game.gifts === 1) banner('FIRST SALE', 'REINVEST THE COINS IN THE SHOP RAIL');
        }
      } else if (c.state === 'leaving') {
        var bye = moveToward(c, DOOR.x, DOOR.z, 3.6, dt);
        if (bye) {
          game.customers.splice(i, 1);
          continue;
        }
      }
    }
  }

  function leaveQueue(c) {
    var idx = game.queue.indexOf(c);
    if (idx >= 0) game.queue.splice(idx, 1);
    for (var q = 0; q < game.queue.length; q++) game.queue[q].slot = q;
    c.slot = -1;
  }

  function serveQueue(dt) {
    if (!game.queue.length) { game.serveT = 0; return; }
    var cashier = helperCount('cashier') > 0;
    var active = cashier || inServeZone();
    if (!active) { game.serveT = 0; return; }
    var rate = cashier && !inServeZone() ? 1.15 : 0.85;
    game.serveT += dt;
    if (game.serveT < rate) return;
    game.serveT = 0;
    var c = game.queue[0];
    if (!c) return;
    leaveQueue(c);
    c.state = 'paying';
    c.wait = 0.42;
    c.moving = false;
    c.yaw = Math.PI;
    var reg = project(1.7, 1.6, 6.5);
    if (reg) addFloat(1.7, 1.9, 6.5, 'KA-CHING', '#ffe6a8');
  }

  function updateHelpers(dt) {
    for (var i = 0; i < game.helpers.length; i++) {
      var h = game.helpers[i];
      h.anim += h.moving ? dt * 8 : dt * 1.5;
      if (h.kind === 'cashier') {
        h.moving = false;
        h.yaw = 0;
        continue;
      }
      h.cool = Math.max(0, (h.cool || 0) - dt);
      var goal = null;
      if (h.sack.length >= 3) {
        var target = shelfFor(h.sack[0]);
        if (target && target.stock < target.cap) goal = { x: target.x, z: 1.2, shelf: target };
      }
      if (!goal && h.cool <= 0) {
        for (var s = 0; s < game.shelves.length; s++) {
          var sh = game.shelves[s];
          if (sh.stock < Math.min(2, sh.cap)) {
            var need = sh.type;
            for (var m = 0; m < game.machines.length; m++) {
              if (game.machines[m].type === need && game.machines[m].tray.length) {
                goal = { x: game.machines[m].x, z: game.machines[m].z + 1.4, machine: game.machines[m], shelf: sh };
                break;
              }
            }
          }
          if (goal) break;
        }
      }
      if (!goal && h.sack.length) {
        var fallback = shelfFor(h.sack[0]);
        if (fallback) goal = { x: fallback.x, z: 1.2, shelf: fallback };
      }
      if (!goal) {
        goal = { x: h.x + (Math.random() - 0.5) * 0.2, z: h.z };
        if (h.cool <= 0) h.cool = 0.5;
      }
      moveToward(h, goal.x, goal.z, 4.2, dt);
      if (goal.machine && Math.hypot(h.x - goal.machine.x, h.z - (goal.machine.z + 1.4)) < 1.8) {
        while (goal.machine.tray.length && h.sack.length < 3) h.sack.push(goal.machine.tray.pop());
        h.cool = 0.25;
      }
      if (goal.shelf && Math.hypot(h.x - goal.shelf.x, h.z - (goal.shelf.z + 1.8)) < 2.4) {
        for (var k = 0; k < h.sack.length; k++) {
          if (h.sack[k] === goal.shelf.type && goal.shelf.stock < goal.shelf.cap) {
            h.sack.splice(k, 1);
            goal.shelf.stock += 1;
            k--;
          }
        }
      }
    }
  }

  function addFloat(x, y, z, text, color) {
    game.floats.push({ x: x, y: y, z: z, text: text, color: color, life: 1.15, max: 1.15 });
  }

  function spawnSparks(x, y, z, color) {
    for (var i = 0; i < 7; i++) {
      game.sparks.push({
        x: x, y: y, z: z,
        vx: (Math.random() - 0.5) * 2.4,
        vy: 1.4 + Math.random() * 2.2,
        vz: (Math.random() - 0.5) * 2.4,
        life: 0.7 + Math.random() * 0.4,
        max: 1,
        color: color
      });
    }
  }

  function updateFx(dt) {
    for (var i = game.floats.length - 1; i >= 0; i--) {
      var f = game.floats[i];
      f.life -= dt;
      f.y += dt * 1.25;
      if (f.life <= 0) game.floats.splice(i, 1);
    }
    for (var s = game.sparks.length - 1; s >= 0; s--) {
      var p = game.sparks[s];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy -= 5 * dt;
      if (p.life <= 0) game.sparks.splice(s, 1);
    }
    for (var c = game.confetti.length - 1; c >= 0; c--) {
      var cf = game.confetti[c];
      cf.life -= dt;
      cf.y += cf.vy * dt;
      cf.x += cf.vx * dt;
      cf.vy += 240 * dt;
      cf.rot += cf.spin * dt;
      if (cf.life <= 0) game.confetti.splice(c, 1);
    }
  }

  function seedConfetti() {
    if (view.w < 2) return;
    var colors = ['#ffc247', '#c33a30', '#2f7a52', '#f7ead0', '#8ff0b0'];
    for (var i = 0; i < 90; i++) {
      game.confetti.push({
        x: view.w * (0.2 + Math.random() * 0.6),
        y: -20 - Math.random() * view.h * 0.5,
        vx: (Math.random() - 0.5) * 70,
        vy: 60 + Math.random() * 130,
        rot: Math.random() * TAU,
        spin: (Math.random() - 0.5) * 9,
        size: 4 + Math.random() * 6,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 3.5,
        max: 3.5
      });
    }
  }

  /* ---------------------------------------------------------------- hint */
  var hintFlashUntil = 0;

  function hintText() {
    if (game.queue.length >= 2 && !inServeZone()) return 'SHOPPERS ARE QUEUING — GET TO THE REGISTER';
    if (player.sack.length) {
      var sh = shelfFor(player.sack[0]);
      if (sh && sh.stock < sh.cap) return 'CARRY THE ' + TOY[player.sack[0]].name + ' TO ITS SHELF';
    }
    if (game.queue.length) return 'THE COUNTER IS OPEN — WALK BEHIND THE REGISTER';
    for (var m = 0; m < game.machines.length; m++) {
      if (game.machines[m].tray.length && !player.sack.length) return 'COLLECT FINISHED TOYS FROM THE MACHINES';
    }
    return 'THE MACHINES ARE WORKING — KEEP THE SHELVES FULL';
  }

  function updateHint() {
    if (!ui.hint) return;
    if (game.mode !== 'playing' || game.paused) { ui.hint.hidden = true; return; }
    if (performance.now() < hintFlashUntil) return;
    ui.hint.hidden = false;
    setText(ui.hintText, hintText());
  }

  function flashHint(text) {
    if (!ui.hint) return;
    ui.hint.hidden = false;
    setText(ui.hintText, text);
    ui.hint.classList.remove('flash');
    void ui.hint.offsetWidth;
    ui.hint.classList.add('flash');
    hintFlashUntil = performance.now() + 1100;
  }

  function banner(title, sub) {
    if (!ui.banner) return;
    clearTimeout(bannerTimer);
    ui.bannerTitle.textContent = title;
    ui.bannerSub.textContent = sub || '';
    ui.banner.hidden = false;
    ui.banner.style.animation = 'none';
    void ui.banner.offsetWidth;
    ui.banner.style.animation = '';
    bannerTimer = setTimeout(function () { ui.banner.hidden = true; }, 2400);
  }

  /* ---------------------------------------------------------------- drawing */
  var tmpColors = {};

  function drawToy(type, x, y, z, scale, list, yaw) {
    var k = scale;
    var rot = [0, yaw || 0, 0];
    if (type === 'teddy') {
      addPart(list, 'cube', C.toyTeddy, [x, y + 0.2 * k, z], [0.42 * k, 0.4 * k, 0.36 * k], { rot: rot });
      addPart(list, 'cube', C.trim, [x, y + 0.47 * k, z], [0.3 * k, 0.28 * k, 0.28 * k], { rot: rot });
      addPart(list, 'cube', C.trim, [x - 0.13 * k, y + 0.6 * k, z], [0.1 * k, 0.1 * k, 0.1 * k], { rot: rot });
      addPart(list, 'cube', C.trim, [x + 0.13 * k, y + 0.6 * k, z], [0.1 * k, 0.1 * k, 0.1 * k], { rot: rot });
      addPart(list, 'cube', C.cream, [x, y + 0.44 * k, z + 0.15 * k], [0.16 * k, 0.12 * k, 0.08 * k], { rot: rot });
      addPart(list, 'cube', C.black, [x - 0.08 * k, y + 0.54 * k, z + 0.15 * k], [0.04 * k, 0.05 * k, 0.04 * k], { rot: rot });
      addPart(list, 'cube', C.black, [x + 0.08 * k, y + 0.54 * k, z + 0.15 * k], [0.04 * k, 0.05 * k, 0.04 * k], { rot: rot });
      return;
    }
    if (type === 'train') {
      addPart(list, 'cube', C.toyTrain, [x, y + 0.2 * k, z], [0.5 * k, 0.28 * k, 0.32 * k], { rot: rot });
      addPart(list, 'cube', C.green, [x - 0.14 * k, y + 0.44 * k, z], [0.24 * k, 0.24 * k, 0.28 * k], { rot: rot });
      addPart(list, 'cube', C.goldDark, [x + 0.14 * k, y + 0.42 * k, z], [0.1 * k, 0.24 * k, 0.1 * k], { rot: rot });
      addPart(list, 'cube', C.black, [x - 0.14 * k, y + 0.08 * k, z], [0.14 * k, 0.14 * k, 0.36 * k], { rot: rot });
      addPart(list, 'cube', C.black, [x + 0.14 * k, y + 0.08 * k, z], [0.14 * k, 0.14 * k, 0.36 * k], { rot: rot });
      return;
    }
    addPart(list, 'cone6', C.toyDoll, [x, y + 0.06 * k, z], [0.4 * k, 0.36 * k, 0.4 * k], { rot: rot });
    addPart(list, 'cube', C.toyDoll, [x, y + 0.32 * k, z], [0.24 * k, 0.24 * k, 0.22 * k], { rot: rot });
    addPart(list, 'cube', C.skin, [x, y + 0.52 * k, z], [0.24 * k, 0.2 * k, 0.22 * k], { rot: rot });
    addPart(list, 'cube', C.gold, [x, y + 0.62 * k, z], [0.26 * k, 0.08 * k, 0.24 * k], { rot: rot });
    addPart(list, 'cube', C.black, [x - 0.06 * k, y + 0.53 * k, z + 0.11 * k], [0.035 * k, 0.04 * k, 0.03 * k], { rot: rot });
    addPart(list, 'cube', C.black, [x + 0.06 * k, y + 0.53 * k, z + 0.11 * k], [0.035 * k, 0.04 * k, 0.03 * k], { rot: rot });
  }

  function drawMachine(m, list) {
    var x = m.x, z = m.z;
    var toy = TOY[m.type];
    addPart(list, 'disc', C.black, [x, 0.06, z], [4.9, 1, 3.1], { alpha: 0.14 });
    addPart(list, 'cube', C.woodDark, [x - 1.45, 0.4, z], [0.3, 0.8, 0.3]);
    addPart(list, 'cube', C.woodDark, [x + 1.45, 0.4, z], [0.3, 0.8, 0.3]);
    addPart(list, 'cube', C.wood, [x, 0.78, z], [3.7, 0.22, 1.85]);
    addPart(list, 'cube', C.metalDark, [x, 1.22, z - 0.35], [1.9, 0.95, 1.05]);
    addPart(list, 'cube', toy.trim, [x, 1.64, z - 0.35], [2.05, 0.5, 1.2]);
    addPart(list, 'cube', toy.color, [x - 0.98, 1.05, z + 0.22], [0.48, 0.7, 0.72]);
    addPart(list, 'cube', C.gold, [x - 0.98, 1.33, z + 0.6], [0.5, 0.12, 0.1]);
    addPart(list, 'cylinder', C.metal, [x + 0.55, 1.92, z - 0.35], [0.42, 0.3, 0.42]);
    addPart(list, 'cone4', toy.color, [x + 0.55, 2.05, z - 0.35], [0.9, 0.7, 0.9]);
    addPart(list, 'cube', C.cream, [x - 0.5, 1.28, z + 0.21], [0.52, 0.42, 0.1]);
    addPart(list, 'cube', m.pulse > 0.3 ? C.star : C.gold, [x - 0.5, 1.28, z + 0.28], [0.18, 0.18, 0.06]);
    addPart(list, 'cube', C.gold, [x + 0.2, 1.28, z + 0.21], [0.2, 0.2, 0.1]);
    addPart(list, 'cylinder', C.metalDark, [x + 1.3, 0.95, z + 0.55], [0.2, 0.9, 0.2], { rot: [0, 0, Math.PI / 2] });
    addPart(list, 'cube', C.metal, [x, 0.9, z + 1.05], [2.9, 0.12, 0.72]);
    addPart(list, 'cube', C.metalDark, [x, 1.0, z + 1.38], [2.95, 0.2, 0.1]);
    for (var t = 0; t < 3; t++) {
      if (t < m.tray.length) drawToy(m.type, x + (t - 1) * 1.0, 0.98, z + 1.05, 0.95, list, 0.2);
    }
  }

  function drawShelf(s, list) {
    var x = s.x, z = s.z;
    var toy = TOY[s.type];
    var cap = s.cap;
    addPart(list, 'disc', C.black, [x, 0.06, z], [5.2, 1, 2.9], { alpha: 0.13 });
    addPart(list, 'cube', C.woodDark, [x, 1.45, z - 0.55], [4.5, 2.9, 0.22]);
    addPart(list, 'cube', C.wood, [x - 2.2, 1.45, z - 0.1], [0.26, 2.9, 1.15]);
    addPart(list, 'cube', C.wood, [x + 2.2, 1.45, z - 0.1], [0.26, 2.9, 1.15]);
    addPart(list, 'cube', C.goldDark, [x, 2.92, z - 0.52], [4.7, 0.2, 0.3]);
    addPart(list, 'cube', toy.color, [x, 3.14, z - 0.5], [2.0, 0.36, 0.1]);
    addPart(list, 'cube', C.cream, [x, 3.14, z - 0.44], [1.7, 0.2, 0.06]);
    var tiers = [0.62, 1.46, 2.3];
    for (var t = 0; t < tiers.length; t++) {
      addPart(list, 'cube', C.cream, [x, tiers[t], z - 0.1], [4.1, 0.1, 1.05]);
      addPart(list, 'cube', C.wood, [x, tiers[t] + 0.09, z - 0.52], [4.1, 0.26, 0.12]);
    }
    var xs = [-1.28, 0, 1.28];
    for (var slot = 0; slot < cap; slot++) {
      var tier = 2 - Math.floor(slot / 3);
      var col = slot % 3;
      if (tier < 0) break;
      if (slot < s.stock) {
        drawToy(s.type, x + xs[col], tiers[tier] + 0.06, z + 0.32, 1.05, list, Math.PI * 0.02);
      }
    }
  }

  function drawPerson(ent, list, role) {
    var conf = ent.kind || null;
    var isPlayer = role === 'player';
    var isHelper = role === 'helper';
    var s = (conf ? conf.scale : 1) * 1.1;
    if (isPlayer) s = 1.12;
    if (isHelper) s = 1.14;
    var yaw = ent.yaw || 0;
    var bob = ent.moving ? Math.abs(Math.sin(ent.anim)) * 0.06 * s : 0;
    if (ent.wave > 0) bob += Math.abs(Math.sin(worldTime * 9)) * 0.07 * s;
    var swing = ent.moving ? Math.sin(ent.anim) * 0.16 * s : 0;
    var x = ent.x, z = ent.z;

    function put(geo, color, lx, ly, lz, sx, sy, sz, extraRot) {
      var ca = Math.cos(yaw), sa = Math.sin(yaw);
      var rx = lx * ca + lz * sa;
      var rz = -lx * sa + lz * ca;
      var rot = [0, yaw, 0];
      if (extraRot) rot = [0, yaw, extraRot];
      addPart(list, geo, color, [x + rx, ly * s, z + rz], [sx * s, sy * s, sz * s], { rot: rot });
    }

    var coat, coatDark, skin, hat, hatTrim, ears = false, yeti = false, penguin = false;
    if (isPlayer) {
      coat = C.red; coatDark = C.redDark; skin = C.skin; hat = C.red; hatTrim = C.cream; ears = true;
    } else if (isHelper) {
      coat = C.green; coatDark = C.greenDark; skin = C.skin; hat = C.green; hatTrim = C.gold; ears = true;
    } else if (conf) {
      coat = conf.coat; coatDark = conf.coatDark; skin = conf.skin; hat = conf.hat; hatTrim = conf.hatTrim;
      ears = !!conf.ears; yeti = !!conf.yeti; penguin = !!conf.penguin;
    } else {
      coat = C.red; coatDark = C.redDark; skin = C.skin; hat = C.red; hatTrim = C.cream; ears = true;
    }

    addPart(list, 'disc', C.black, [x, 0.06, z], [1.0 * s, 1, 1.0 * s], { alpha: 0.16 });

    /* Legs and boots. */
    put('cube', C.woodDark, -0.2, 0.28 + bob, swing * 0.5, 0.24, 0.55, 0.28);
    put('cube', C.woodDark, 0.2, 0.28 + bob, -swing * 0.5, 0.24, 0.55, 0.28);
    put('cube', C.black, -0.2, 0.1 + bob, 0.09 + swing * 0.3, 0.28, 0.22, 0.4);
    put('cube', C.black, 0.2, 0.1 + bob, 0.09 - swing * 0.3, 0.28, 0.22, 0.4);

    /* Body. */
    put('cube', coat, 0, 0.94 + bob, 0, 0.92, 0.86, 0.7);
    if (penguin) put('cube', C.fur, 0, 0.9 + bob, 0.36, 0.6, 0.7, 0.06);
    put('cube', coatDark, 0, 0.6 + bob, 0.01, 0.94, 0.16, 0.72);
    if (isPlayer || isHelper) {
      put('cube', C.cream, 0, 0.95 + bob, 0.35, 0.7, 0.6, 0.06);
      put('cube', C.gold, 0.22, 1.24 + bob, 0.36, 0.16, 0.16, 0.05);
    }
    put('cube', C.gold, 0, 0.62 + bob, 0.38, 0.16, 0.14, 0.04);

    /* Arms. */
    put('cube', coat, -0.56, 0.92 + bob, swing * 0.4, 0.24, 0.66, 0.26);
    put('cube', coat, 0.56, 0.92 + bob, -swing * 0.4, 0.24, 0.66, 0.26);
    put('cube', skin, -0.56, 0.58 + bob, swing * 0.4, 0.2, 0.18, 0.22);
    put('cube', skin, 0.56, 0.58 + bob, -swing * 0.4, 0.2, 0.18, 0.22);

    /* Head. */
    put('cube', C.cream, 0, 1.36 + bob, 0.02, 0.52, 0.12, 0.52);
    put('cube', skin, 0, 1.6 + bob, 0.05, 0.72, 0.62, 0.64);
    if (yeti) {
      put('cube', C.fur, 0, 1.66 + bob, 0.04, 0.7, 0.6, 0.64);
      put('cube', C.skin, 0, 1.6 + bob, 0.33, 0.3, 0.26, 0.06);
      put('cube', C.black, -0.13, 1.72 + bob, 0.32, 0.08, 0.09, 0.05);
      put('cube', C.black, 0.13, 1.72 + bob, 0.32, 0.08, 0.09, 0.05);
      put('cube', C.fur, -0.3, 1.95 + bob, 0.02, 0.12, 0.22, 0.12);
      put('cube', C.fur, 0.3, 1.95 + bob, 0.02, 0.12, 0.22, 0.12);
    } else {
      put('cube', C.black, -0.14, 1.64 + bob, 0.36, 0.1, 0.12, 0.05);
      put('cube', C.black, 0.14, 1.64 + bob, 0.36, 0.1, 0.12, 0.05);
      put('cube', C.red, 0, 1.49 + bob, 0.36, 0.16, 0.06, 0.05);
      if (penguin) {
        put('cone4', C.beak, 0, 1.58 + bob, 0.37, 0.2, 0.22, 0.2, Math.PI / 2);
      }
      if (ears) {
        put('cube', skin, -0.33, 1.66 + bob, 0.02, 0.16, 0.3, 0.2, 0.2);
        put('cube', skin, 0.33, 1.66 + bob, 0.02, 0.16, 0.3, 0.2, -0.2);
      }
      if (hat) {
        put('cube', hatTrim, 0, 1.92 + bob, 0.02, 0.74, 0.12, 0.68);
        put('cone4', hat, 0, 2.06 + bob, 0.02, 0.7, 0.42, 0.7, 0.18);
        put('cube', C.cream, 0.2, 2.3 + bob, 0.02, 0.15, 0.15, 0.15);
      }
    }

    /* Carried toys. */
    var sack = ent.sack || [];
    for (var i = 0; i < sack.length; i++) {
      drawToy(sack[i], x + (i % 2 ? 0.2 : -0.2) * s, 1.5 * s + i * 0.3 * s, z - 0.2 * s, 0.78, list, yaw);
    }
    if (ent.toy && ent.state !== 'leaving') {
      drawToy(ent.toy, x + Math.sin(yaw) * 0.5 * s, 0.72 * s, z + Math.cos(yaw) * 0.5 * s, 0.66, list, yaw);
    }
  }

  function drawSparkles(list) {
    for (var i = 0; i < game.sparks.length; i++) {
      var p = game.sparks[i];
      var a = clamp(p.life / p.max, 0, 1);
      addPart(list, 'cube', p.color, [p.x, p.y, p.z], [0.2, 0.2, 0.2], { alpha: a, rot: [p.life * 4, p.life * 5, 0] });
    }
  }

  function draw(dt) {
    if (!renderer) return;
    var list = staticObjects.slice();
    for (var m = 0; m < game.machines.length; m++) drawMachine(game.machines[m], list);
    for (var s = 0; s < game.shelves.length; s++) drawShelf(game.shelves[s], list);
    for (var c = 0; c < game.customers.length; c++) drawPerson(game.customers[c], list, 'customer');
    for (var h = 0; h < game.helpers.length; h++) drawPerson(game.helpers[h], list, 'helper');
    if (game.jj) drawPerson(game.jj, list, 'npc');
    drawPerson(player, list, 'player');
    drawSparkles(list);

    renderer.setScene({
      objects: list,
      fogColor: C.wallDark,
      fogNear: 32,
      fogFar: 120,
      skyColor: C.night
    });
    renderer.render();
    drawOverlay(dt);
  }

  /* ---------------------------------------------------------------- overlay */
  function chip(ctx, x, y, text, color, bg) {
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var w = ctx.measureText(text).width + 12;
    ctx.fillStyle = bg || 'rgba(18,10,6,0.82)';
    ctx.fillRect(x - w / 2, y - 9, w, 18);
    ctx.strokeStyle = 'rgba(232,188,98,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - w / 2 + 0.5, y - 8.5, w - 1, 17);
    ctx.fillStyle = color || '#ffe6a8';
    ctx.fillText(text, x, y + 0.5);
  }

  function drawOverlay(dt) {
    if (!fxCtx) return;
    var ctx = fxCtx;
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);

    /* Warm pools from the wall lights. */
    var warm = project(0, 2.4, -9.4);
    if (warm) {
      var glow = ctx.createRadialGradient(warm.x, warm.y, 10, warm.x, warm.y, view.w * 0.4);
      glow.addColorStop(0, 'rgba(255,196,96,0.10)');
      glow.addColorStop(1, 'rgba(255,196,96,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, view.w, view.h);
    }

    if (game.mode === 'playing') {
      /* Station labels. */
      for (var m = 0; m < game.machines.length; m++) {
        var mm = game.machines[m];
        var p = project(mm.x, 2.7, mm.z + 1.15);
        if (p) {
          var ready = mm.tray.length ? TOY[mm.type].short + ' ×' + mm.tray.length : 'MAKING…';
          chip(ctx, p.x, p.y, ready, mm.tray.length ? '#ffe6a8' : '#b79a78');
        }
      }
      for (var s = 0; s < game.shelves.length; s++) {
        var sh = game.shelves[s];
        var sp = project(sh.x, 3.35, sh.z + 0.1);
        if (sp) chip(ctx, sp.x, sp.y, TOY[sh.type].short + ' ' + sh.stock + '/' + sh.cap, sh.stock ? '#8ff0b0' : '#ff8a7a');
      }

      /* JJ's name tag, and whatever the floor mascot is saying. */
      if (game.jj) {
        var jp = project(game.jj.x, 2.55, game.jj.z);
        if (jp) {
          chip(ctx, jp.x, jp.y, 'JJ', '#9fe8ff');
          if (game.jj.sayT > 0) chip(ctx, jp.x, jp.y - 21, game.jj.say, '#ffe6a8');
        }
      }

      /* Empty lanes advertise what the next purchase builds. */
      for (var li = 1; li < LANES.length; li++) {
        var lane = LANES[li];
        if (game.built[lane.type]) continue;
        var lp = project(lane.x, 1.9, MACHINE_Z + 1.3);
        if (!lp) continue;
        var locked = game.rank < lane.rank;
        chip(ctx, lp.x, lp.y, TOY[lane.type].short + ' LINE · ' + (locked ? 'RANK ' + lane.rank : money(lane.build)), locked ? '#b79a78' : '#8ff0b0');
      }

      /* Patience rings above queued shoppers. */
      for (var q = 0; q < game.queue.length; q++) {
        var c = game.queue[q];
        var hp = project(c.x, 2.45 * c.scale + 0.3, c.z);
        if (!hp) continue;
        var pct = clamp(c.patience / 30, 0, 1);
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 11, -Math.PI / 2, -Math.PI / 2 + TAU * pct);
        ctx.strokeStyle = pct > 0.4 ? 'rgba(143,240,176,0.9)' : 'rgba(255,120,100,0.95)';
        ctx.lineWidth = 3;
        ctx.stroke();
        if (c.toy) {
          ctx.fillStyle = TOY[c.toy].color;
          ctx.fillRect(hp.x - 4, hp.y - 4, 8, 8);
        }
      }

      /* Carried-sack marker and target shelf pulse. */
      if (player.sack.length) {
        var targetShelf = shelfFor(player.sack[0]);
        if (targetShelf) {
          var tp = project(targetShelf.x, 0.2, 0.5);
          if (tp) {
            var pulse = 0.5 + 0.3 * Math.sin(worldTime * 5);
            ctx.beginPath();
            ctx.ellipse(tp.x, tp.y, 58 + pulse * 8, 20 + pulse * 3, 0, 0, TAU);
            ctx.strokeStyle = 'rgba(255,214,106,' + (0.45 + pulse * 0.3) + ')';
            ctx.lineWidth = 3;
            ctx.setLineDash([6, 6]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }

      /* Floating text. */
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var f = 0; f < game.floats.length; f++) {
        var fl = game.floats[f];
        var fp = project(fl.x, fl.y, fl.z);
        if (!fp) continue;
        var a = clamp(fl.life / fl.max, 0, 1);
        ctx.globalAlpha = a;
        ctx.font = '700 19px "VT323", ui-monospace, monospace';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(14,7,4,0.9)';
        ctx.strokeText(fl.text, fp.x, fp.y);
        ctx.fillStyle = fl.color;
        ctx.fillText(fl.text, fp.x, fp.y);
        ctx.globalAlpha = 1;
      }

      /* Edge arrows in the follow (portrait) view keep every station reachable. */
      if (camRig.follow) {
        function edgeMark(p, color, y) {
          if (!p || (p.x > 26 && p.x < view.w - 26)) return;
          var dir = p.x <= 26 ? -1 : 1;
          var mx = dir < 0 ? 20 : view.w - 20;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(mx + dir * 11, y);
          ctx.lineTo(mx - dir * 4, y - 10);
          ctx.lineTo(mx - dir * 4, y + 10);
          ctx.closePath();
          ctx.fill();
        }
        for (var mi = 0; mi < game.machines.length; mi++) {
          edgeMark(project(game.machines[mi].x, 1.6, game.machines[mi].z), TOY[game.machines[mi].type].color, view.h * 0.33 + mi * 26);
        }
        for (var si = 0; si < game.shelves.length; si++) {
          if (game.shelves[si].stock < game.shelves[si].cap) edgeMark(project(game.shelves[si].x, 1.6, game.shelves[si].z), TOY[game.shelves[si].type].color, view.h * 0.52 + si * 26);
        }
        if (game.queue.length && !inServeZone()) edgeMark(project(SERVE_ZONE.x, 1.5, SERVE_ZONE.z), '#ffd76a', view.h * 0.68);
      }
    }

    if (game.confetti.length) {
      for (var cf = 0; cf < game.confetti.length; cf++) {
        var pcs = game.confetti[cf];
        ctx.save();
        ctx.translate(pcs.x, pcs.y);
        ctx.rotate(pcs.rot);
        ctx.globalAlpha = clamp(pcs.life / pcs.max + 0.3, 0, 1);
        ctx.fillStyle = pcs.color;
        ctx.fillRect(-pcs.size / 2, -pcs.size / 4, pcs.size, pcs.size / 2);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    /* "You" marker over the player. */
    if (game.mode === 'playing') {
      var you = project(player.x, 3.15, player.z);
      if (you) {
        var yb = Math.sin(worldTime * 4) * 3;
        ctx.fillStyle = '#ffd76a';
        ctx.strokeStyle = 'rgba(14,7,4,0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(you.x, you.y + 10 + yb);
        ctx.lineTo(you.x - 8, you.y - 3 + yb);
        ctx.lineTo(you.x + 8, you.y - 3 + yb);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,215,106,0.18)';
        ctx.beginPath();
        ctx.ellipse(you.x, you.y + 22, 15, 6, 0, 0, TAU);
        ctx.fill();
      }
    }

    /* Virtual joystick. */
    if (stick.active) {
      ctx.beginPath();
      ctx.arc(stick.ox, stick.oy, 44, 0, TAU);
      ctx.fillStyle = 'rgba(20,11,7,0.32)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,230,168,0.4)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(stick.ox + clamp(stick.dx, -40, 40), stick.oy + clamp(stick.dy, -40, 40), 19, 0, TAU);
      ctx.fillStyle = 'rgba(255,230,168,0.8)';
      ctx.fill();
    }
  }

  /* ---------------------------------------------------------------- update */
  function step(dt) {
    if (game.mode !== 'playing' || game.paused) return;
    game.clock += dt;
    if (game.clock >= DAY_SECONDS) closeDay();
    if (botOn) botInput();
    else playerInput(dt);
    updateMachines(dt);
    updatePlayerSack(dt);
    updateHelpers(dt);
    updateNPC(dt);
    updateShoppers(dt);
    serveQueue(dt);
    updateFx(dt);
    if (camRig.follow) {
      var aspect = view.w / Math.max(1, view.h);
      var halfW = cam.ortho * aspect / 2;
      var maxX = Math.max(0, 17.6 - halfW);
      camRig.x = lerp(camRig.x, clamp(player.x, -maxX, maxX), Math.min(1, dt * 7));
      cam.eye[0] = camRig.x;
      cam.target[0] = camRig.x;
      camProj = mat.ortho(-halfW, halfW, -cam.ortho / 2, cam.ortho / 2, 0.1, 220);
      camView = mat.lookAt(cam.eye, cam.target, [0, 1, 0]);
      renderer.setCamera(cam.eye, cam.target, 0, cam.ortho);
    }
    if (game.mode === 'playing') {
      if (Math.floor(worldTime * 2) !== Math.floor((worldTime - dt) * 2)) {
        syncHud();
        updateHint();
      }
    }
  }

  /* ---------------------------------------------------------------- bind */
  function bind() {
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);

    ui.canvas.addEventListener('pointerdown', function (ev) {
      if (game.mode !== 'playing' || game.paused) return;
      if (ev.pointerType === 'mouse') {
        mouseDown = true;
        var w = worldFromScreen(ev.clientX, ev.clientY);
        if (w) pointerTarget = w;
      } else {
        stick.active = true;
        stick.id = ev.pointerId;
        stick.ox = ev.clientX;
        stick.oy = ev.clientY;
        stick.dx = 0;
        stick.dy = 0;
        try { ui.canvas.setPointerCapture(ev.pointerId); } catch (error) { /* ignore */ }
      }
    });
    ui.canvas.addEventListener('pointermove', function (ev) {
      if (ev.pointerType === 'mouse') {
        if (!mouseDown) return;
        var w = worldFromScreen(ev.clientX, ev.clientY);
        if (w) pointerTarget = w;
        return;
      }
      if (!stick.active || ev.pointerId !== stick.id) return;
      stick.dx = ev.clientX - stick.ox;
      stick.dy = ev.clientY - stick.oy;
      var len = Math.hypot(stick.dx, stick.dy);
      if (len > 60) {
        stick.dx = stick.dx / len * 60;
        stick.dy = stick.dy / len * 60;
      }
    });
    function endStick(ev) {
      if (ev && ev.pointerType !== 'mouse') {
        if (stick.active && ev.pointerId === stick.id) {
          stick.active = false;
          stick.dx = 0;
          stick.dy = 0;
        }
      } else {
        mouseDown = false;
      }
    }
    ui.canvas.addEventListener('pointerup', endStick);
    ui.canvas.addEventListener('pointercancel', endStick);
    ui.canvas.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') mouseDown = false; });
    ui.canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

    document.addEventListener('keydown', function (ev) {
      var key = (ev.key || '').toLowerCase();
      keys[key] = true;
      if (key === ' ' || key === 'spacebar') ev.preventDefault();
      if (key === 'p') {
        if (game.mode === 'playing') setPaused(!game.paused);
        return;
      }
      if (key === 'escape') {
        if (game.mode === 'playing') setPaused(!game.paused);
      }
      if (key === 'r' && game.mode === 'playing') {
        startRun();
      }
    });
    document.addEventListener('keyup', function (ev) { keys[(ev.key || '').toLowerCase()] = false; });
    window.addEventListener('blur', function () { keys = {}; stick.active = false; });

    ui.start.addEventListener('click', startRun);
    ui.pauseButton.addEventListener('click', function () { setPaused(true); });
    ui.resume.addEventListener('click', function () { setPaused(false); });
    ui.pauseRestart.addEventListener('click', startRun);
    ui.pauseTitle.addEventListener('click', quitToTitle);
    ui.cards.addEventListener('click', function (ev) {
      var card = ev.target && ev.target.closest ? ev.target.closest('.ec-card') : null;
      if (!card) return;
      buyCard(card.getAttribute('data-card'));
    });
  }

  /* ---------------------------------------------------------------- loop */
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = lastFrame ? Math.min(0.06, (now - lastFrame) / 1000) : 1 / 60;
    lastFrame = now;
    worldTime += dt;
    if (!manual) {
      if (game.mode === 'playing' && !game.paused) {
        var steps = Math.min(4, Math.max(1, Math.ceil(dt / 0.034)));
        for (var i = 0; i < steps; i++) step(dt / steps);
      }
    }
    if (!game.paused) syncHudThrottled(dt);
    draw(dt);
  }

  var hudT = 0;
  function syncHudThrottled(dt) {
    hudT += dt;
    if (hudT < 0.2) return;
    hudT = 0;
    syncHud();
    updateHint();
  }

  /* ---------------------------------------------------------------- debug */
  function snapshot() {
    return {
      mode: game.mode,
      day: game.day,
      clock: Math.round(game.clock * 10) / 10,
      clockLabel: clockLabel(),
      coins: Math.floor(game.coins),
      earned: Math.floor(game.earned),
      rank: game.rank,
      rankTitle: RANK_TITLES[game.rank - 1],
      nextRank: RANKS[game.rank] || null,
      gifts: game.gifts,
      missed: game.missed,
      queue: game.queue.length,
      customers: game.customers.length,
      sack: player.sack.slice(),
      player: { x: Math.round(player.x * 100) / 100, z: Math.round(player.z * 100) / 100 },
      lanes: LANES.map(function (l) { return { type: l.type, built: !!game.built[l.type] }; }),
      machines: game.machines.map(function (m) { return { type: m.type, tray: m.tray.length }; }),
      shelves: game.shelves.map(function (s) { return { type: s.type, stock: s.stock, cap: s.cap }; }),
      helpers: game.helpers.map(function (h) {
        return {
          kind: h.kind, x: Math.round(h.x * 100) / 100, z: Math.round(h.z * 100) / 100,
          sack: (h.sack || []).length, cool: Math.round((h.cool || 0) * 100) / 100
        };
      }),
      upgrades: Object.assign({}, game.upgrades),
      jj: game.jj ? {
        x: Math.round(game.jj.x * 100) / 100, z: Math.round(game.jj.z * 100) / 100,
        moving: !!game.jj.moving, say: game.jj.sayT > 0 ? game.jj.say : ''
      } : null,
      paused: game.paused
    };
  }

  function exposeDebug() {
    window.__ec = {
      version: 1,
      state: snapshot,
      start: startRun,
      restart: startRun,
      title: quitToTitle,
      pause: function () { setPaused(true); },
      resume: function () { setPaused(false); },
      tick: function (seconds) {
        manual = true;
        var left = Math.max(0, seconds || 0);
        var guard = 0;
        while (left > 0.0001 && guard < 60000 && game.mode === 'playing') {
          var d = Math.min(1 / 30, left);
          step(d);
          left -= d;
          guard += 1;
        }
        draw(0);
        syncHud();
        updateHint();
        return snapshot();
      },
      run: function () { manual = false; },
      bot: function (on) { botOn = !!on; manual = !!on; if (!on) manual = false; },
      teleport: function (x, z) { player.x = x; player.z = z; player.target = null; },
      give: function (n) { game.coins += n; syncHud(); renderCards(); },
      setEarned: function (n) { game.earned = n; checkRank(); syncHud(); renderCards(); return snapshot(); },
      setGifts: function (n) { game.gifts = n; syncHud(); },
      build: function (type) { for (var i = 0; i < LANES.length; i++) if (LANES[i].type === type) buildLane(LANES[i]); return snapshot(); },
      hire: function (kind) { game.upgrades[kind] = (game.upgrades[kind] || 0) + 1; spawnHelper(kind); syncHud(); renderCards(); },
      spawnCustomer: spawnCustomer,
      serve: function () { game.serveT = 99; },
      setClock: function (t) { game.clock = t; syncHud(); },
      setDay: function (n) { game.day = n; game.clock = 0; syncHud(); },
      setStock: function (type, n) { var sh = shelfFor(type); if (sh) sh.stock = clamp(n, 0, sh.cap); draw(0); },
      stations: { lanes: LANES, counter: COUNTER, door: DOOR, serve: SERVE_ZONE },
      screen: function (x, y, z) { return project(x, y === undefined ? 0 : y, z); }
    };
  }

  /* ---------------------------------------------------------------- init */
  function showFallback() {
    if (ui.title) ui.title.hidden = true;
    if (ui.hud) ui.hud.hidden = true;
    if (ui.shop) ui.shop.hidden = true;
    if (ui.fallback) ui.fallback.hidden = false;
  }

  function init() {
    cacheDom();
    if (!FF || !mat) { showFallback(); return; }
    try {
      renderer = FF.createRenderer(ui.canvas);
    } catch (error) {
      renderer = null;
    }
    if (!renderer) { showFallback(); return; }

    resize();
    buildStaticWorld();
    resetRun();
    game.mode = 'title';
    ui.title.hidden = false;
    bind();
    exposeDebug();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
