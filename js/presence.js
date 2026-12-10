/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Sends a small presence record to the API so other members can see which page
// a person is on and which game they are playing.
(() => {
  "use strict";

  const HEARTBEAT_MS = 10000;
  const FRESH_MS = 25000;

  const PLACES = {
    chat: "In chat",
    home: "On the homepage",
    directory: "Browsing the user directory",
    countdown: "Watching the countdown",
    events: "Browsing events",
    games: "Browsing games",
    game: "Playing a game",
    account: "Managing their account",
    support: "Reading support",
    site: "Browsing BSMS Web"
  };

  let game = null;
  let timer = null;

  function sessionId() {
    try { return String(localStorage.getItem("session_id") || ""); } catch { return ""; }
  }

  function pagePlace() {
    const path = String(location.pathname || "/").toLowerCase().replace(/\/+$/, "");
    if (path === "" || path === "/index.html" || path === "/home" || path === "/home.html") return "home";
    if (path.startsWith("/chat")) return "chat";
    if (path.startsWith("/users")) return "directory";
    if (path.startsWith("/countdown")) return "countdown";
    if (path.startsWith("/event")) return "events";
    if (path.startsWith("/g/") || path.startsWith("/game-player")) return "game";
    if (path === "/g" || path === "/g.html" || path.startsWith("/games")) return "games";
    if (path.startsWith("/accounts")) return "account";
    if (path.startsWith("/support")) return "support";
    return "site";
  }

  function cleanGame() {
    if (!game) return null;
    const id = String(game.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100);
    if (!id) return null;
    return { id, name: String(game.name || id).slice(0, 120) };
  }

  function body(status) {
    const place = pagePlace();
    const playing = status === "online" && place === "game" ? cleanGame() : null;
    return {
      status,
      place,
      gameId: playing ? playing.id : "",
      gameName: playing ? playing.name : ""
    };
  }

  function send(status, keepalive) {
    const sid = sessionId();
    if (!sid) return Promise.resolve();
    return fetch("/api/chat?action=status", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-ID": sid },
      body: JSON.stringify(body(status)),
      cache: "no-store",
      keepalive: !!keepalive
    }).catch(() => {});
  }

  function startTimer() {
    if (timer || !sessionId()) return;
    timer = setInterval(() => {
      if (document.visibilityState === "visible") send("online");
    }, HEARTBEAT_MS);
  }

  function stopTimer() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  // Turns a stored presence record into the text shown in the UI.
  function describe(presence, now) {
    const value = presence || {};
    const lastSeen = Number(value.lastSeen) || 0;
    const fresh = value.status === "online" && lastSeen > 0 &&
      Math.abs((now || Date.now()) - lastSeen) < FRESH_MS;
    if (!fresh) return { online: false, text: "Offline" };
    if (value.place === "game" && value.gameName) {
      return { online: true, text: "Playing " + String(value.gameName).slice(0, 120) };
    }
    return { online: true, text: PLACES[value.place] || PLACES.site };
  }

  function boot() {
    if (!sessionId()) return;
    send("online");
    startTimer();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        send("online");
        startTimer();
      } else {
        send("offline");
        stopTimer();
      }
    });
    addEventListener("pagehide", () => send("offline", true));
  }

  window.BSMSPresence = {
    describe,
    places: PLACES,
    setGame: next => {
      game = next || null;
      send("online");
    },
    clearGame: () => {
      game = null;
      send("online");
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
