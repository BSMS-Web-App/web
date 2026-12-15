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
  var MAX_TACOS = 15;
  // Each page load drops a random 10 to 15 tacos, spread over the first 5 seconds.
  var MIN_TACOS = 10;
  var MAX_TACOS_PER_LOAD = 15;
  var RUN_MS = 5000;
  var MIN_FALL_SECONDS = 4.5;
  var MAX_FALL_SECONDS = 8.5;
  var MIN_SIZE = 22;
  var MAX_SIZE = 48;
  // Space kept clear on each side of the screen, so no taco sits on the edge.
  var EDGE_GAP = 12;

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
    var size = MIN_SIZE + Math.random() * (MAX_SIZE - MIN_SIZE);
    taco.style.fontSize = size.toFixed(0) + 'px';

    var fallSeconds = MIN_FALL_SECONDS + Math.random() * (MAX_FALL_SECONDS - MIN_FALL_SECONDS);
    taco.style.animationDuration = fallSeconds.toFixed(2) + 's';
    taco.style.setProperty('--taco-spin', (Math.random() * 720 - 360).toFixed(0) + 'deg');
    var drift = Math.random() * 120 - 60;
    taco.style.setProperty('--taco-drift', drift.toFixed(0) + 'px');
    taco.style.opacity = (0.75 + Math.random() * 0.25).toFixed(2);

    taco.addEventListener('animationend', function () {
      taco.remove();
    });

    layer.appendChild(taco);

    // Place the taco with its own width in mind. It may spin, and the spin
    // pushes it out a little, so keep EDGE_GAP plus half the drift beyond that.
    // The taco must stay inside the screen at the start and at the end of the fall.
    var half = taco.offsetWidth / 2 || size / 2;
    var swing = Math.ceil(Math.abs(drift) / 2);
    var margin = Math.ceil(half) + swing + EDGE_GAP;
    var maxLeft = layer.clientWidth - taco.offsetWidth - margin;
    var minLeft = margin;
    var left = maxLeft > minLeft ? minLeft + Math.random() * (maxLeft - minLeft) : layer.clientWidth / 2 - half;
    taco.style.left = Math.max(0, Math.round(left)) + 'px';
  }

  function start() {
    if (!isEnabled() || prefersLessMotion()) return;
    if (document.getElementById(LAYER_ID)) return;

    addStyle();

    var layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);

    var total = MIN_TACOS + Math.floor(Math.random() * (MAX_TACOS_PER_LOAD - MIN_TACOS + 1));
    var startedAt = Date.now();
    dropOne(layer);
    for (var i = 1; i < total; i++) {
      (function (index) {
        // Spread the rest of the tacos across the 5 seconds, with a little jitter.
        var spread = Math.floor(index * RUN_MS / total + Math.random() * 200);
        var delay = Math.max(0, spread - (Date.now() - startedAt));
        window.setTimeout(function () {
          if (!document.hidden) dropOne(layer);
        }, delay);
      })(i);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
