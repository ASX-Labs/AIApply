// ── State ────────────────────────────────────────────────────────────────────

const state = {
  job: null,
  settings: null,
  activeTab: 'analyze',
  streaming: false,
  streamBuf: '',
  currentStreamId: null,
  followUpType: 'after_apply'
};

// ── Messaging ────────────────────────────────────────────────────────────────

function sw(type, data = {}) {
  return new Promise(r => chrome.runtime.sendMessage({ type, ...data }, r));
}

// ── Markdown renderer ────────────────────────────────────────────────────────

function md(text) {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^#### (.+)$/gm, '<h3>$1</h3>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/^\|(.+)\|$/gm, (m) => {
      const cells = m.slice(1,-1).split('|').map(c => c.trim());
      if (cells.every(c => /^[-:]+$/.test(c))) return '';
      const tag = cells[0] === cells[0].toUpperCase() && cells.length > 1 ? 'th' : 'td';
      return `<tr>${cells.map(c => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
    })
    .replace(/(<tr>[\s\S]+?<\/tr>)+/g, m => `<table>${m}</table>`)
    .replace(/^---+$/gm, '<hr>')
    .replace(/^\d+\. (.+)$/gm, '<li class="ol-item">$1</li>')
    .replace(/^[-*] (.+)$/gm, '<li>$1</li>')
    .replace(/(<li[^>]*>.*<\/li>\n?)+/g, m => {
      const isOl = m.includes('class="ol-item"');
      const clean = m.replace(/ class="ol-item"/g, '');
      return isOl ? `<ol>${clean}</ol>` : `<ul>${clean}</ul>`;
    })
    .replace(/\n\n+/g, '</p><p>')
    .replace(/^(?!<[hbtuop]|<li|<hr)(.+)$/gm, '$1')
    .replace(/^<\/p><p>$/, '')
    .replace(/(<\/h[23]>|<\/table>|<\/[uo]l>|<\/blockquote>|<hr>)\n<\/p><p>/g, '$1')
    .trim();
}

// ── DOM refs ─────────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);

function outputEl(tab) {
  return $({ analyze: 'analyzeOutput', resume: 'resumeOutput', cover: 'coverOutput', interview: 'interviewOutput', followup: 'followupOutput' }[tab]);
}

// ── Score ring ───────────────────────────────────────────────────────────────

function setScore(score) {
  if (score == null) {
    $('scoreNum').textContent = '—';
    $('scoreArc').style.strokeDashoffset = 100;
    return;
  }
  $('scoreNum').textContent = score;
  const circ = 2 * Math.PI * 15.9;
  const offset = circ - (score / 100) * circ;
  const arc = $('scoreArc');
  arc.style.strokeDasharray = `${circ} ${circ}`;
  arc.style.strokeDashoffset = offset;
  arc.style.stroke = score >= 70 ? '#10b981' : score >= 45 ? '#f59e0b' : '#ef4444';
  $('scoreNum').style.color = arc.style.stroke;
}

// ── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  state.settings = await sw('GET_SETTINGS');

  if (!state.settings.resume) {
    $('noResume').classList.remove('hidden');
  }

  const { job } = await sw('GET_JOB');
  if (job) {
    loadJob(job);
  } else {
    $('noJob').classList.remove('hidden');
  }
}

function loadJob(job) {
  state.job = job;

  $('noJob').classList.add('hidden');
  $('jobCard').classList.remove('hidden');
  $('tabNav').classList.remove('hidden');
  $('main').classList.remove('hidden');

  $('jobTitle').textContent = job.title;
  const meta = [job.company, job.location].filter(Boolean).join(' · ');
  $('jobMeta').textContent = meta;

  document.title = `AIApply — ${job.title}`;
}

// ── Streaming ────────────────────────────────────────────────────────────────

function streamId() {
  return Math.random().toString(36).slice(2);
}

function startStream(tab, label) {
  const el = outputEl(tab);
  state.streaming = true;
  state.streamBuf = '';
  state.activeStreamTab = tab;
  el.innerHTML = '';
  el.classList.add('streaming');
  $('copyBar').classList.add('hidden');

  // Disable button during stream
  const btn = document.querySelector(`#tab-${tab} .btn-primary`);
  if (btn) btn.disabled = true;

  return el;
}

