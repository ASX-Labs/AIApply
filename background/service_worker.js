// ── Storage helpers ──────────────────────────────────────────────────────────

async function getSettings() {
  const d = await chrome.storage.local.get([
    'openaiKey','anthropicKey','geminiKey','defaultModel','resume','maxChars'
  ]);
  return {
    openaiKey: d.openaiKey || '',
    anthropicKey: d.anthropicKey || '',
    geminiKey: d.geminiKey || '',
    defaultModel: d.defaultModel || 'gpt-4o-mini',
    resume: d.resume || '',
    maxChars: parseInt(d.maxChars || '6000')
  };
}

async function saveSettings(s) {
  await chrome.storage.local.set(s);
}

// ── Application tracker ──────────────────────────────────────────────────────

const APPS_KEY = 'aiapply_apps';

async function getApps() {
  const d = await chrome.storage.local.get(APPS_KEY);
  return d[APPS_KEY] || [];
}

async function saveApp(app) {
  const apps = await getApps();
  const idx = apps.findIndex(a => a.id === app.id);
  if (idx >= 0) apps[idx] = app;
  else apps.unshift(app);
  await chrome.storage.local.set({ [APPS_KEY]: apps });
  return app;
}

async function deleteApp(id) {
  const apps = await getApps();
  await chrome.storage.local.set({ [APPS_KEY]: apps.filter(a => a.id !== id) });
}

async function updateAppStatus(id, status) {
  const apps = await getApps();
  const app = apps.find(a => a.id === id);
  if (app) {
    app.status = status;
    await chrome.storage.local.set({ [APPS_KEY]: apps });
  }
}

// ── Streaming helpers ────────────────────────────────────────────────────────

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function provider(model) {
  if (model.startsWith('gpt') || model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4')) return 'openai';
  if (model.startsWith('claude')) return 'anthropic';
  if (model.startsWith('gemini')) return 'gemini';
  return 'openai';
}

async function callAI(settings, systemPrompt, userPrompt, streamId) {
  const model = settings.defaultModel;
  const prov = provider(model);

  if (prov === 'openai') {
    await streamOpenAI(settings.openaiKey, model, systemPrompt, userPrompt, streamId);
  } else if (prov === 'anthropic') {
    await streamAnthropic(settings.anthropicKey, model, systemPrompt, userPrompt, streamId);
  } else {
    await streamGemini(settings.geminiKey, model, systemPrompt, userPrompt, streamId);
  }
}

async function streamOpenAI(key, model, system, user, streamId) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    })
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    broadcast({ type: 'AI_ERROR', streamId, error: e.error?.message || `HTTP ${r.status}` });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const d = line.slice(6).trim();
      if (d === '[DONE]') { broadcast({ type: 'AI_DONE', streamId }); return; }
      try {
        const j = JSON.parse(d);
        const chunk = j.choices?.[0]?.delta?.content;
        if (chunk) broadcast({ type: 'AI_CHUNK', streamId, chunk });
      } catch (_) {}
    }
  }
  broadcast({ type: 'AI_DONE', streamId });
}

async function streamAnthropic(key, model, system, user, streamId) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      stream: true,
      system,
      messages: [{ role: 'user', content: user }]
    })
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    broadcast({ type: 'AI_ERROR', streamId, error: e.error?.message || `HTTP ${r.status}` });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      try {
        const j = JSON.parse(line.slice(6));
        if (j.type === 'content_block_delta') {
          const chunk = j.delta?.text;
          if (chunk) broadcast({ type: 'AI_CHUNK', streamId, chunk });
        } else if (j.type === 'message_stop') {
          broadcast({ type: 'AI_DONE', streamId });
          return;
        }
      } catch (_) {}
    }
  }
  broadcast({ type: 'AI_DONE', streamId });
}

async function streamGemini(key, model, system, user, streamId) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${key}&alt=sse`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }]
    })
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    broadcast({ type: 'AI_ERROR', streamId, error: e.error?.message || `HTTP ${r.status}` });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      try {
        const j = JSON.parse(line.slice(6));
        const chunk = j.candidates?.[0]?.content?.parts?.[0]?.text;
        if (chunk) broadcast({ type: 'AI_CHUNK', streamId, chunk });
      } catch (_) {}
    }
  }
  broadcast({ type: 'AI_DONE', streamId });
}

// ── AI feature prompts ───────────────────────────────────────────────────────

function jobSummary(job) {
  return `Title: ${job.title}
Company: ${job.company || 'Not specified'}
Location: ${job.location || 'Not specified'}
Salary: ${job.salary || 'Not specified'}

