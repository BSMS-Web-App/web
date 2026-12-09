/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */
(function () {
  'use strict';

  const SESSION_KEY = 'bsms_auth_session';
  const SESSION_ID_KEY = 'session_id';
  const STATUS_LABELS = {
    open: 'Open',
    under_review: 'Under review',
    planned: 'Planned',
    in_progress: 'In progress',
    resolved: 'Resolved',
    declined: 'Declined',
    duplicate: 'Duplicate'
  };
  const CLOSED_STATUSES = new Set(['declined', 'duplicate']);
  const params = new URLSearchParams(location.search);
  const initialType = ['bug', 'feature'].includes(params.get('type')) ? params.get('type') : null;
  const chooser = document.getElementById('contactTypeChooser');
  const authCard = document.getElementById('contactAuthCard');
  const formCard = document.getElementById('contactFormCard');
  const successCard = document.getElementById('contactSuccessCard');
  const reportsCard = document.getElementById('myReportsCard');
  const form = document.getElementById('contactForm');
  const typeInput = document.getElementById('contactType');
  const titleInput = document.getElementById('contactTitle');
  const descriptionInput = document.getElementById('contactDescription');
  const stepsInput = document.getElementById('contactSteps');
  const pageInput = document.getElementById('contactPage');
  const submitButton = document.getElementById('contactSubmit');
  const message = document.getElementById('contactMessage');
  const reportList = document.getElementById('myReportsList');
  let activeType = null;
  let myReports = [];
  let openReportId = '';

  function readSession() {
    try {
      const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!session || !session.loggedIn || !localStorage.getItem(SESSION_ID_KEY)) return null;
      return session;
    } catch (_) { return null; }
  }

  function sessionHeaders(json) {
    const headers = { 'X-Session-ID': localStorage.getItem(SESSION_ID_KEY) || '' };
    if (json) headers['Content-Type'] = 'application/json';
    return headers;
  }

  function setNotice(element, text, kind = 'error') {
    if (!element) return;
    element.textContent = text;
    element.className = 'contact-message ' + kind;
    element.hidden = false;
  }
  function clearNotice(element) {
    if (!element) return;
    element.hidden = true;
    element.textContent = '';
    element.className = 'contact-message';
  }

  function setType(type) {
    activeType = type;
    chooser.hidden = false;
    document.querySelectorAll('#contactTypeChooser .contact-type').forEach(button => {
      const selected = button.dataset.type === type;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    authCard.hidden = true;
    formCard.hidden = true;
    successCard.hidden = true;

    const session = readSession();
    if (!session) {
      authCard.hidden = false;
      return;
    }
    showSignedIn(session);
    formCard.hidden = false;
    setReportType(type);
  }

  function setReportType(type) {
    activeType = type === 'feature' ? 'feature' : 'bug';
    typeInput.value = activeType;
    const feature = activeType === 'feature';
    document.getElementById('contactDescriptionLabel').textContent = feature ? 'What would you like to see?' : 'What happened?';
    descriptionInput.placeholder = feature
      ? 'Describe the idea, how it should work, and why it would be useful.'
      : 'Describe what happened and what you expected to happen.';
    document.getElementById('contactDescriptionHint').textContent = feature
      ? 'Explain the problem this idea would solve or how it would improve BSMS Web.'
      : 'Include the steps that led to the problem, if you know them.';
    document.getElementById('contactStepsLabel').innerHTML = feature ? 'Example or suggested behavior <span>Optional</span>' : 'Steps to reproduce <span>Optional</span>';
    document.getElementById('contactPageField').style.display = feature ? 'none' : '';
    submitButton.textContent = feature ? 'Submit feature request' : 'Submit bug report';
    stepsInput.placeholder = feature ? 'How do you imagine this feature working?' : '1. Open the page\n2. Try the action\n3. Describe what happened';
  }

  function showSignedIn(session) {
    document.getElementById('contactDisplayName').textContent = session.displayName || session.username || 'BSMS Web user';
    document.getElementById('contactUsername').textContent = '@' + (session.username || 'unknown');
    const avatar = document.getElementById('contactAvatar');
    if (session.pfp) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = session.pfp;
      avatar.replaceChildren(img);
    } else {
      avatar.textContent = (session.displayName || session.username || 'B').charAt(0).toUpperCase();
    }
  }

  function formatTime(value) {
    const time = Number(value || 0);
    if (!time) return '';
    return new Date(time).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  async function submitReport(event) {
    event.preventDefault();
    clearNotice(message);
    if (!readSession()) {
      formCard.hidden = true;
      authCard.hidden = false;
      return;
    }
    const payload = {
      type: activeType,
      title: titleInput.value.trim(),
      category: document.getElementById('contactCategory').value,
      description: descriptionInput.value.trim(),
      page: activeType === 'bug' ? pageInput.value.trim() : '',
      steps: stepsInput.value.trim()
    };
    if (payload.title.length < 4 || payload.description.length < 10) {
      setNotice(message, payload.title.length < 4 ? 'Please enter a title with at least 4 characters.' : 'Please add a little more detail (at least 10 characters).');
      return;
    }
    submitButton.disabled = true;
    submitButton.textContent = 'Submitting…';
    try {
      const response = await fetch('/api/reports', {
        method: 'POST',
        headers: sessionHeaders(true),
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your submission could not be saved. Please try again.');
      formCard.hidden = true;
      successCard.hidden = false;
      document.getElementById('contactReference').textContent = data.reportId || 'Saved';
      form.reset();
      document.getElementById('contactCharCount').textContent = '0 / 5000';
      loadReports();
    } catch (error) {
      setNotice(message, error.message || 'Your submission could not be saved. Please try again.');
    } finally {
      submitButton.disabled = false;
      setReportType(activeType);
    }
  }

  async function loadReports() {
    if (!readSession() || !reportsCard) return;
    reportsCard.hidden = false;
    clearNotice(document.getElementById('myReportsMessage'));
    if (!myReports.length) {
      reportList.replaceChildren(createEmpty('Loading your submissions…'));
    }
    try {
      const response = await fetch('/api/reports', { headers: sessionHeaders(false), cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your reports could not be loaded.');
      myReports = Array.isArray(data.reports) ? data.reports : [];
      renderReports();
    } catch (error) {
      if (!myReports.length) {
        reportList.replaceChildren(createEmpty('Your reports could not be loaded. Please try again.'));
      }
      setNotice(document.getElementById('myReportsMessage'), error.message);
    }
  }

  function createEmpty(text) {
    const empty = document.createElement('p');
    empty.className = 'contact-reports-empty';
    empty.textContent = text;
    return empty;
  }

  function messageRow(item) {
    const row = document.createElement('article');
    row.className = 'contact-report-message ' + (item.sender === 'staff' ? 'from-staff' : 'from-reporter');
    const head = document.createElement('div');
    head.className = 'contact-report-message-meta';
    const who = document.createElement('strong');
    who.textContent = item.sender === 'staff' ? (item.senderName || 'BSMS Web team') : 'You';
    head.appendChild(who);
    const time = formatTime(item.createdAt);
    if (time) {
      const stamp = document.createElement('time');
      stamp.dateTime = new Date(Number(item.createdAt)).toISOString();
      stamp.textContent = time;
      head.appendChild(stamp);
    }
    const body = document.createElement('p');
    body.textContent = item.body || '';
    row.append(head, body);
    return row;
  }

  function replyForm(report) {
    const closed = CLOSED_STATUSES.has(report.status);
    if (closed) {
      const note = document.createElement('p');
      note.className = 'contact-report-note';
      note.textContent = 'The BSMS Web team closed this submission. You cannot add new messages.';
      return note;
    }
    const wrapper = document.createElement('form');
    wrapper.className = 'contact-report-reply';
    const label = document.createElement('label');
    label.className = 'sr-only';
    label.textContent = 'Write a message';
    const input = document.createElement('textarea');
    input.rows = 3;
    input.maxLength = 2000;
    input.required = true;
    input.placeholder = 'Write a message to the BSMS Web team…';
    label.appendChild(input);
    const actions = document.createElement('div');
    actions.className = 'contact-report-reply-actions';
    const status = document.createElement('span');
    status.className = 'contact-report-reply-status';
    const send = document.createElement('button');
    send.type = 'submit';
    send.className = 'contact-primary contact-report-send';
    send.textContent = 'Send message';
    actions.append(status, send);
    wrapper.append(label, actions);
    wrapper.addEventListener('submit', async event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      status.textContent = 'Sending…';
      try {
        const response = await fetch('/api/reports', {
          method: 'POST',
          headers: sessionHeaders(true),
          body: JSON.stringify({ action: 'reply', reportId: report.id, message: text })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Your message could not be sent.');
        status.textContent = '';
        openReportId = report.id;
        await loadReports();
      } catch (error) {
        status.textContent = error.message;
        send.disabled = false;
      }
    });
    return wrapper;
  }

  function renderReports() {
    reportList.replaceChildren();
    if (!myReports.length) {
      reportList.replaceChildren(createEmpty('You have not sent a bug report or feature request yet.'));
      return;
    }
    myReports.forEach(report => {
      const card = document.createElement('article');
      card.className = 'contact-report';
      const open = report.id === openReportId;
      if (open) card.classList.add('open');

      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'contact-report-head';
      head.setAttribute('aria-expanded', String(open));

      const type = document.createElement('span');
      type.className = 'contact-report-type ' + (report.type === 'feature' ? 'is-feature' : 'is-bug');
      type.textContent = report.type === 'feature' ? 'Feature request' : 'Bug report';

      const title = document.createElement('strong');
      title.textContent = report.title || 'Untitled submission';

      const status = document.createElement('span');
      status.className = 'contact-report-status';
      status.dataset.status = report.status || 'open';
      status.textContent = STATUS_LABELS[report.status] || 'Open';

      const meta = document.createElement('span');
      meta.className = 'contact-report-meta';
      const replies = (report.messages || []).length;
      meta.textContent = formatTime(report.lastMessageAt || report.createdAt) +
        ' · ' + (replies === 1 ? '1 message' : replies + ' messages');

      head.append(type, title, status, meta);
      head.addEventListener('click', () => {
        openReportId = open ? '' : report.id;
        renderReports();
      });
      card.appendChild(head);

      if (!open) {
        reportList.appendChild(card);
        return;
      }

      const body = document.createElement('div');
      body.className = 'contact-report-body';
      const description = document.createElement('p');
      description.className = 'contact-report-description';
      description.textContent = report.description || '';
      body.appendChild(description);
      if (report.steps) {
        const steps = document.createElement('pre');
        steps.className = 'contact-report-steps';
        steps.textContent = report.steps;
        body.appendChild(steps);
      }
      const thread = document.createElement('div');
      thread.className = 'contact-report-thread';
      const messages = report.messages || [];
      if (!messages.length) {
        thread.appendChild(createEmpty('No messages yet. Add one below.'));
      } else {
        messages.forEach(item => thread.appendChild(messageRow(item)));
      }
      body.appendChild(thread);
      body.appendChild(replyForm(report));
      card.appendChild(body);
      reportList.appendChild(card);
    });
  }

  document.querySelectorAll('#contactTypeChooser .contact-type').forEach(button => {
    button.addEventListener('click', () => setType(button.dataset.type));
  });
  document.getElementById('contactDescription').addEventListener('input', () => {
    document.getElementById('contactCharCount').textContent = descriptionInput.value.length + ' / 5000';
  });
  form.addEventListener('submit', submitReport);
  document.getElementById('contactAnother').addEventListener('click', () => {
    successCard.hidden = true;
    formCard.hidden = false;
    clearNotice(message);
    titleInput.focus();
  });
  document.getElementById('contactViewReports').addEventListener('click', () => {
    successCard.hidden = true;
    reportsCard.hidden = false;
    activeType = null;
    chooser.hidden = true;
    formCard.hidden = true;
    openReportId = myReports[0]?.id || '';
    renderReports();
    reportsCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('myReportsRefresh').addEventListener('click', loadReports);

  if (initialType) setType(initialType);
  else {
    chooser.hidden = false;
    authCard.hidden = true;
    formCard.hidden = true;
    successCard.hidden = true;
  }

  if (readSession()) {
    loadReports();
    window.addEventListener('focus', loadReports);
  }
})();