function appendChunk(chunk) {
  state.streamBuf += chunk;
  const el = outputEl(state.activeStreamTab);
  if (el) el.innerHTML = md(state.streamBuf);
}

function endStream() {
  state.streaming = false;
  const el = outputEl(state.activeStreamTab);
  if (el) {
    el.classList.remove('streaming');
    // Extract score from analyze output
    if (state.activeStreamTab === 'analyze') {
      const match = state.streamBuf.match(/Match Score:\s*(\d+)/i);
      if (match) setScore(parseInt(match[1]));
    }
  }
  // Re-enable button
  const btn = document.querySelector(`#tab-${state.activeStreamTab} .btn-primary`);
  if (btn) btn.disabled = false;
  // Show copy bar
  if (state.streamBuf.trim()) $('copyBar').classList.remove('hidden');
}

function showError(tab, msg) {
  const el = outputEl(tab);
  if (el) {
    el.classList.remove('streaming');
    el.innerHTML = `<p style="color:var(--red)">Error: ${msg}</p>`;
  }
  const btn = document.querySelector(`#tab-${tab} .btn-primary`);
  if (btn) btn.disabled = false;
}

// ── AI Actions ───────────────────────────────────────────────────────────────

async function runAction(type, extra = {}) {
  if (state.streaming) return;
  if (!state.job) return;
  if (!checkKey()) return;

  const sid = streamId();
  state.currentStreamId = sid;

  startStream(state.activeTab);
  await sw(type, { job: state.job, streamId: sid, ...extra });
}

function checkKey() {
  const s = state.settings;
  const model = s.defaultModel;
  const hasKey = (model.startsWith('gpt') || model.startsWith('o') ? s.openaiKey :
                  model.startsWith('claude') ? s.anthropicKey : s.geminiKey);
  if (!hasKey) {
    const tab = state.activeTab;
    const el = outputEl(tab);
    if (el) el.innerHTML = `<p style="color:var(--yellow)">No API key set. <a href="#" id="openSettingsLink" style="color:var(--yellow)">Open Settings</a> to add your key.</p>`;
    document.querySelector('#openSettingsLink')?.addEventListener('click', e => {
      e.preventDefault();
      chrome.runtime.openOptionsPage();
    });
    return false;
  }
  return true;
}

// ── Tab switching ─────────────────────────────────────────────────────────────

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === `tab-${tab}`));
  // Show copy bar only if current tab has content
  const el = outputEl(tab);
  const hasContent = el && el.textContent.trim().length > 0;
  $('copyBar').classList.toggle('hidden', !hasContent);
}

// ── Tracker ──────────────────────────────────────────────────────────────────

async function renderTracker() {
  const apps = await sw('GET_APPS');
  const list = $('trackerList');
  const stats = $('trackerStats');

  // Stats
  const counts = { total: apps.length, interview: 0, offer: 0 };
  apps.forEach(a => {
    if (a.status === 'interview') counts.interview++;
    if (a.status === 'offer') counts.offer++;
  });
  stats.innerHTML = `
    <div class="stat-card">
      <div class="stat-num">${counts.total}</div>
      <div class="stat-label">Applied</div>
    </div>
    <div class="stat-card yellow">
      <div class="stat-num">${counts.interview}</div>
      <div class="stat-label">Interviews</div>
    </div>
    <div class="stat-card green">
      <div class="stat-num">${counts.offer}</div>
      <div class="stat-label">Offers</div>
    </div>`;

  if (!apps.length) {
    list.innerHTML = '<div class="tracker-empty">No applications tracked yet.<br>Click "Save Current Job" to add one.</div>';
    return;
  }

  list.innerHTML = apps.map(app => `
    <div class="app-card" data-id="${app.id}">
      <div class="app-card-header">
        <div>
          <div class="app-card-title">${esc(app.title)}</div>
          <div class="app-card-company">${esc(app.company || '')}${app.location ? ' · ' + esc(app.location) : ''}</div>
        </div>
        ${app.score != null ? `<div class="app-score-badge">${app.score}%</div>` : ''}
      </div>
      <div class="app-card-meta">
        <span class="status-badge ${app.status}">${app.status}</span>
        <span class="app-date">${formatDate(app.date)}</span>
        ${app.salary ? `<span class="app-date">${esc(app.salary)}</span>` : ''}
      </div>
      <div class="app-actions">
        ${['saved','applied','interview','offer','rejected'].map(s =>
          s !== app.status ? `<button class="app-action-btn" data-id="${app.id}" data-status="${s}">→ ${s}</button>` : ''
        ).join('')}
        <button class="app-action-btn danger" data-delete="${app.id}">Remove</button>
      </div>
    </div>`).join('');

  // Bind tracker actions
  list.querySelectorAll('.app-action-btn[data-status]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      await sw('UPDATE_APP_STATUS', { id: btn.dataset.id, status: btn.dataset.status });
      renderTracker();
    });
  });
  list.querySelectorAll('.app-action-btn[data-delete]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      await sw('DELETE_APP', { id: btn.dataset.delete });
      renderTracker();
    });
  });
  list.querySelectorAll('.app-card').forEach(card => {
    card.addEventListener('click', () => {
      const app = apps.find(a => a.id === card.dataset.id);
      if (app?.url) chrome.tabs.create({ url: app.url });
    });
  });
}

