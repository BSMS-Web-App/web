/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Developer Portal prototype.
 * Everything here is local sample data: no Vercel request, no OAuth app and no branch is touched.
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
    user: { name: "Jellyfish Jelly", login: "JellyfishJelly13", handle: "@JellyfishJelly13", initials: "JJ" },
    limits: { hourly: 3, daily: 10, weekly: 25 },
    usage: { hourly: 1, daily: 4, weekly: 12 },
    resets: { hourly: "Frees up 5:20 PM", daily: "Frees up 11:30 PM", weekly: "Frees up Mon 9:00 AM" },
    branches: [
      {
        name: "dev1",
        purpose: "Feature development",
        sha: "a91b2c3",
        message: "Refine account dashboard interactions",
        last: "Today, 4:18 PM",
        host: "dev1.bsms-web.com"
      },
      {
        name: "dev2",
        purpose: "Experimental interface work",
        sha: "b72d91e",
        message: "Improve experimental interface components",
        last: "Yesterday, 8:42 PM",
        host: "dev2.bsms-web.com"
      },
      {
        name: "dev8",
        purpose: "Developer portal",
        sha: "c84a8bc",
        message: "Rebuild the developer portal from scratch",
        last: "Yesterday, 3:05 PM",
        host: "dev8.bsms-web.com"
      }
    ],
    deployments: [
      { id: 8, status: "ready", branch: "dev1", sha: "8f31c2a", message: "Add account dashboard refinements", env: "Preview", created: "Today, 4:18 PM", duration: "42s", author: "Jellyfish Jelly" },
      { id: 7, status: "ready", branch: "dev2", sha: "3bd921e", message: "Update experimental UI components", env: "Preview", created: "Yesterday, 8:42 PM", duration: "38s", author: "Maya Rivera" },
      { id: 6, status: "ready", branch: "dev8", sha: "f04a8bc", message: "Rebuild the developer portal layout", env: "Preview", created: "Yesterday, 3:05 PM", duration: "51s", author: "Jellyfish Jelly" },
      { id: 5, status: "failed", branch: "dev1", sha: "a42bc19", message: "Adjust navigation spacing", env: "Preview", created: "Nov 19, 2:11 PM", duration: "Failed", author: "Jellyfish Jelly" },
      { id: 4, status: "ready", branch: "dev8", sha: "e2b6f11", message: "Initial portal shell", env: "Preview", created: "Nov 18, 4:07 PM", duration: "48s", author: "Jellyfish Jelly" },
      { id: 3, status: "canceled", branch: "dev2", sha: "c91e3d0", message: "Polish game cards", env: "Preview", created: "Nov 18, 11:02 AM", duration: "12s", author: "Aiden Patel" },
      { id: 2, status: "ready", branch: "dev1", sha: "9c20da1", message: "Fix account panel overflow", env: "Preview", created: "Nov 17, 1:52 PM", duration: "44s", author: "Maya Rivera" },
      { id: 1, status: "ready", branch: "dev2", sha: "7a13cc8", message: "Add responsive game grid", env: "Preview", created: "Nov 16, 11:19 AM", duration: "39s", author: "Aiden Patel" }
    ],
    query: "",
    nextId: 9
  };

  const deployView = { status: "all", branch: "all" };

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

  const successRate = () => {
    const finished = state.deployments.filter((d) => d.status === "ready" || d.status === "failed");
    if (!finished.length) return 0;
    return Math.round((finished.filter((d) => d.status === "ready").length / finished.length) * 100);
  };

  const limitRows = () =>
    ["hourly", "daily", "weekly"]
      .map((key) => {
        const used = state.usage[key];
        const max = state.limits[key];
        const pct = Math.min(100, (used / max) * 100);
        const tone = used >= max ? "blocked" : pct >= 80 ? "warning" : "";
        const label = key.charAt(0).toUpperCase() + key.slice(1);
        return `
          <div class="limit">
            <div class="limit-label"><b>${label} limit</b><span>${used} / ${max}</span></div>
            <div class="limit-track"><div class="limit-fill ${tone}" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join("");

  /* ------------------------------------------------------------------ rendering */

  function renderStats() {
    $("#statBranches").textContent = String(state.branches.length).padStart(2, "0");
    $("#statWeekly").innerHTML = `${state.usage.weekly}<small>/${state.limits.weekly}</small>`;
    $("#statSuccess").innerHTML = `${successRate()}<small>%</small>`;
    $("#userButton").textContent = state.user.initials;
  }

  function renderBranches() {
    const grid = $("#branchGrid");
    const query = state.query.trim().toLowerCase();
    const list = state.branches.filter((b) => `${b.name} ${b.purpose}`.toLowerCase().includes(query));

    if (!list.length) {
      grid.innerHTML = `<div class="empty-state">No branch matches “${esc(state.query)}”.</div>`;
      return;
    }

    grid.innerHTML = list
      .map(
        (b) => `
        <article class="branch-card">
          <div class="branch-top">
            <span class="icon-badge">${oct("branch")}</span>
            ${pill("ready")}
          </div>
          <h3>${esc(b.name)}</h3>
          <a class="branch-commit" href="${commitUrl(b.sha)}" target="_blank" rel="noopener noreferrer" title="Open ${esc(b.sha)} on GitHub">
            ${oct("commit")}<code>${esc(b.sha)}</code><span>${esc(b.message)}</span>${oct("external")}
          </a>
          <dl class="branch-meta">
            <div><dt>Last deploy</dt><dd>${esc(b.last)}</dd></div>
            <div><dt>Preview site</dt><dd><a href="https://${esc(b.host)}" target="_blank" rel="noopener noreferrer">${esc(b.host)}</a></dd></div>
          </dl>
          <div class="branch-actions">
            <button class="btn-cinematic small" type="button" data-deploy="${esc(b.name)}">
              Deploy ${oct("rocket")}
            </button>
            <button class="btn sec small" type="button" data-history="${esc(b.name)}">
              ${oct("history")} View history <span class="count">${branchDeployments(b.name)}</span>
            </button>
            <a class="icon-link" href="https://github.com/BSMS-Web-App/web/tree/${encodeURIComponent(b.name)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(b.name)} on GitHub" title="Open ${esc(b.name)} on GitHub">
              ${oct("github")}
            </a>
          </div>
        </article>`
      )
      .join("");
  }

  function limitTile(key) {
    const used = state.usage[key];
    const max = state.limits[key];
    const pct = Math.min(100, (used / max) * 100);
    const tone = used >= max ? "blocked" : pct >= 80 ? "warning" : "";
    const label = key.charAt(0).toUpperCase() + key.slice(1);
    return `
      <div class="limit-tile">
        <div class="limit-tile-top">
          <span>${label}</span>
          <strong>${used}<small>/${max}</small></strong>
        </div>
        <div class="limit-track"><div class="limit-fill ${tone}" style="width:${pct}%"></div></div>
        <span class="limit-reset">${used >= max ? "Window full" : esc(state.resets[key])}</span>
      </div>`;
  }

  function renderLimits() {
    const weeklyTone = state.usage.weekly >= state.limits.weekly ? "failed" : "ready";
    $("#limitsCard").innerHTML = `
      <div class="limit-head">
        <div>
          <b>This developer account</b>
          <span>Rolling windows · separate from every other developer</span>
        </div>
        <span class="pill ${weeklyTone}">${oct("rocket")}${state.usage.weekly} of ${state.limits.weekly} used this week</span>
      </div>
      <div class="limit-grid">
        ${["hourly", "daily", "weekly"].map(limitTile).join("")}
      </div>
      <p class="limit-note">
        An attempt uses allowance even if the build later fails. A slot comes back automatically
        when the oldest attempt leaves the window.
      </p>`;
  }

  function renderAll() {
    renderStats();
    renderBranches();
    renderLimits();
  }

  /* ------------------------------------------------------------------ sign in with GitHub */

  const ACCESS_STEPS = [
    { label: "Opening github.com/login", detail: "Authorising the BSMS Web Developer Portal" },
    { label: "Reading your GitHub account", detail: "Signed in as JellyfishJelly13" },
    { label: "Checking BSMS-Web-App/web", detail: "Reading repository permissions" },
    { label: "Confirming write permission", detail: "Push access is required before any branch is shown" }
  ];

  function accessCheckBody(label, detail, percent) {
    return `
      <div class="deploy-status">
        <span class="deploy-status-icon spin" id="accessIcon">${oct("github")}</span>
        <div class="deploy-status-text">
          <b id="accessLabel">${esc(label)}</b>
          <small id="accessDetail">${esc(detail)}</small>
        </div>
        <span class="deploy-status-pct" id="accessPct">${percent}%</span>
      </div>
      <div class="deploy-progress"><div class="deploy-progress-fill" id="accessFill" style="width:${percent}%"></div></div>
      <div class="access-steps">
        ${ACCESS_STEPS.map((s, i) => `<div class="access-step" data-step="${i}"><i></i><span>${esc(s.label)}</span></div>`).join("")}
      </div>`;
  }

  function startGitHubSignIn() {
    let step = 0;
    let percent = 6;

    openModal({
      eyebrow: "GITHUB AUTHORISATION",
      title: "Checking repository access",
      desc: "Signing you in with GitHub, then confirming you can write to BSMS-Web-App/web.",
      icon: "github",
      dismissible: false,
      body: accessCheckBody("Contacting GitHub", "Starting the prototype OAuth handshake", percent),
      actions: []
    });

    const advance = () => {
      const fill = $("#accessFill");
      if (!fill) return;

      const info = ACCESS_STEPS[step];
      step += 1;
      percent = Math.round((step / ACCESS_STEPS.length) * 100);

      $("#accessLabel").textContent = info.label;
      $("#accessDetail").textContent = info.detail;
      $("#accessPct").textContent = `${percent}%`;
      fill.style.width = `${percent}%`;
      $$(".access-step").forEach((node, index) => node.classList.toggle("done", index < step));

      if (step < ACCESS_STEPS.length) window.setTimeout(advance, 620);
      else window.setTimeout(showAccessGranted, 680);
    };

    window.setTimeout(advance, 420);
  }

  function showAccessGranted() {
    openModal({
      eyebrow: "ACCESS CONFIRMED",
      title: "Write access confirmed",
      desc: "GitHub reports push permission on BSMS-Web-App/web, so the portal can show your branches.",
      icon: "check",
      body: `
        <div class="result">
          <div class="result-mark">${oct("check-fill")}</div>
          <h3>You can deploy</h3>
          <p>Only developers with write access reach the branch list.</p>
        </div>
        <div class="modal-data">
          <div><span>GitHub account</span><b>${esc(state.user.login)}</b></div>
          <div><span>Organisation</span><b>BSMS-Web-App</b></div>
          <div><span>Repository</span><b>BSMS-Web-App / web</b></div>
          <div><span>Permission</span><b>Write · push allowed</b></div>
          <div><span>Session</span><b>Prototype · not persisted</b></div>
        </div>`,
      actions: [{ label: "Enter the portal", primary: true, onClick: enterPortal }]
    });
  }

  function enterPortal() {
    closeModal();
    document.body.classList.add("authed");
    window.scrollTo(0, 0);
    renderAll();
    toast("Signed in as Jellyfish Jelly", "Write access to BSMS-Web-App/web confirmed (sample).");
  }

  $("#githubLogin").addEventListener("click", startGitHubSignIn);

  $("#userButton").addEventListener("click", () => {
    openModal({
      eyebrow: "SIGNED IN",
      title: state.user.name,
      desc: `${state.user.login} · ${state.user.handle}`,
      icon: "person",
      body: `
        <div class="modal-data">
          <div><span>Developer</span><b>${esc(state.user.name)}</b></div>
          <div><span>GitHub account</span><b>${esc(state.user.login)}</b></div>
          <div><span>Organisation</span><b>BSMS-Web-App</b></div>
          <div><span>Repository</span><b>BSMS-Web-App / web</b></div>
          <div><span>Access</span><b>Write · push allowed</b></div>
        </div>
        <p class="limit-note">Prototype session. Nothing is stored, and signing out only returns you to the GitHub button.</p>`,
      actions: [
        { label: "Close", onClick: closeModal },
        { label: `${oct("sign-out")} Sign out`, primary: true, onClick: signOut }
      ]
    });
  });

  function signOut() {
    closeModal();
    document.body.classList.remove("authed");
    window.scrollTo(0, 0);
    toast("Signed out", "Prototype session cleared.");
  }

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
        <div class="deploy-commit"><code>${esc(d.sha)}</code><span>${esc(d.message)}</span></div>
        <div class="deploy-meta">
          <span class="when">${oct("clock")}${esc(d.created)}</span>
          <span>${esc(d.duration)}</span>
          <span>${esc(d.env)}</span>
        </div>
        <button class="row-go" type="button" data-details="${d.id}" aria-label="Deployment details for ${esc(d.branch)}">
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
            : `<div class="empty-state">No deployments match these filters.<br><button type="button" class="btn sec small" data-clear-filters>Clear filters</button></div>`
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
          ? "Every preview build recorded for your account, newest first. Filter by branch or status, then open a build to read its output."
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
    const duplicate = state.deployments.find(
      (d) => d.branch === branch.name && d.sha === branch.sha && d.status === "ready"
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
            <div><small>TARGET</small><b>${esc(branch.name)}</b><a href="https://${esc(branch.host)}" target="_blank" rel="noopener noreferrer">${esc(branch.host)}</a></div>
          </div>
          <div class="modal-data">
            <div><span>Commit</span><b>${esc(branch.sha)}</b></div>
            <div><span>Previous deployment</span><b>${esc(duplicate.created)}</b></div>
            <div><span>Status</span><b>Ready</b></div>
          </div>`,
        actions: [{ label: "Close", primary: true, onClick: closeModal }]
      };
    }

    const reached = ["hourly", "daily", "weekly"].find((key) => state.usage[key] >= state.limits[key]);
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

  const STAGES = ["Validating", "Queued", "Building", "Deploying", "Ready"];
  const STAGE_DETAIL = [
    "Checking the branch assignment and commit",
    "Waiting for a build runner",
    "Compiling the site",
    "Uploading the preview deployment",
    "Deployment complete"
  ];
  const STAGE_PROGRESS = [12, 34, 62, 88, 100];
  const STAGE_ICON = ["shield", "clock", "terminal", "rocket", "check"];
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
          <div><small>DEPLOYMENT TARGET</small><b>${esc(branch.name)}</b><a href="https://${esc(branch.host)}" target="_blank" rel="noopener noreferrer">${esc(branch.host)}</a></div>
        </div>
        <div class="modal-split">
          <div class="modal-data">
            <div><span>Repository</span><b>BSMS-Web-App / web</b></div>
            <div><span>Branch</span><b>${esc(branch.name)}</b></div>
            <div><span>Commit</span><b>${esc(branch.sha)}</b></div>
            <div><span>Message</span><b>${esc(branch.message)}</b></div>
            <div><span>Environment</span><b>Preview</b></div>
            <div><span>Requested by</span><b>${esc(state.user.name)}</b></div>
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

  function startDeployment(branch) {
    // An attempt consumes allowance even if it later fails or is canceled.
    state.usage.hourly += 1;
    state.usage.daily += 1;
    state.usage.weekly += 1;
    renderStats();
    renderLimits();

    run = {
      branch,
      startedAt: Date.now(),
      stage: 0,
      logs: [],
      timer: null,
      finishTimer: null
    };

    openModal({
      eyebrow: "DEPLOYMENT IN PROGRESS",
      title: `Deploying ${branch.name}`,
      desc: "Walking through a sample build. This is a local simulation, not a Vercel run.",
      icon: "rocket",
      wide: true,
      dismissible: false,
      body: `
        <div class="deploy-target">
          <span class="icon-badge">${oct("branch")}</span>
          <div><small>DEPLOYING</small><b>${esc(branch.name)}</b><a href="https://${esc(branch.host)}" target="_blank" rel="noopener noreferrer">${esc(branch.host)}</a></div>
        </div>
        <div class="modal-split">
          <div>
            <div id="deployProgress">${progressBlock(0)}</div>
            <div id="stageHost">${stageTrack(0)}</div>
          </div>
          <div class="split-panel">
            <div class="terminal-head">${oct("terminal")} Build output <span class="pill building">${oct("clock")}Simulated</span></div>
            <pre class="terminal tall" id="deployLog"></pre>
          </div>
        </div>`,
      actions: [
        { label: `${oct("stop")} Cancel preview`, onClick: cancelRun },
        { label: `${oct("alert")} Simulate failure`, onClick: failRun }
      ]
    });

    pushLogs([
      `[portal] Deployment request accepted for ${branch.name}`,
      "[checks] Branch assignment verified (sample)",
      "[checks] Rolling allowance available (sample)"
    ]);

    run.timer = window.setInterval(() => {
      if (!run) return;
      run.stage = Math.min(run.stage + 1, STAGES.length - 1);
      const host = $("#stageHost");
      if (host) host.innerHTML = stageTrack(run.stage);
      setDeployProgress(run.stage);

      if (run.stage === 1) pushLogs([`[git] Resolved commit ${branch.sha}`, "[queue] Waiting for a build runner"]);
      if (run.stage === 2) pushLogs(["[build] Installing dependencies", "[build] Running production build"]);
      if (run.stage === 3) pushLogs(["[output] Uploading preview deployment"]);
      if (run.stage === 4) {
        pushLogs(["[complete] Preview deployment ready"]);
        window.clearInterval(run.timer);
        run.timer = null;
        run.finishTimer = window.setTimeout(() => finishRun("ready"), 800);
      }
    }, 1150);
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

  function stopRunTimers() {
    if (!run) return;
    if (run.timer) window.clearInterval(run.timer);
    if (run.finishTimer) window.clearTimeout(run.finishTimer);
    run.timer = null;
    run.finishTimer = null;
  }

  function recordRun(status) {
    const branch = run.branch;
    const seconds = Math.max(1, Math.round((Date.now() - run.startedAt) / 1000));
    const record = {
      id: state.nextId++,
      status,
      branch: branch.name,
      sha: branch.sha,
      message: branch.message,
      env: "Preview",
      created: "Just now",
      duration: status === "failed" ? "Failed" : `${seconds}s`,
      author: state.user.name
    };
    state.deployments.unshift(record);
    if (status === "ready") branch.last = "Just now";
    run = null;
    renderAll();
    return { record, seconds };
  }

  function finishRun(status) {
    if (!run) return;
    stopRunTimers();
    const { record, seconds } = recordRun(status);
    const branch = branchByName(record.branch);

    if (status === "ready") {
      openModal({
        eyebrow: "DEPLOYMENT COMPLETE",
        title: "Deployment succeeded",
        desc: `${record.branch} is live on its preview site.`,
        icon: "check",
        body: `
          <div class="result">
            <div class="result-mark">${oct("check-fill")}</div>
            <h3>Deployment succeeded</h3>
            <p>${esc(record.branch)} built and uploaded in ${seconds}s.</p>
          </div>
          <div class="modal-data">
            <div><span>Branch</span><b>${esc(record.branch)}</b></div>
            <div><span>Commit</span><b>${esc(record.sha)}</b></div>
            <div><span>Environment</span><b>Preview</b></div>
            <div><span>Duration</span><b>${seconds}s</b></div>
            <div><span>Website</span><b><a class="inline-link" href="https://${esc(branch.host)}" target="_blank" rel="noopener noreferrer">${esc(branch.host)} ${oct("external")}</a></b></div>
          </div>
          <p class="limit-note">Sample deployment. The link points at the branch's preview site.</p>`,
        actions: [
          { label: "Close", onClick: closeModal },
          { label: `${oct("history")} View history`, onClick: () => openDeployments(record.branch) },
          { label: `${oct("external")} Open deployed website`, primary: true, onClick: () => window.open(`https://${branch.host}`, "_blank", "noopener") }
        ]
      });
      toast("Deployment succeeded", `${record.branch} finished in ${seconds}s (sample).`);
      return;
    }

    if (status === "failed") {
      openModal({
        eyebrow: "SIMULATED FAILURE",
        title: "Deployment failed",
        desc: "The sample build stopped with a non-zero exit status.",
        icon: "x-circle",
        body: `
          <div class="result">
            <div class="result-mark bad">${oct("x-circle")}</div>
            <h3>${esc(record.branch)} did not build</h3>
            <p>No real deployment was attempted.</p>
          </div>
          <div class="modal-data">
            <div><span>Branch</span><b>${esc(record.branch)}</b></div>
            <div><span>Commit</span><b>${esc(record.sha)}</b></div>
            <div><span>Elapsed</span><b>${seconds}s</b></div>
            <div><span>Error</span><b>Sample build command exited non-zero</b></div>
          </div>`,
        actions: [
          { label: "Close", onClick: closeModal },
          { label: "Try again", primary: true, onClick: () => reviewDeployment(branchByName(record.branch)) }
        ]
      });
      toast("Deployment failed", `${record.branch} was recorded as failed (sample).`);
    }
  }

  function cancelRun() {
    if (!run) return;
    stopRunTimers();
    const { record, seconds } = recordRun("canceled");
    openModal({
      eyebrow: "CANCELED",
      title: "Deployment canceled",
      desc: "The sample deployment was stopped before it finished.",
      icon: "stop",
      body: `
        <div class="result">
          <div class="result-mark muted">${oct("stop")}</div>
          <h3>Canceled after ${seconds}s</h3>
          <p>The attempt is kept in history and still used allowance.</p>
        </div>
        <div class="modal-data">
          <div><span>Branch</span><b>${esc(record.branch)}</b></div>
          <div><span>Commit</span><b>${esc(record.sha)}</b></div>
        </div>`,
      actions: [{ label: "Close", primary: true, onClick: closeModal }]
    });
    toast("Deployment canceled", "No preview was created (sample).");
  }

  function failRun() {
    if (!run) return;
    pushLogs(["[build] Error: sample compilation failure", "[portal] Deployment marked as failed"]);
    stopRunTimers();
    finishRun("failed");
  }

  /* ------------------------------------------------------------------ details */

  function deploymentLogs(d) {
    const head = [
      `[portal] Deployment record loaded`,
      `[git] Branch: ${d.branch}`,
      `[git] Commit: ${d.sha}`
    ];
    if (d.status === "ready") return head.concat(["[build] Build completed successfully", "[output] Preview deployment ready"]).join("\n");
    if (d.status === "failed") return head.concat(["[build] Compiling application…", "[build] Error: sample compilation failure", "[portal] Deployment marked as failed"]).join("\n");
    return head.concat(["[queue] Waiting for a build runner", "[portal] Deployment canceled by developer"]).join("\n");
  }

  function openDeployment(id) {
    const d = state.deployments.find((item) => item.id === Number(id));
    if (!d) return;
    const branch = branchByName(d.branch);

    openModal({
      eyebrow: "DEPLOYMENT RECORD",
      title: `${d.branch} · ${d.sha}`,
      desc: d.message,
      icon: d.status === "ready" ? "check" : d.status === "failed" ? "x-circle" : "stop",
      wide: true,
      body: `
        <div class="modal-split">
          <div>
            <div class="modal-data">
              <div><span>Status</span><b>${(STATUS[d.status] || STATUS.canceled).label}</b></div>
              <div><span>Branch</span><b>${esc(d.branch)}</b></div>
              <div><span>Commit</span><b><a class="inline-link" href="${commitUrl(d.sha)}" target="_blank" rel="noopener noreferrer">${esc(d.sha)} ${oct("external")}</a></b></div>
              <div><span>Environment</span><b>${esc(d.env)}</b></div>
              <div><span>Created</span><b>${esc(d.created)}</b></div>
              <div><span>Duration</span><b>${esc(d.duration)}</b></div>
              <div><span>Triggered by</span><b>${esc(d.author)}</b></div>
            </div>
            <p class="limit-note">Sample record. Real logs would be fetched from Vercel and stripped of secrets before display.</p>
          </div>
          <div class="split-panel">
            <div class="terminal-head">${oct("terminal")} Build output</div>
            <pre class="terminal tall">${esc(deploymentLogs(d))}</pre>
          </div>
        </div>`,
      actions: [
        { label: `${oct("history")} Back to deployments`, onClick: () => openDeployments(deployView.branch) },
        ...(d.status === "ready" && branch
          ? [{ label: `${oct("external")} Open website`, onClick: () => window.open(`https://${branch.host}`, "_blank", "noopener") }]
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

  $("#refreshBranches").addEventListener("click", () => {
    renderBranches();
    toast("Branches refreshed", "Sample branch data is up to date.");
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

  renderAll();
})();
