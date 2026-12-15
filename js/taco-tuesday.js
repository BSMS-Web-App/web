/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Taco Tuesday easter egg.
 * On Tuesdays, a light rain of tacos falls down the screen for the first
 * 5 seconds after each page load (a refresh starts it again).
 * Add ?taco=1 to the URL to see it on another day. Add ?taco=0 to turn it off.
 */
(function () {
  'use strict';

  var STYLE_ID = 'tacoTuesdayStyle';
  var LAYER_ID = 'tacoTuesdayLayer';
  var MAX_TACOS = 14;
  var SPAWN_MS = 1100;
  var RUN_MS = 5000;
  var MIN_FALL_SECONDS = 4.5;
  var MAX_FALL_SECONDS = 8.5;
  var MIN_SIZE = 22;
  var MAX_SIZE = 48;

  // Tuesday is day 2 in JavaScript's local-time day numbers.
  function isTuesday() {
    return new Date().getDay() === 2;
  }

  function isEnabled() {
    var flag = '';
    try {
      flag = new URLSearchParams(window.location.search).get('taco') || '';
    } catch (error) {
      flag = '';
    }
    if (flag === '0' || flag === 'off') return false;
    if (flag === '1' || flag === 'on') return true;
    return isTuesday();
  }

  function prefersLessMotion() {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function addStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '#' + LAYER_ID + '{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2147482000;}',
      '.bsms-taco{position:absolute;top:0;line-height:1;will-change:transform;',
      'animation-name:bsms-taco-fall;animation-timing-function:linear;animation-fill-mode:forwards;',
      'filter:drop-shadow(0 4px 6px rgba(0,0,0,.35));}',
      '@keyframes bsms-taco-fall{',
      'from{transform:translate3d(0,-14vh,0) rotate(0deg);opacity:0;}',
      '8%{opacity:1;}',
      'to{transform:translate3d(var(--taco-drift,0px),114vh,0) rotate(var(--taco-spin,360deg));opacity:.9;}',
      '}'
    ].join('');
    document.head.appendChild(style);
  }

  function dropOne(layer) {
    if (layer.childElementCount >= MAX_TACOS) return;

    var taco = document.createElement('span');
    taco.className = 'bsms-taco';
    taco.textContent = '🌮';
    taco.setAttribute('aria-hidden', 'true');
    taco.style.left = (Math.random() * 100).toFixed(2) + 'vw';
    taco.style.fontSize = (MIN_SIZE + Math.random() * (MAX_SIZE - MIN_SIZE)).toFixed(0) + 'px';

    var fallSeconds = MIN_FALL_SECONDS + Math.random() * (MAX_FALL_SECONDS - MIN_FALL_SECONDS);
    taco.style.animationDuration = fallSeconds.toFixed(2) + 's';
    taco.style.setProperty('--taco-spin', (Math.random() * 720 - 360).toFixed(0) + 'deg');
    taco.style.setProperty('--taco-drift', (Math.random() * 120 - 60).toFixed(0) + 'px');
    taco.style.opacity = (0.75 + Math.random() * 0.25).toFixed(2);

    taco.addEventListener('animationend', function () {
      taco.remove();
    });

    layer.appendChild(taco);
  }

  function start() {
    if (!isEnabled() || prefersLessMotion()) return;
    if (document.getElementById(LAYER_ID)) return;

    addStyle();

    var layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);

    dropOne(layer);
    var spawnTimer = window.setInterval(function () {
      if (document.hidden) return;
      dropOne(layer);
    }, SPAWN_MS);

    // Stop new tacos after RUN_MS. The ones already falling finish on their own.
    window.setTimeout(function () {
      window.clearInterval(spawnTimer);
    }, RUN_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