async function saveCurrentJob() {
  if (!state.job) return;
  const scoreMatch = $('analyzeOutput')?.textContent?.match(/(\d+)\/100/);
  const score = scoreMatch ? parseInt(scoreMatch[1]) : null;
  const app = {
    id: Date.now().toString(),
    url: state.job.url,
    title: state.job.title,
    company: state.job.company || '',
    location: state.job.location || '',
    salary: state.job.salary || '',
    status: 'saved',
    date: new Date().toISOString(),
    score
  };
  await sw('SAVE_APP', { app });
  const btn = $('btnTrackCurrent');
  btn.textContent = 'Saved!';
  setTimeout(() => { btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Save Current Job`; }, 1500);
  renderTracker();
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch (_) { return ''; }
}

// ── Copy / Export ─────────────────────────────────────────────────────────────

function copyOutput() {
  const el = outputEl(state.activeTab);
  if (!el) return;
  navigator.clipboard.writeText(state.streamBuf || el.innerText).then(() => {
    $('btnCopy').textContent = 'Copied!';
    setTimeout(() => { $('btnCopy').innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`; }, 1500);
  });
}

function exportOutput() {
  const text = state.streamBuf || outputEl(state.activeTab)?.innerText || '';
  if (!text.trim()) return;
  const job = state.job;
  const header = job ? `# AIApply Export — ${state.activeTab}\n\nJob: ${job.title}${job.company ? ' at ' + job.company : ''}\nURL: ${job.url}\nDate: ${new Date().toLocaleDateString()}\n\n---\n\n` : '';
  const blob = new Blob([header + text], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `aiapply-${state.activeTab}-${Date.now()}.txt`;
  a.click();
}

// ── Event listeners ───────────────────────────────────────────────────────────

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    switchTab(btn.dataset.tab);
    if (btn.dataset.tab === 'tracker') renderTracker();
  });
});

$('btnSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('btnGoSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());

$('btnScore').addEventListener('click', () => runAction('SCORE_RESUME'));
$('btnSalary').addEventListener('click', () => runAction('SALARY_INSIGHT'));
$('btnTailor').addEventListener('click', () => runAction('TAILOR_RESUME'));
$('btnCover').addEventListener('click', () => runAction('COVER_LETTER'));
$('btnInterview').addEventListener('click', () => runAction('INTERVIEW_PREP'));
$('btnFollowUp').addEventListener('click', () => runAction('FOLLOW_UP', { followUpType: state.followUpType }));
$('btnTrackCurrent').addEventListener('click', saveCurrentJob);
$('btnCopy').addEventListener('click', copyOutput);
$('btnExport').addEventListener('click', exportOutput);

document.querySelectorAll('.followup-type-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.followup-type-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.followUpType = btn.dataset.type;
  });
});

// ── Incoming messages ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.streamId && msg.streamId !== state.currentStreamId) return;

  switch (msg.type) {
    case 'AI_CHUNK':
      appendChunk(msg.chunk);
      break;
    case 'AI_DONE':
      endStream();
      break;
    case 'AI_ERROR':
      showError(state.activeStreamTab, msg.error);
      state.streaming = false;
      break;
    case 'JOB_DETECTED':
      if (!state.job) loadJob(msg.job);
      break;
  }
});

// ── Bootstrap ─────────────────────────────────────────────────────────────────

init();