Job Description:
${job.description || '(No description extracted)'}`;
}

async function runScoreResume(settings, job, streamId) {
  const resume = settings.resume;
  if (!resume) {
    broadcast({ type: 'AI_ERROR', streamId, error: 'No resume saved. Please add your resume in Settings.' });
    return;
  }
  const system = `You are an expert ATS analyst and career coach. Score resumes honestly and helpfully.`;
  const user = `Analyze how well this resume matches the job posting. Be specific and actionable.

=== JOB POSTING ===
${jobSummary(job)}

=== CANDIDATE RESUME ===
${resume.slice(0, settings.maxChars)}

Provide your analysis in this exact format:

## Match Score: [0-100]/100

**Verdict:** [one sentence overall assessment]

### Strengths (What's Working)
- [specific strength with example from resume]
- [specific strength]
- [specific strength]

### Gaps to Address
- [specific gap — keyword or experience missing]
- [specific gap]
- [specific gap]

### Keywords Present
[comma-separated list of matching keywords]

### Keywords Missing
[comma-separated list of important keywords from the job not in the resume]

### Top 3 Action Items
1. [most impactful change to make]
2. [second change]
3. [third change]`;

  await callAI(settings, system, user, streamId);
}

async function runTailorResume(settings, job, streamId) {
  const resume = settings.resume;
  if (!resume) {
    broadcast({ type: 'AI_ERROR', streamId, error: 'No resume saved. Please add your resume in Settings.' });
    return;
  }
  const system = `You are an expert resume writer. Rewrite resumes to pass ATS and impress hiring managers, while staying 100% truthful to the candidate's real experience.`;
  const user = `Tailor this resume for the job below. Rules:
- Keep all experiences, dates, and companies EXACTLY as they are
- Rewrite bullet points to use keywords from the job description
- Add metrics where the original has vague descriptions
- Prioritize experiences most relevant to this role
- Mirror the language and terminology used in the job posting
- Do NOT add skills or experiences the candidate doesn't have

=== TARGET JOB ===
${jobSummary(job)}

=== ORIGINAL RESUME ===
${resume.slice(0, settings.maxChars)}

Output the complete tailored resume, ready to copy-paste.`;

  await callAI(settings, system, user, streamId);
}

async function runCoverLetter(settings, job, streamId) {
  const resume = settings.resume;
  const system = `You are an expert cover letter writer known for writing letters that actually get read.`;
  const user = `Write a compelling, personalized cover letter for this application.

=== JOB ===
${jobSummary(job)}

${resume ? `=== CANDIDATE BACKGROUND ===\n${resume.slice(0, 3000)}` : ''}

Requirements:
- 3 paragraphs, under 300 words total
- Paragraph 1: Hook + why this specific company/role excites you (be specific, not generic)
- Paragraph 2: Your strongest 2 relevant achievements with impact/metrics
- Paragraph 3: Brief forward-looking close — what you'll contribute, call to action
- NO clichés ("I am writing to apply", "team player", "passion for excellence")
- Match the company's apparent culture/tone
- Use [YOUR NAME] as a placeholder

Output only the cover letter text.`;

  await callAI(settings, system, user, streamId);
}

async function runInterviewPrep(settings, job, streamId) {
  const resume = settings.resume;
  const system = `You are an expert interview coach who has helped thousands of candidates land offers at top companies.`;
  const user = `Generate targeted interview prep for this specific role and candidate.

=== JOB ===
${jobSummary(job)}

${resume ? `=== CANDIDATE BACKGROUND ===\n${resume.slice(0, 2500)}` : ''}

Create 12 interview questions in this format:

## Behavioral Questions (5)
**Q1: [question]**
> **Framework:** [STAR structure — what to cover based on candidate's background]

[repeat for Q2-Q5]

## Technical / Role-Specific Questions (4)
**Q6: [question]**
> **What they're testing:** [explanation]
> **Strong answer covers:** [key points]

[repeat for Q7-Q9]

## Company & Culture Fit Questions (3)
**Q10: [question]**
> **What they want to hear:** [guidance]

[repeat for Q11-Q12]

## The Question They'll Definitely Ask
**"Why do you want to work at ${job.company || 'this company'}?"**
> **Personalized answer framework:** [specific to this role/company]`;

  await callAI(settings, system, user, streamId);
}

async function runFollowUp(settings, job, followUpType, streamId) {
  const resume = settings.resume;
  const system = `You are an expert at professional follow-up communications that keep candidates top of mind.`;

  const templates = {
    after_apply: `Write a brief, confident follow-up email to send 5-7 days after submitting an application.`,
    after_interview: `Write a thank-you / follow-up email to send within 24 hours of an interview.`,
    no_response: `Write a polite follow-up email after 2 weeks of no response to an application.`,
    offer_negotiation: `Write an email to initiate a salary negotiation after receiving an offer.`
  };

  const user = `${templates[followUpType] || templates.after_apply}

=== JOB ===
Title: ${job.title}
Company: ${job.company || 'the company'}
${job.salary ? `Salary: ${job.salary}` : ''}

${resume ? `=== CANDIDATE CONTEXT ===\n${resume.slice(0, 1500)}` : ''}

Requirements:
- Professional but human tone
- Short (under 150 words)
- Specific to this role — mention the title and company
- Use [YOUR NAME] and [INTERVIEWER NAME] as placeholders
- Include a clear subject line

Output the complete email with Subject line.`;

  await callAI(settings, system, user, streamId);
}

