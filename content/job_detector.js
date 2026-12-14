(() => {
  const SITES = {
    'linkedin.com': {
      title: [
        '.job-details-jobs-unified-top-card__job-title h1',
        '.t-24.t-bold',
        'h1.jobs-unified-top-card__job-title'
      ],
      company: [
        '.job-details-jobs-unified-top-card__company-name a',
        '.jobs-unified-top-card__company-name a',
        '.topcard__org-name-link'
      ],
      location: [
        '.job-details-jobs-unified-top-card__primary-description-container .t-black--light',
        '.jobs-unified-top-card__bullet',
        '.topcard__flavor--bullet'
      ],
      description: [
        '.jobs-description__content .jobs-box__html-content',
        '#job-details',
        '.jobs-description-content__text'
      ],
      salary: [
        '.compensation__salary',
        '.salary-insights__salary-range',
        '[data-test-job-salary-insights]'
      ]
    },
    'indeed.com': {
      title: [
        '[data-testid="jobsearch-JobInfoHeader-title"] span',
        'h1.jobsearch-JobInfoHeader-title',
        '.jobsearch-JobInfoHeader-title'
      ],
      company: [
        '[data-testid="inlineHeader-companyName"] a',
        '.icl-u-lg-mr--sm a',
        '[data-testid="company-name"]'
      ],
      location: [
        '[data-testid="job-location"]',
        '[data-testid="inlineHeader-companyLocation"]',
        '.icl-u-xs-mt--xs'
      ],
      description: [
        '#jobDescriptionText',
        '.jobsearch-jobDescriptionText'
      ],
      salary: [
        '[data-testid="attribute_snippet_testid"]',
        '.salary-snippet-container',
        '.attribute_snippet'
      ]
    },
    'glassdoor.com': {
      title: [
        '[data-test="job-title"]',
        '.job-title',
        'h1[data-size="xl"]'
      ],
      company: [
        '[data-test="employer-name"]',
        '.employer-name',
        '.css-16nw49e'
      ],
      location: [
        '[data-test="location"]',
        '.location',
        '.css-1buaf54'
      ],
      description: [
        '[data-test="description"]',
        '.desc',
        '.jobDescriptionContent'
      ],
      salary: [
        '[data-test="salary-estimate"]',
        '.salary-estimate',
        '.css-1xe2xww'
      ]
    },
    'lever.co': {
      title: ['.posting-headline h2', 'h2.posting-headline'],
      company: ['.main-header-logo img'],
      location: ['.posting-categories .location', '.sort-by-location'],
      description: ['.section[data-qa="job-description"] .content', '.posting-requirements .content'],
      salary: ['.posting-categories .compensation', '.sort-by-compensation']
    },
    'greenhouse.io': {
      title: ['h1.app-title', '#header h1', '.app__title'],
      company: ['.company-name', '.header--cobranded .company-name'],
      location: ['.location', '#header .location', '.job-post__location'],
      description: ['#content', '.job-post__description', '#job-description'],
      salary: ['.salary', '.compensation']
    },
    'workday.com': {
      title: ['[data-automation-id="jobPostingHeader"]', 'h1.css-129m7dg'],
      company: ['[data-automation-id="company"]', '.css-14xas9n'],
      location: ['[data-automation-id="locations"]', '.css-129m7dg:last-child'],
      description: ['[data-automation-id="jobPostingDescription"]', '.css-ezm1ze'],
      salary: ['[data-automation-id="salary"]']
    },
    'ashbyhq.com': {
      title: ['h1', '.ashby-job-posting-heading'],
      company: ['.ashby-application-form-organization-name', 'header h2'],
      location: ['.ashby-job-posting-brief-items', '.location'],
      description: ['.ashby-job-posting-description', 'main .description'],
      salary: ['.ashby-job-posting-compensation']
    },
    'smartrecruiters.com': {
      title: ['h1[itemprop="title"]', '.job-title'],
      company: ['[itemprop="hiringOrganization"] [itemprop="name"]', '.company-name'],
      location: ['[itemprop="jobLocation"]', '.location'],
      description: ['[itemprop="description"]', '.job-sections'],
      salary: ['.salary']
    },
    'workable.com': {
      title: ['h1.job-title', '.posting-headline h1'],
      company: ['.company-name', '.jobpage-header-company'],
      location: ['.location', '.posting-location'],
      description: ['#job-description', '.job-sections'],
      salary: []
    }
  };

  function getSite() {
    const host = window.location.hostname.replace('www.', '');
    for (const key of Object.keys(SITES)) {
      if (host.includes(key)) return SITES[key];
    }
    return null;
  }

  function firstText(selectors) {
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) {
          if (el.tagName === 'IMG') return el.alt || el.title || '';
          const t = el.innerText || el.textContent || '';
          if (t.trim()) return t.trim();
        }
      } catch (_) {}
    }
    return '';
  }

  function extractJob() {
    const cfg = getSite();
    if (!cfg) return null;

    const title = firstText(cfg.title);
    if (!title) return null;

    return {
      url: window.location.href,
      title,
      company: firstText(cfg.company),
      location: firstText(cfg.location),
      description: firstText(cfg.description).slice(0, 8000),
      salary: firstText(cfg.salary),
      extractedAt: Date.now()
    };
  }

  function sendJob(job) {
    chrome.runtime.sendMessage({ type: 'JOB_DETECTED', job }).catch(() => {});
  }

  // Initial extraction
  const job = extractJob();
  if (job) sendJob(job);

  // Re-extract on dynamic page changes (SPA navigation)
  let lastUrl = window.location.href;
  const observer = new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      setTimeout(() => {
        const j = extractJob();
        if (j) sendJob(j);
      }, 1500);
      return;
    }
    const j = extractJob();
    if (j && j.title !== (window.__aiapply_last_title || '')) {
      window.__aiapply_last_title = j.title;
      sendJob(j);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Listen for on-demand extraction requests
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'EXTRACT_JOB') {
      setTimeout(() => {
        const j = extractJob();
        reply({ job: j });
      }, 500);
      return true;
    }
  });
})();
