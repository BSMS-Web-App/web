/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Developer Portal.
 * GitHub sign-in, branch list, preview deployments and limits come from /api/portal/*.
 * The GitHub token and the Vercel token stay on the server; this file only reads JSON.
 */
(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const oct = (name) => `<svg class="oct" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ------------------------------------------------------------------ state */

  const state = {
    session: { signedIn: false, configured: false, deploymentsReady: false, user: null },
    user: { name: "", login: "", initials: "?", avatar: "" },
    branches: [],
    deployments: [],
    allowance: {
      hourly: { used: 0, limit: 3 },
      daily: { used: 0, limit: 10 },
      weekly: { used: 0, limit: 25 }
    },
    weeklyTotal: 0,
    weekStart: null,
    defaultBranch: "main",
    query: "",
    loading: true,
    error: ""
  };

  const deployView = { status: "all", branch: "all" };

  /* ------------------------------------------------------------------ server */

  async function api(path, options = {}) {
    const init = { credentials: "same-origin", cache: "no-store", ...options };
    if (options.body) init.headers = { "Content-Type": "application/json", ...(options.headers || {}) };

    const response = await fetch(path, init);
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const error = new Error((data && data.error) || `The server answered ${response.status}.`);
      error.status = response.status;
      error.code = data && data.code;
      throw error;
    }
    return data || {};
  }

  /* ------------------------------------------------------------------ helpers */

  const STATUS = {
    ready: { label: "Ready", icon: "check", cls: "ready" },
    failed: { label: "Failed", icon: "x-circle", cls: "failed" },
    canceled: { label: "Canceled", icon: "stop", cls: "canceled" },
    building: { label: "Building", icon: "clock", cls: "building" }
  };

  const pill = (status) => {
    const meta = STATUS[status] || STATUS.canceled;
    return `<span class="pill ${meta.cls}">${oct(meta.icon)}${meta.label}</span>`;
  };

  const branchByName = (name) => state.branches.find((b) => b.name === name);
  const branchDeployments = (name) => state.deployments.filter((d) => d.branch === name).length;
  const commitUrl = (sha) => `https://github.com/BSMS-Web-App/web/commit/${encodeURIComponent(sha)}`;
  const branchUrl = (name) => `https://github.com/BSMS-Web-App/web/tree/${encodeURIComponent(name)}`;
  const previewHost = (name) => `${name}.bsms-web.com`;

  // The branch site is the long-lived dev host. A build URL changes with every
  // deployment, so it is only used when the branch has no dev host (main).
  const previewSite = (name, fallback) => {
    if (!name || name === state.defaultBranch) return fallback || "https://bsms-web.com";
    return `https://${previewHost(name)}`;
  };

  function initialsOf(name, login) {
    const source = String(name || login || "?").trim();
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return source.slice(0, 2).toUpperCase();
  }

  function when(value) {
    if (!value) return "Not yet";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Unknown";
    const now = new Date();
    if (now - date < 60000) return "Just now";

    const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (date.toDateString() === now.toDateString()) return `Today, ${time}`;

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;

    const day = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return `${day}, ${time}`;
  }

  function seconds(from, to) {
    if (!from || !to) return null;
    const value = Math.round((new Date(to) - new Date(from)) / 1000);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  const successRate = () => {
    const finished = state.deployments.filter((d) => d.status === "ready" || d.status === "failed");
    if (!finished.length) return 0;
    return Math.round((finished.filter((d) => d.status === "ready").length / finished.length) * 100);
  };

  const limitRows = () =>
    ["hourly", "daily", "weekly"]
      .map((key) => {
        const window = state.allowance[key];
        const used = window.used;
        const max = window.limit || 1;
        const pct = Math.min(100, (used / max) * 100);
        const tone = used >= window.limit ? "blocked" : pct >= 80 ? "warning" : "";
        const label = key.charAt(0).toUpperCase() + key.slice(1);
        return `
          <div class="limit">
            <div class="limit-label"><b>${label} limit</b><span>${used} / ${window.limit}</span></div>
            <div class="limit-track"><div class="limit-fill ${tone}" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join("");

  const resetText = (key) => {
    if (key === "hourly") return "Rolling 60-minute window";
    if (key === "daily") return "Rolling 24-hour window";
    return "Back on Monday 00:00 UTC";
  };

  /* ------------------------------------------------------------------ rendering */

  function renderStats() {
    const weekly = state.allowance.weekly;
    $("#statBranches").textContent = String(state.branches.length).padStart(2, "0");
    $("#statWeekly").innerHTML = `${weekly.used}<small>/${weekly.limit}</small>`;
    $("#statSuccess").innerHTML = `${successRate()}<small>%</small>`;
    $("#userButton").textContent = state.user.initials;
    $("#userButton").title = state.user.name ? `${state.user.name} · Developer` : "Developer";
    $("#userButton").setAttribute("aria-label", state.user.name ? `Account menu for ${state.user.name}` : "Account menu");
  }

  function renderBranches() {
    const grid = $("#branchGrid");
    const query = state.query.trim().toLowerCase();
    const list = state.branches.filter((b) => `${b.name} ${b.message}`.toLowerCase().includes(query));

    if (state.error) {
      grid.innerHTML = `<div class="empty-state">${esc(state.error)}<br><button type="button" class="btn sec small" data-retry>Try again</button></div>`;
      return;
    }

    if (state.loading && !state.branches.length) {
      grid.innerHTML = `<div class="empty-state">Reading branches from BSMS-Web-App/web…</div>`;
      return;
    }

    if (!state.branches.length) {
      grid.innerHTML = `<div class="empty-state">No branch is visible to your account yet.</div>`;
      return;
    }

    if (!list.length) {
      grid.innerHTML = `<div class="empty-state">No branch matches “${esc(state.query)}”.</div>`;
      return;
    }

    grid.innerHTML = list
      .map((b) => {
        const lastDeploy = state.deployments.find((d) => d.branch === b.name);
        return `
        <article class="branch-card">
          <div class="branch-top">
            <span class="icon-badge">${oct("branch")}</span>
            ${pill(b.default ? "ready" : "building")}
          </div>
          <h3>${esc(b.name)}</h3>
          <a class="branch-commit" href="${commitUrl(b.fullSha || b.sha)}" target="_blank" rel="noopener noreferrer" title="Open ${esc(b.sha)} on GitHub">
            ${oct("commit")}<code>${esc(b.sha || "no commit")}</code><span>${esc(b.message)}</span>${oct("external")}
          </a>
          <dl class="branch-meta">
            <div><dt>Last deploy</dt><dd>${esc(lastDeploy ? lastDeploy.created : "No deployment yet")}</dd></div>
            <div><dt>Preview site</dt><dd><a href="https://${esc(previewHost(b.name))}" target="_blank" rel="noopener noreferrer">${esc(previewHost(b.name))}</a></dd></div>
          </dl>
          <div class="branch-actions">
            <button class="btn-cinematic small" type="button" data-deploy="${esc(b.name)}">
              Deploy ${oct("rocket")}
            </button>
            <button class="btn sec small" type="button" data-history="${esc(b.name)}">
              ${oct("history")} View history <span class="count">${branchDeployments(b.name)}</span>
            </button>
            <a class="icon-link" href="${branchUrl(b.name)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(b.name)} on GitHub" title="Open ${esc(b.name)} on GitHub">
              ${oct("github")}
            </a>
          </div>
        </article>`;
      })
      .join("");
  }

  function limitTile(key) {
    const window = state.allowance[key];
    const used = window.used;
    const max = window.limit || 1;
    const pct = Math.min(100, (used / max) * 100);
    const tone = used >= window.limit ? "blocked" : pct >= 80 ? "warning" : "";
    const label = key.charAt(0).toUpperCase() + key.slice(1);
    return `
      <div class="limit-tile">
        <div class="limit-tile-top">
          <span>${label}</span>
          <strong>${used}<small>/${window.limit}</small></strong>
        </div>
        <div class="limit-track"><div class="limit-fill ${tone}" style="width:${pct}%"></div></div>
        <span class="limit-reset">${used >= window.limit ? "Window full" : esc(resetText(key))}</span>
      </div>`;
  }

  function renderLimits() {
    const weekly = state.allowance.weekly;
    const weeklyTone = weekly.used >= weekly.limit ? "failed" : "ready";
    const note = state.session.deploymentsReady
      ? "An attempt uses allowance even if the build later fails. A slot comes back automatically when the oldest attempt leaves the window."
      : "Vercel is not connected on the server yet, so no deployment can be counted or started.";

    $("#limitsCard").innerHTML = `
      <div class="limit-head">
        <div>
          <b>This developer account</b>
          <span>Counting ${esc(state.user.login || "your account")} only · separate from every other developer</span>
        </div>
        <span class="pill ${weeklyTone}">${oct("rocket")}${weekly.used} of ${weekly.limit} used this week</span>
      </div>
      <div class="limit-grid">
        ${["hourly", "daily", "weekly"].map(limitTile).join("")}
      </div>
      <p class="limit-note">${esc(note)}</p>`;
  }

  function renderAll() {
    renderStats();
    renderBranches();
    renderLimits();
  }

  /* ------------------------------------------------------------------ sign in with GitHub */

  function showAuth(kind, login) {
    document.body.classList.remove("authed");

    const alert = $("#authAlert");
    const messages = {
      denied: login
        ? `GitHub account @${login} cannot push to BSMS-Web-App/web. Ask a repository owner for write access.`
        : "Your GitHub account cannot push to BSMS-Web-App/web. Ask a repository owner for write access.",
      expired: "The GitHub sign-in took too long. Start again.",
      cancelled: "GitHub sign-in was canceled.",
      failed: "GitHub did not answer. Try again.",
      config: "Sign-in is not set up yet. The server has no GitHub keys.",
      unreachable: "The portal server did not answer. Try again.",
      signedout: ""
    };

    const text = messages[kind] || "";
    if (alert) {
      alert.textContent = text;
      alert.hidden = !text;
    }

    const button = $("#githubLogin");
    button.disabled = kind === "config" || kind === "unreachable";
    button.innerHTML = `${oct("github")} ${kind === "config" ? "Sign-in not set up" : "Continue with GitHub"}`;
    window.scrollTo(0, 0);
  }

  function startGitHubSignIn() {
    if (!state.session.configured) {
      showAuth("config");
      return;
    }

    const button = $("#githubLogin");
    button.disabled = true;
    button.textContent = "Opening GitHub…";
    window.location.assign("/api/portal/auth-start");
  }

  async function enterPortal() {
    document.body.classList.add("authed");
    document.body.classList.remove("loading");
    window.scrollTo(0, 0);
    renderAll();
    await loadData();
  }

  function sessionExpired() {
    state.session = { ...state.session, signedIn: false, user: null };
    state.branches = [];
    state.deployments = [];
    closeModal();
    showAuth("expired");
    toast("Session ended", "Sign in with GitHub again.");
  }

  async function signOut() {
    closeModal();
    try {
      await api("/api/portal/logout", { method: "POST" });
    } catch {
      // The cookie may already be gone.
    }
    state.session = { ...state.session, signedIn: false, user: null };
    state.branches = [];
    state.deployments = [];
    showAuth("signedout");
    toast("Signed out", "The session cookie was cleared.");
  }

  $("#githubLogin").addEventListener("click", startGitHubSignIn);

  $("#userButton").addEventListener("click", () => {
    openModal({
      eyebrow: "SIGNED IN",
      title: state.user.name || state.user.login || "Signed in",
      desc: state.user.login ? `@${state.user.login} · BSMS-Web-App` : "BSMS-Web-App",
      icon: "person",
      body: `
        <div class="modal-data">
          <div><span>Developer</span><b>${esc(state.user.name || state.user.login)}</b></div>
          <div><span>GitHub account</span><b>${esc(state.user.login)}</b></div>
          <div><span>Organisation</span><b>BSMS-Web-App</b></div>
          <div><span>Repository</span><b>BSMS-Web-App / web</b></div>
          <div><span>Access</span><b>Write · push allowed</b></div>
          <div><span>Session</span><b>Encrypted cookie · ends after 8 hours</b></div>
        </div>
        <p class="limit-note">Signing out clears the session cookie. Your GitHub token is removed with it.</p>`,
      actions: [
        { label: "Close", onClick: closeModal },
        { label: `${oct("sign-out")} Sign out`, primary: true, onClick: signOut }
      ]
    });
  });

  /* ------------------------------------------------------------------ modal */

  const modal = $("#modal");
  const modalBody = $("#modalBody");
  const modalActions = $("#modalActions");
  const modalClose = $("#modalClose");
  let closable = true;

  function addAction(label, { primary = false, onClick } = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "btn-cinematic small" : "btn sec small";
    button.innerHTML = label;
    button.addEventListener("click", onClick);
    modalActions.append(button);
    return button;
  }

  function openModal({ eyebrow = "DEPLOYMENT", title, desc, icon = "shield", body = "", actions = [], dismissible = true, wide = false }) {
    $("#modalEyebrow").textContent = eyebrow;
    $("#modalTitle").textContent = title;
    $("#modalDesc").textContent = desc;
    $("#modalIcon").innerHTML = oct(icon);
    modalBody.innerHTML = body;
    modal.querySelector(".portal-modal").classList.toggle("wide", wide);

    modalActions.innerHTML = "";
    actions.forEach((action) => addAction(action.label, action));

    closable = dismissible;
    modalClose.hidden = !dismissible;
    modal.classList.add("show");
    modal.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    modal.querySelector(".portal-modal").scrollTop = 0;

    const first = modalActions.querySelector("button");
    if (first) first.focus({ preventScroll: true });
  }

  function closeModal() {
    if (!closable) return;
    modal.classList.remove("show");
    modal.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    modalActions.innerHTML = "";
    closable = true;
  }

  modalClose.addEventListener("click", closeModal);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeModal();
  });

  /* ------------------------------------------------------------------ toast */

  function toast(title, detail) {
    const region = $("#toastRegion");
    const node = document.createElement("div");
    node.className = "toast";
    node.innerHTML = `${oct("check")}<div><b>${esc(title)}</b><small>${esc(detail)}</small></div>`;
    region.append(node);
    window.setTimeout(() => node.remove(), 3800);
  }

  /* ------------------------------------------------------------------ data */

  function mapBranch(branch) {
    const commit = branch.commit || {};
    return {
      name: branch.name,
      default: Boolean(branch.default),
      protected: Boolean(branch.protected),
      sha: commit.sha || "",
      fullSha: commit.fullSha || commit.sha || "",
      message: commit.message || "No commit message",
      date: commit.date || null
    };
  }

  function mapDeploymentRow(item) {
    const time = seconds(item.createdAt, item.readyAt);
    return {
      id: String(item.id),
      status: STATUS[item.state] ? item.state : "building",
      branch: item.branch || "unknown",
      sha: item.sha || "",
      message: item.message || "No commit message",
      env: item.environment || "Preview",
      created: when(item.createdAt),
      createdAt: item.createdAt || 0,
      duration: item.state === "ready" && time ? `${time}s` : item.state === "failed" ? "Failed" : item.state === "canceled" ? "Stopped" : "Building",
      author: item.author || "",
      url: item.url || null,
      inspectorUrl: item.inspectorUrl || null
    };
  }

  async function loadBranches() {
    try {
      const data = await api("/api/portal/branches");
      state.branches = (data.branches || []).map(mapBranch);
      state.defaultBranch = data.defaultBranch || "main";
      state.error = "";
    } catch (error) {
      if (error.status === 401) {
        sessionExpired();
        return;
      }
      state.branches = [];
      state.error = error.message;
    }
    renderStats();
    renderBranches();
  }

  async function loadDeployments() {
    if (!state.session.deploymentsReady) {
      renderLimits();
      return;
    }

    try {
      const data = await api("/api/portal/deployments");
      const list = (data.deployments || []).filter((item) => item.environment !== "Production");
      state.deployments = list.map(mapDeploymentRow);

      const allowance = data.allowance || {};
      if (allowance.windows) {
        state.allowance = allowance.windows;
      } else {
        state.allowance.weekly = { used: allowance.used || 0, limit: allowance.limit || 25 };
      }
      state.weeklyTotal = allowance.total || 0;
      state.weekStart = allowance.weekStart || null;
      state.session.deploymentsReady = true;
    } catch (error) {
      if (error.status === 401) {
        sessionExpired();
        return;
      }
      if (error.code === "VERCEL_NOT_CONFIGURED") {
        state.session.deploymentsReady = false;
        state.deployments = [];
      }
    }

    renderStats();
    renderLimits();
    renderBranches();
  }

  async function loadData() {
    state.loading = true;
    await Promise.all([loadBranches(), loadDeployments()]);
    state.loading = false;
    renderAll();
  }

  /* ------------------------------------------------------------------ deployment history */

  function inBranch(d) {
    return deployView.branch === "all" || d.branch === deployView.branch;
  }

  function statusCount(status) {
    return state.deployments.filter((d) => inBranch(d) && (status === "all" || d.status === status)).length;
  }

  function deployRow(d) {
    return `
      <article class="deploy-row">
        <div class="deploy-id">${pill(d.status)}<b>${esc(d.branch)}</b></div>
        <div class="deploy-commit"><code>${esc(d.sha || "—")}</code><span>${esc(d.message)}</span></div>
        <div class="deploy-meta">
          <span class="when">${oct("clock")}${esc(d.created)}</span>
          <span>${esc(d.duration)}</span>
          <span>${esc(d.env)}</span>
        </div>
        <button class="row-go" type="button" data-details="${esc(d.id)}" aria-label="Deployment details for ${esc(d.branch)}">
          ${oct("chevron")}
        </button>
      </article>`;
  }

  function deployPanelHtml() {
    const rows = state.deployments.filter(
      (d) => inBranch(d) && (deployView.status === "all" || d.status === deployView.status)
    );
    const chips = [{ name: "all", label: "All branches" }].concat(state.branches.map((b) => ({ name: b.name, label: b.name })));

    return `
      <div class="deploy-toolbar">
        <div class="branch-chips" role="group" aria-label="Filter deployments by branch">
          ${chips
            .map(
              (c) => `<button type="button" class="chip ${deployView.branch === c.name ? "active" : ""}" data-branch-filter="${esc(c.name)}" aria-pressed="${deployView.branch === c.name}">${esc(c.label)}</button>`
            )
            .join("")}
        </div>
        <div class="filter-tabs" role="tablist" aria-label="Filter deployments by status">
          ${["all", "ready", "failed", "canceled"]
            .map(
              (s) => `<button type="button" class="filter-tab ${deployView.status === s ? "active" : ""}" data-status-filter="${s}" role="tab" aria-selected="${deployView.status === s}">${s === "all" ? "All" : STATUS[s].label} <span class="count">${statusCount(s)}</span></button>`
            )
            .join("")}
        </div>
      </div>
      <p class="deploy-count">
        ${oct("history")} ${rows.length} ${rows.length === 1 ? "deployment" : "deployments"}${deployView.branch === "all" ? "" : ` on ${esc(deployView.branch)}`} · newest first
      </p>
      <div class="deploy-list">
        ${
          rows.length
            ? rows.map(deployRow).join("")
            : `<div class="empty-state">No deployment matches these filters.<br><button type="button" class="btn sec small" data-clear-filters>Clear filters</button></div>`
        }
      </div>`;
  }

  function renderDeployPanel() {
    const panel = $("#deployPanel");
    if (!panel) return;
    panel.innerHTML = deployPanelHtml();
  }

  function openDeployments(branch = "all") {
    deployView.branch = branch;
    deployView.status = "all";

    openModal({
      eyebrow: "RELEASE ACTIVITY",
      title: branch === "all" ? "Recent deployments" : `History · ${branch}`,
      desc:
        branch === "all"
          ? "Every preview build recorded for this project, newest first. Filter by branch or status, then open a build to read its record."
          : `Every preview build recorded on ${branch}. Switch branch or status to widen the view.`,
      icon: "history",
      wide: true,
      body: `<div id="deployPanel">${deployPanelHtml()}</div>`,
      actions: [{ label: "Close", primary: true, onClick: closeModal }]
    });
  }

  modalBody.addEventListener("click", (event) => {
    const branchFilter = event.target.closest("[data-branch-filter]");
    if (branchFilter) {
      deployView.branch = branchFilter.dataset.branchFilter;
      renderDeployPanel();
      return;
    }

    const statusFilter = event.target.closest("[data-status-filter]");
    if (statusFilter) {
      deployView.status = statusFilter.dataset.statusFilter;
      renderDeployPanel();
      return;
    }

    if (event.target.closest("[data-clear-filters]")) {
      deployView.branch = "all";
      deployView.status = "all";
      renderDeployPanel();
      return;
    }

    const details = event.target.closest("[data-details]");
    if (details) openDeployment(details.dataset.details);
  });

  /* ------------------------------------------------------------------ deploy guard */

  function limitBody() {
    return `
      <div class="allowance">
        <div class="allowance-title"><b>Your rolling allowance</b><span>Other developers are unaffected</span></div>
        ${limitRows()}
      </div>
      <p class="limit-note">A new deployment becomes available when the oldest attempt leaves the window.</p>`;
  }

  function blockingReason(branch) {
    if (!state.session.deploymentsReady) {
      return {
        eyebrow: "NOT CONNECTED",
        title: "Vercel is not connected",
        desc: "The server has no Vercel token, so it cannot start a deployment.",
        icon: "alert",
        body: `<p class="limit-note">Add VERCEL_API_TOKEN and VERCEL_PROJECT_ID to the Vercel project, then redeploy.</p>`,
        actions: [{ label: "Close", primary: true, onClick: closeModal }]
      };
    }

    const duplicate = state.deployments.find(
      (d) => d.branch === branch.name && d.sha && d.sha === branch.sha && d.status === "ready"
    );
    if (duplicate) {
      return {
        eyebrow: "DUPLICATE COMMIT",
        title: "Already deployed",
        desc: "This exact commit is already live on the branch's preview site.",
        icon: "alert",
        body: `
          <div class="deploy-target">
            <span class="icon-badge">${oct("branch")}</span>
            <div><small>TARGET</small><b>${esc(branch.name)}</b><a href="https://${esc(previewHost(branch.name))}" target="_blank" rel="noopener noreferrer">${esc(previewHost(branch.name))}</a></div>
          </div>
          <div class="modal-data">
            <div><span>Commit</span><b>${esc(branch.sha)}</b></div>
            <div><span>Previous deployment</span><b>${esc(duplicate.created)}</b></div>
            <div><span>Status</span><b>Ready</b></div>
          </div>`,
        actions: [{ label: "Close", primary: true, onClick: closeModal }]
      };
    }

    const reached = ["hourly", "daily", "weekly"].find((key) => state.allowance[key].used >= state.allowance[key].limit);
    if (reached) {
      return {
        eyebrow: "LIMIT REACHED",
        title: `${reached[0].toUpperCase() + reached.slice(1)} limit reached`,
        desc: "Your own rolling window is full. It frees up on its own — nothing needs to be reset.",
        icon: "clock",
        body: limitBody(),
        actions: [{ label: "Understood", primary: true, onClick: closeModal }]
      };
    }

    return null;
  }

  /* ------------------------------------------------------------------ deploy flow */

  const STAGES = ["Validating", "Queued", "Building", "Finalising", "Ready"];
  const STAGE_DETAIL = [
    "Checking the branch, the commit and your allowance",
    "Waiting for a build runner at Vercel",
    "Vercel is compiling the branch",
    "Uploading the preview deployment",
    "Deployment complete"
  ];
  const STAGE_PROGRESS = [12, 34, 62, 88, 100];
  const STAGE_ICON = ["shield", "clock", "terminal", "rocket", "check"];
  const STAGE_BY_STATE = { queued: 1, initializing: 2, building: 2, ready: 4 };

  let run = null;

  function stageTrack(current) {
    return `<div class="stage-track">${STAGES.map(
      (stage, index) =>
        `<div class="stage-step ${index < current ? "done" : index === current ? "current" : ""}"><i></i><span>${stage}</span></div>`
    ).join("")}</div>`;
  }

  function progressBlock(stage) {
    return `
      <div class="deploy-status">
        <span class="deploy-status-icon" id="deployIcon">${oct(STAGE_ICON[stage])}</span>
        <div class="deploy-status-text">
          <b id="deployLabel">${STAGES[stage]}</b>
          <small id="deployDetail">${STAGE_DETAIL[stage]}</small>
        </div>
        <span class="deploy-status-pct" id="deployPct">${STAGE_PROGRESS[stage]}%</span>
      </div>
      <div class="deploy-progress"><div class="deploy-progress-fill" id="deployFill" style="width:${STAGE_PROGRESS[stage]}%"></div></div>`;
  }

  function setDeployProgress(stage) {
    const label = $("#deployLabel");
    if (!label) return;
    label.textContent = STAGES[stage];
    $("#deployDetail").textContent = STAGE_DETAIL[stage];
    $("#deployPct").textContent = `${STAGE_PROGRESS[stage]}%`;
    $("#deployFill").style.width = `${STAGE_PROGRESS[stage]}%`;
    $("#deployIcon").innerHTML = oct(STAGE_ICON[stage]);

    const host = $("#stageHost");
    if (host) host.innerHTML = stageTrack(stage);
  }

  function pushLogs(lines) {
    if (!run) return;
    run.logs.push(...lines);
    const log = $("#deployLog");
    if (log) {
      log.textContent = run.logs.join("\n");
      log.scrollTop = log.scrollHeight;
    }
  }

  function reviewDeployment(branch) {
    const blocked = blockingReason(branch);
    if (blocked) {
      openModal(blocked);
      return;
    }

    openModal({
      eyebrow: "DEPLOYMENT",
      title: "Review deployment",
      desc: `Send ${branch.name} to its preview site.`,
      icon: "rocket",
      wide: true,
      body: `
        <div class="deploy-target">
          <span class="icon-badge">${oct("branch")}</span>
          <div><small>DEPLOYMENT TARGET</small><b>${esc(branch.name)}</b><a href="https://${esc(previewHost(branch.name))}" target="_blank" rel="noopener noreferrer">${esc(previewHost(branch.name))}</a></div>
        </div>
        <div class="modal-split">
          <div class="modal-data">
            <div><span>Repository</span><b>BSMS-Web-App / web</b></div>
            <div><span>Branch</span><b>${esc(branch.name)}</b></div>
            <div><span>Commit</span><b>${esc(branch.sha || "latest")}</b></div>
            <div><span>Message</span><b>${esc(branch.message)}</b></div>
            <div><span>Environment</span><b>Preview</b></div>
            <div><span>Requested by</span><b>${esc(state.user.name || state.user.login)}</b></div>
          </div>
          <div class="allowance">
            <div class="allowance-title"><b>Deployment allowance</b><span>Counted for you alone</span></div>
            ${limitRows()}
            <p class="limit-note">One deployment is counted when you confirm, even if the build fails.</p>
          </div>
        </div>`,
      actions: [
        { label: "Cancel", onClick: closeModal },
        { label: `Deploy ${esc(branch.name)} ${oct("rocket")}`, primary: true, onClick: () => startDeployment(branch) }
      ]
    });
  }

  function stopPolling() {
    if (!run) return;
    if (run.poll) window.clearInterval(run.poll);
    run.poll = null;
  }

  async function startDeployment(branch) {
    run = {
      branch,
      deployment: null,
      stage: 0,
      state: "",
      logs: [],
      poll: null,
      startedAt: Date.now()
    };

    openModal({
      eyebrow: "DEPLOYMENT IN PROGRESS",
      title: `Deploying ${branch.name}`,
      desc: "Vercel builds the branch as a preview deployment. Production is never touched.",
      icon: "rocket",
      wide: true,
      dismissible: true,
      body: `
        <div class="deploy-target">
          <span class="icon-badge">${oct("branch")}</span>
          <div><small>DEPLOYING</small><b>${esc(branch.name)}</b><a href="https://${esc(previewHost(branch.name))}" target="_blank" rel="noopener noreferrer">${esc(previewHost(branch.name))}</a></div>
        </div>
        <div class="modal-split">
          <div>
            <div id="deployProgress">${progressBlock(0)}</div>
            <div id="stageHost">${stageTrack(0)}</div>
          </div>
          <div class="split-panel">
            <div class="terminal-head">${oct("terminal")} Build status <span class="pill building">${oct("clock")}Live</span></div>
            <pre class="terminal tall" id="deployLog"></pre>
          </div>
        </div>`,
      actions: [{ label: "Close", onClick: closeModal }]
    });

    pushLogs([`[portal] Asking the server to deploy ${branch.name}`]);

    try {
      const result = await api("/api/portal/deploy", {
        method: "POST",
        body: JSON.stringify({ ref: branch.name, sha: branch.fullSha || undefined })
      });

      if (!run) return;
      run.deployment = result.deployment;
      pushLogs([
        `[vercel] Deployment ${result.deployment.id} accepted`,
        `[vercel] State: ${result.deployment.rawState || "QUEUED"}`,
        `[portal] ${result.remaining} deployment${result.remaining === 1 ? "" : "s"} left this week`
      ]);

      // The allowance moved, so refresh the tiles behind the dialog.
      loadDeployments();
      startPolling();
    } catch (error) {
      if (error.status === 401) {
        sessionExpired();
        return;
      }
      stopPolling();
      run = null;
      openModal({
        eyebrow: "NOT STARTED",
        title: "Deployment did not start",
        desc: error.message,
        icon: "alert",
        body: `
          <div class="result">
            <div class="result-mark bad">${oct("x-circle")}</div>
            <h3>${esc(error.code === "WEEKLY_LIMIT" ? "Weekly allowance is full" : "Vercel refused the request")}</h3>
            <p>${esc(error.message)}</p>
          </div>`,
        actions: [
          { label: "Close", onClick: closeModal },
          { label: `${oct("history")} Deployments`, onClick: () => openDeployments(branch.name) }
        ]
      });
      loadDeployments();
    }
  }

  function startPolling() {
    if (!run || !run.deployment) return;

    run.poll = window.setInterval(async () => {
      if (!run || !run.deployment) return;

      try {
        const data = await api(`/api/portal/deployment?id=${encodeURIComponent(run.deployment.id)}`);
        const deployment = data.deployment;
        if (!deployment) return;

        applyDeploymentState(deployment);
      } catch (error) {
        if (error.status === 401) {
          stopPolling();
          sessionExpired();
        }
        // Any other error is temporary; the next tick tries again.
      }
    }, 3000);
  }

  function applyDeploymentState(deployment) {
    if (!run) return;

    const status = STATUS[deployment.state] ? deployment.state : "building";
    const stage = STAGE_BY_STATE[String(deployment.rawState || "").toLowerCase()] ?? run.stage;

    if (deployment.rawState && deployment.rawState !== run.state) {
      run.state = deployment.rawState;
      pushLogs([`[vercel] State: ${deployment.rawState}`]);
    }

    if (stage !== run.stage) {
      run.stage = stage;
      setDeployProgress(stage);
    }

    if (status === "ready" || status === "failed" || status === "canceled") finishDeployment(deployment, status);
  }

  async function finishDeployment(deployment, status) {
    stopPolling();
    const branchName = deployment.branch || run.branch.name;
    run = null;

    await loadDeployments();

    const record =
      state.deployments.find((d) => d.id === String(deployment.id)) || mapDeploymentRow(deployment);
    const site = previewSite(branchName, record.url);
    const time = seconds(deployment.createdAt, deployment.readyAt);

    if (status === "ready") {
      openModal({
        eyebrow: "DEPLOYMENT COMPLETE",
        title: "Deployment succeeded",
        desc: `${branchName} is live on its preview site.`,
        icon: "check",
        body: `
          <div class="result">
            <div class="result-mark">${oct("check-fill")}</div>
            <h3>Deployment succeeded</h3>
            <p>${esc(branchName)} built${time ? ` in ${time}s` : ""} and uploaded as a preview.</p>
          </div>
          <div class="modal-data">
            <div><span>Branch</span><b>${esc(branchName)}</b></div>
            <div><span>Commit</span><b>${esc(record.sha || "—")}</b></div>
            <div><span>Environment</span><b>Preview</b></div>
            <div><span>Duration</span><b>${time ? `${time}s` : "Ready"}</b></div>
            <div><span>Website</span><b><a class="inline-link" href="${esc(site)}" target="_blank" rel="noopener noreferrer">${esc(site)} ${oct("external")}</a></b></div>
          </div>`,
        actions: [
          { label: "Close", onClick: closeModal },
          { label: `${oct("history")} View history`, onClick: () => openDeployments(branchName) },
          { label: `${oct("external")} Open deployed website`, primary: true, onClick: () => window.open(site, "_blank", "noopener") }
        ]
      });
      toast("Deployment succeeded", `${branchName} is live on its preview site.`);
      return;
    }

    if (status === "failed") {
      openModal({
        eyebrow: "BUILD FAILED",
        title: "Deployment failed",
        desc: `Vercel stopped the build for ${branchName}.`,
        icon: "x-circle",
        body: `
          <div class="result">
            <div class="result-mark bad">${oct("x-circle")}</div>
            <h3>${esc(branchName)} did not build</h3>
            <p>The attempt is kept in your history and used one slot.</p>
          </div>
          <div class="modal-data">
            <div><span>Branch</span><b>${esc(branchName)}</b></div>
            <div><span>Commit</span><b>${esc(record.sha || "—")}</b></div>
            <div><span>Environment</span><b>Preview</b></div>
            <div><span>Status</span><b>Failed</b></div>
          </div>`,
        actions: [
          { label: "Close", onClick: closeModal },
          ...(record.inspectorUrl
            ? [{ label: `${oct("external")} Read the build log`, onClick: () => window.open(record.inspectorUrl, "_blank", "noopener") }]
            : []),
          { label: "Try again", primary: true, onClick: () => reviewDeployment(branchByName(branchName) || { name: branchName, sha: "", message: "" }) }
        ]
      });
      toast("Deployment failed", `${branchName} was recorded as failed.`);
      return;
    }

    openModal({
      eyebrow: "CANCELED",
      title: "Deployment canceled",
      desc: `${branchName} was stopped before it finished.`,
      icon: "stop",
      body: `
        <div class="result">
          <div class="result-mark muted">${oct("stop")}</div>
          <h3>Canceled</h3>
          <p>The attempt is kept in history and still used allowance.</p>
        </div>
        <div class="modal-data">
          <div><span>Branch</span><b>${esc(branchName)}</b></div>
          <div><span>Commit</span><b>${esc(record.sha || "—")}</b></div>
        </div>`,
      actions: [{ label: "Close", primary: true, onClick: closeModal }]
    });
    toast("Deployment canceled", `${branchName} was stopped.`);
  }

  /* ------------------------------------------------------------------ details */

  function deploymentLogs(d) {
    const lines = [
      "[portal] Deployment record read from Vercel",
      `[git] Branch: ${d.branch}`,
      `[git] Commit: ${d.sha || "unknown"}`,
      `[state] ${(STATUS[d.status] || STATUS.canceled).label}`,
      `[created] ${d.created}`,
      `[triggered by] ${d.author || "unknown"}`
    ];
    if (d.duration) lines.push(`[duration] ${d.duration}`);
    if (d.url) lines.push(`[url] ${d.url}`);
    return lines.join("\n");
  }

  function openDeployment(id) {
    const d = state.deployments.find((item) => item.id === String(id));
    if (!d) return;

    openModal({
      eyebrow: "DEPLOYMENT RECORD",
      title: `${d.branch} · ${d.sha || "no commit"}`,
      desc: d.message,
      icon: d.status === "ready" ? "check" : d.status === "failed" ? "x-circle" : "stop",
      wide: true,
      body: `
        <div class="modal-split">
          <div>
            <div class="modal-data">
              <div><span>Status</span><b>${(STATUS[d.status] || STATUS.canceled).label}</b></div>
              <div><span>Branch</span><b>${esc(d.branch)}</b></div>
              <div><span>Commit</span><b>${d.sha ? `<a class="inline-link" href="${commitUrl(d.sha)}" target="_blank" rel="noopener noreferrer">${esc(d.sha)} ${oct("external")}</a>` : "—"}</b></div>
              <div><span>Environment</span><b>${esc(d.env)}</b></div>
              <div><span>Created</span><b>${esc(d.created)}</b></div>
              <div><span>Duration</span><b>${esc(d.duration)}</b></div>
              <div><span>Triggered by</span><b>${esc(d.author || "—")}</b></div>
            </div>
            <p class="limit-note">The build log stays on Vercel, so server logs are never copied into the browser.</p>
          </div>
          <div class="split-panel">
            <div class="terminal-head">${oct("terminal")} Deployment record</div>
            <pre class="terminal tall">${esc(deploymentLogs(d))}</pre>
          </div>
        </div>`,
      actions: [
        { label: `${oct("history")} Back to deployments`, onClick: () => openDeployments(deployView.branch) },
        ...(d.status === "ready" && d.branch
          ? [{ label: `${oct("external")} Open website`, onClick: () => window.open(previewSite(d.branch, d.url), "_blank", "noopener") }]
          : []),
        ...(d.inspectorUrl
          ? [{ label: `${oct("external")} Vercel build`, onClick: () => window.open(d.inspectorUrl, "_blank", "noopener") }]
          : []),
        { label: "Close", primary: true, onClick: closeModal }
      ]
    });
  }

  /* ------------------------------------------------------------------ wiring */

  $$("[data-deployments]").forEach((button) => {
    button.addEventListener("click", () => openDeployments("all"));
  });

  $("#branchGrid").addEventListener("click", (event) => {
    if (event.target.closest("[data-retry]")) {
      state.error = "";
      loadData();
      return;
    }

    const deployButton = event.target.closest("[data-deploy]");
    if (deployButton) {
      const branch = branchByName(deployButton.dataset.deploy);
      if (branch) reviewDeployment(branch);
      return;
    }

    const historyButton = event.target.closest("[data-history]");
    if (historyButton) openDeployments(historyButton.dataset.history);
  });

  $("#branchSearch").addEventListener("input", (event) => {
    state.query = event.target.value;
    renderBranches();
  });

  $("#refreshBranches").addEventListener("click", async () => {
    await loadData();
    toast("Refreshed", "Branches and deployments come from GitHub and Vercel.");
  });

  // Reveal sections as they scroll in, like the main site.
  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in-view");
          revealObserver.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );
  $$(".reveal").forEach((node) => revealObserver.observe(node));

  // Highlight the nav link for the section in view.
  const navLinks = $$(".glass-nav a");
  const sectionObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        navLinks.forEach((link) => link.classList.toggle("active", link.getAttribute("href") === `#${entry.target.id}`));
      });
    },
    { rootMargin: "-45% 0px -50% 0px" }
  );
  $$("main section[id]").forEach((section) => sectionObserver.observe(section));

  /* ------------------------------------------------------------------ boot */

  async function boot() {
    const params = new URLSearchParams(window.location.search);
    const signin = params.get("signin");
    const login = params.get("login") || "";

    if (signin) history.replaceState(null, "", window.location.pathname);

    renderAll();

    try {
      state.session = await api("/api/portal/session");
    } catch {
      state.session = { signedIn: false, configured: false, deploymentsReady: false, user: null };
      showAuth("unreachable");
      return;
    }

    if (state.session.signedIn && state.session.user) {
      state.user = {
        name: state.session.user.name || state.session.user.login,
        login: state.session.user.login || "",
        avatar: state.session.user.avatar || "",
        initials: initialsOf(state.session.user.name, state.session.user.login)
      };
      if (signin === "ok") toast("Signed in with GitHub", "Write access to BSMS-Web-App/web confirmed.");
      await enterPortal();
      return;
    }

    state.user = { name: "", login: "", avatar: "", initials: "?" };
    showAuth(signin || "signedout", login);
    renderAll();
  }

  boot();
})();