async function runSalaryInsight(settings, job, streamId) {
  const system = `You are a compensation expert with deep knowledge of tech and professional job markets.`;
  const user = `Provide a salary analysis for this position.

=== JOB ===
Title: ${job.title}
Company: ${job.company || 'Unknown company'}
Location: ${job.location || 'Not specified'}
Posted salary: ${job.salary || 'Not posted'}

Provide:

## Market Rate Analysis

**Estimated Range:** $[low]k – $[high]k base salary
**Midpoint:** $[mid]k

### Why This Range
[2-3 sentences explaining the factors]

### Compensation Breakdown
| Component | Typical Range |
|-----------|--------------|
| Base Salary | $Xk – $Xk |
| Annual Bonus | X% – X% |
| Equity/RSUs | $Xk – $Xk/yr |
| Total Comp | $Xk – $Xk |

### Negotiation Tips
1. [specific tip for this role/company]
2. [tip]
3. [tip]

### What to Say When Asked "What Are Your Salary Expectations?"
> "[suggested response]"

*Note: Ranges are estimates based on market data. Actual compensation varies.*`;

  await callAI(settings, system, user, streamId);
}

// ── Message router ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const settings = await getSettings();

    switch (msg.type) {
      case 'GET_SETTINGS':
        sendResponse(settings);
        break;

      case 'SAVE_SETTINGS':
        await saveSettings(msg.settings);
        sendResponse({ ok: true });
        break;

      case 'JOB_DETECTED':
        // Cache detected job keyed by tab
        if (sender.tab?.id) {
          await chrome.storage.local.set({ [`aiapply_job_${sender.tab.id}`]: msg.job });
        }
        sendResponse({ ok: true });
        break;

      case 'GET_JOB': {
        // Get job for current active tab, or try to extract via content script
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tabId = tabs[0]?.id;
        if (!tabId) { sendResponse({ job: null }); break; }
        const cached = await chrome.storage.local.get(`aiapply_job_${tabId}`);
        if (cached[`aiapply_job_${tabId}`]) {
          sendResponse({ job: cached[`aiapply_job_${tabId}`] });
        } else {
          // Try on-demand extraction
          try {
            const result = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_JOB' });
            if (result?.job) {
              await chrome.storage.local.set({ [`aiapply_job_${tabId}`]: result.job });
            }
            sendResponse({ job: result?.job || null });
          } catch (_) {
            sendResponse({ job: null });
          }
        }
        break;
      }

      case 'SCORE_RESUME':
        runScoreResume(settings, msg.job, msg.streamId);
        sendResponse({ ok: true });
        break;

      case 'TAILOR_RESUME':
        runTailorResume(settings, msg.job, msg.streamId);
        sendResponse({ ok: true });
        break;

      case 'COVER_LETTER':
        runCoverLetter(settings, msg.job, msg.streamId);
        sendResponse({ ok: true });
        break;

      case 'INTERVIEW_PREP':
        runInterviewPrep(settings, msg.job, msg.streamId);
        sendResponse({ ok: true });
        break;

      case 'FOLLOW_UP':
        runFollowUp(settings, msg.job, msg.followUpType, msg.streamId);
        sendResponse({ ok: true });
        break;

      case 'SALARY_INSIGHT':
        runSalaryInsight(settings, msg.job, msg.streamId);
        sendResponse({ ok: true });
        break;

      // Application tracker CRUD
      case 'GET_APPS':
        sendResponse(await getApps());
        break;

      case 'SAVE_APP':
        sendResponse(await saveApp(msg.app));
        break;

      case 'DELETE_APP':
        await deleteApp(msg.id);
        sendResponse({ ok: true });
        break;

      case 'UPDATE_APP_STATUS':
        await updateAppStatus(msg.id, msg.status);
        sendResponse({ ok: true });
        break;

      case 'CLEAR_ALL_APPS':
        await chrome.storage.local.set({ [APPS_KEY]: [] });
        sendResponse({ ok: true });
        break;

      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })();
  return true;
});

// ── Side panel setup ─────────────────────────────────────────────────────────

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.commands.onCommand.addListener(cmd => {
  if (cmd === 'open-panel') {
    chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
      if (tabs[0]) chrome.sidePanel.open({ tabId: tabs[0].id }).catch(() => {});
    });
  }
});
