/**
 * EWAIC Site Pages, Sponsors Strip & Footer Renderer
 *
 * Zero-dependency, XSS-safe ES module that loads ./data/site-content.json and
 * renders EWAIC's 7 informational/support pages, the 17-sponsor Community
 * Partners strip, and the official EWAIC footer in the Alpine light theme.
 */

const SITE_CONTENT_URL = './data/site-content.json';
const SUBMIT_OBSERVATION_URL = 'https://ewyoavalanche.org/observations/submit';
const FETCH_TIMEOUT_MS = 8000;

let _contentCache = null;
let _contentInFlight = null;
const _navHandlers = new WeakMap();
const _pageClickHandlers = new WeakMap();
const _imgErrorBound = new WeakSet();

/* ============================================================================
 * Security & Formatting Utilities
 * ========================================================================== */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates URLs before rendering into href/src attributes.
 * Permits only https:, mailto:, tel:, and relative ./ or / paths.
 */
export function safeHref(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  if (s.startsWith('./') || (s.startsWith('/') && !s.startsWith('//'))) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'mailto:' || u.protocol === 'tel:') {
      return u.href;
    }
  } catch (_) {
    return '';
  }
  return '';
}

function pageHref(pageId) {
  if (!pageId) return './';
  return `?p=${encodeURIComponent(pageId)}`;
}

function renderParagraphs(paragraphs) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return '';
  return paragraphs
    .filter((p) => p != null && String(p).trim() !== '')
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('');
}

async function initIframeResizer(resizerUrl, embedId) {
  const safe = safeHref(resizerUrl);
  if (!safe || !safe.startsWith('https://')) return;
  const cleanId = String(embedId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId || typeof document === 'undefined') return;
  try {
    const mod = await import(safe);
    const initFn =
      mod?.initialize ||
      mod?.default?.initialize ||
      (typeof mod?.default === 'function' ? mod.default : null);
    if (typeof initFn === 'function' && document.getElementById(cleanId)) {
      await initFn({}, `#${cleanId}`);
    }
  } catch (_) {
    // Graceful no-op if CDN is offline, blocked, or iframe already unmounted
  }
}

function bindNavDelegation(rootEl, onNavigate) {
  if (!rootEl) return;
  if (typeof onNavigate === 'function') {
    _navHandlers.set(rootEl, onNavigate);
  }
  if (rootEl.dataset.spNavBound === '1') return;
  rootEl.dataset.spNavBound = '1';
  rootEl.addEventListener('click', (e) => {
    const link = e.target.closest('[data-nav-page]');
    if (!link || !rootEl.contains(link)) return;
    // Allow Cmd/Ctrl/Shift/Alt/middle-click to open in a new tab natively
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const handler = _navHandlers.get(rootEl);
    if (!handler) return;
    e.preventDefault();
    handler(link.dataset.navPage || '');
  });
}

function bindImageFallback(rootEl) {
  if (!rootEl || _imgErrorBound.has(rootEl)) return;
  _imgErrorBound.add(rootEl);
  rootEl.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      if (img.classList.contains('sp-member-photo')) {
        img.hidden = true;
        const avatar = img.parentElement?.querySelector('.sp-member-initials');
        if (avatar) avatar.hidden = false;
      } else if (img.classList.contains('sp-sponsor-logo')) {
        img.hidden = true;
        const fallback = img.parentElement?.querySelector('.sp-sponsor-fallback');
        if (fallback) fallback.hidden = false;
      }
    },
    true
  );
}

/* ============================================================================
 * Accessible Shared Modal (<dialog>) for Flyer Lightbox & Team Bios
 * ========================================================================== */

function ensureDialog() {
  if (typeof document === 'undefined') return null;
  let dlg = document.getElementById('spSiteDialog');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'spSiteDialog';
    dlg.className = 'sp-dialog';
    dlg.setAttribute('aria-modal', 'true');
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-sp-close]')) {
        closeDialog(dlg);
      }
    });
    document.body.appendChild(dlg);
  }
  return dlg;
}

function closeDialog(dlg) {
  if (!dlg) return;
  if (typeof dlg.close === 'function' && dlg.open) {
    dlg.close();
  } else {
    dlg.removeAttribute('open');
  }
}

function openDialog(html, ariaLabel) {
  const dlg = ensureDialog();
  if (!dlg) return;
  dlg.setAttribute('aria-label', ariaLabel || 'Details');
  dlg.innerHTML = html;
  bindImageFallback(dlg);
  if (typeof dlg.showModal === 'function') {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
}

function openFlyerModal(flyer) {
  if (!flyer) return;
  const imgSrc = safeHref(flyer.image);
  if (!imgSrc) return;
  openDialog(
    `
    <div class="sp-dialog-card sp-dialog-lightbox">
      <div class="sp-dialog-head">
        <div>
          <h3 class="sp-dialog-title">${escapeHtml(flyer.title || 'Class Flyer')}</h3>
          ${flyer.subtitle ? `<p class="sp-dialog-sub">${escapeHtml(flyer.subtitle)}</p>` : ''}
        </div>
        <button type="button" class="sp-dialog-close" data-sp-close aria-label="Close flyer preview">×</button>
      </div>
      <div class="sp-lightbox-media">
        <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(flyer.alt || flyer.title || 'Class flyer')}" />
      </div>
      <div class="sp-dialog-actions">
        <a class="btn-secondary" href="${escapeHtml(imgSrc)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open Full Image ↗</a>
        <button type="button" class="btn-primary" data-sp-close>Close</button>
      </div>
    </div>
    `,
    flyer.title || 'Class Flyer Preview'
  );
}

function openMemberBioModal(member) {
  if (!member) return;
  const photoSrc = safeHref(member.photo);
  const initials = escapeHtml(member.initials || (member.name || '?').slice(0, 2).toUpperCase());
  const bioParas = Array.isArray(member.bio)
    ? member.bio
    : typeof member.bio === 'string'
      ? member.bio.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean)
      : [];

  openDialog(
    `
    <div class="sp-dialog-card sp-dialog-bio">
      <div class="sp-dialog-head">
        <div class="sp-bio-header-meta">
          <div class="sp-member-avatar sp-member-avatar-lg">
            ${
              photoSrc
                ? `<img class="sp-member-photo" src="${escapeHtml(photoSrc)}" alt="${escapeHtml(member.name)}" />`
                : ''
            }
            <span class="sp-member-initials" ${photoSrc ? 'hidden' : ''}>${initials}</span>
          </div>
          <div>
            <h3 class="sp-dialog-title">${escapeHtml(member.name)}</h3>
            <p class="sp-dialog-sub">
              ${escapeHtml(member.role || '')}
              ${member.since ? `<span class="sp-since-badge">Since ${escapeHtml(member.since)}</span>` : ''}
            </p>
          </div>
        </div>
        <button type="button" class="sp-dialog-close" data-sp-close aria-label="Close biography">×</button>
      </div>
      <div class="sp-prose">
        ${renderParagraphs(bioParas)}
      </div>
      <div class="sp-dialog-actions">
        <button type="button" class="btn-primary" data-sp-close>Close</button>
      </div>
    </div>
    `,
    `Biography of ${member.name || 'Team Member'}`
  );
}

/* ============================================================================
 * Site Content Loader (cached & in-flight deduped)
 * ========================================================================== */

export async function loadSiteContent({ force = false } = {}) {
  if (!force && _contentCache) return _contentCache;
  if (!force && _contentInFlight) return _contentInFlight;

  const run = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(SITE_CONTENT_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} loading site content`);
      const data = await res.json();
      _contentCache = data;
      return data;
    } finally {
      clearTimeout(timer);
    }
  })();

  _contentInFlight = run;
  try {
    return await run;
  } finally {
    if (_contentInFlight === run) _contentInFlight = null;
  }
}

/* ============================================================================
 * Page Section Renderers
 * ========================================================================== */

function renderBreadcrumb(eyebrow, title) {
  return `
    <nav class="sp-breadcrumb" aria-label="Breadcrumb">
      <a href="${pageHref('')}" data-nav-page="">Home</a>
      <span aria-hidden="true">›</span>
      ${eyebrow ? `<span>${escapeHtml(eyebrow)}</span><span aria-hidden="true">›</span>` : ''}
      <span class="sp-breadcrumb-current" aria-current="page">${escapeHtml(title)}</span>
    </nav>
  `;
}

function renderNonprofitBadge(org, taxNote) {
  const ein = org?.ein || '39-4237512';
  const status = org?.nonprofitStatus || '501(c)(3) Nonprofit Organization';
  return `
    <div class="sp-tax-callout" role="note">
      <div class="sp-tax-pill">${escapeHtml(status)} · EIN ${escapeHtml(ein)}</div>
      ${taxNote ? `<p>${escapeHtml(taxNote)}</p>` : ''}
    </div>
  `;
}

function renderLearnPage(page) {
  const flyers = Array.isArray(page.flyers) ? page.flyers : [];
  const flyerCards = flyers
    .map((f, idx) => {
      const imgSrc = safeHref(f.image);
      if (!imgSrc) return '';
      return `
        <article class="sp-flyer-card">
          <button type="button" class="sp-flyer-trigger" data-sp-flyer-idx="${idx}" aria-label="View ${escapeHtml(f.title || 'class flyer')} full size">
            <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(f.alt || f.title || 'Class flyer')}" loading="lazy" />
            <span class="sp-flyer-zoom-hint">Click to enlarge</span>
          </button>
          <div class="sp-flyer-meta">
            <h3>${escapeHtml(f.title || '')}</h3>
            ${f.subtitle ? `<p>${escapeHtml(f.subtitle)}</p>` : ''}
          </div>
        </article>
      `;
    })
    .filter(Boolean)
    .join('');

  const ctaHtml = page.cta?.page
    ? `<div class="sp-cta-row">
        <a class="btn-primary sp-btn-link" href="${pageHref(page.cta.page)}" data-nav-page="${escapeHtml(page.cta.page)}">${escapeHtml(page.cta.label || 'Find a Course')} →</a>
      </div>`
    : '';

  return `
    <article class="sp-page">
      ${renderBreadcrumb(page.eyebrow, page.title)}
      <header class="sp-header">
        <h1>${escapeHtml(page.heading || page.title)}</h1>
        ${page.intro ? `<p class="sp-intro">${escapeHtml(page.intro)}</p>` : ''}
      </header>
      ${page.sectionHeading ? `<h2 class="sp-section-heading">${escapeHtml(page.sectionHeading)}</h2>` : ''}
      ${flyerCards ? `<div class="sp-flyer-grid">${flyerCards}</div>` : ''}
      ${ctaHtml}
    </article>
  `;
}

function renderAwarenessClassesPage(page) {
  const primaryHref = page.ctaPrimary?.page ? pageHref(page.ctaPrimary.page) : '';
  const secondaryHref = safeHref(page.ctaSecondary?.href);

  return `
    <article class="sp-page">
      ${renderBreadcrumb(page.eyebrow, page.title)}
      <header class="sp-header">
        <h1>${escapeHtml(page.heading || page.title)}</h1>
        ${page.intro ? `<p class="sp-intro">${escapeHtml(page.intro)}</p>` : ''}
      </header>
      <section class="sp-card sp-notice-card">
        <div class="sp-notice-kicker">Upcoming Seasonal Schedule</div>
        <p>${escapeHtml(page.emptyNotice || 'No awareness classes are currently scheduled. Check back soon or reach out to host a session in your community.')}</p>
        <div class="sp-cta-row">
          ${
            primaryHref
              ? `<a class="btn-primary sp-btn-link" href="${primaryHref}" data-nav-page="${escapeHtml(page.ctaPrimary.page)}">${escapeHtml(page.ctaPrimary.label || 'Find a Course')} →</a>`
              : ''
          }
          ${
            secondaryHref
              ? `<a class="btn-secondary sp-btn-link" href="${escapeHtml(secondaryHref)}">${escapeHtml(page.ctaSecondary.label || 'Request a Class')}</a>`
              : ''
          }
        </div>
      </section>
    </article>
  `;
}

function renderExternalCoursesPage(page) {
  const calHref = safeHref(page.calendarLink?.href);
  const embedSrc = safeHref(page.embed?.src);
  const embedId = escapeHtml(page.embed?.id || 'avy-web-embed-courses');
  const embedTitle = escapeHtml(page.embed?.title || 'Avalanche Course Finder');

  return `
    <article class="sp-page">
      ${renderBreadcrumb(page.eyebrow, page.title)}
      <header class="sp-header">
        <h1>${escapeHtml(page.heading || page.title)}</h1>
      </header>
      <div class="sp-card sp-prose">
        ${renderParagraphs(page.paragraphs)}
        <div class="sp-cta-row">
          ${
            calHref
              ? `<a class="btn-primary sp-btn-link" href="${escapeHtml(calHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(page.calendarLink.label || 'Avalanche.org Course Calendar')} ↗</a>`
              : ''
          }
          ${
            embedSrc
              ? `<a class="btn-secondary sp-btn-link" href="${escapeHtml(embedSrc)}" target="_blank" rel="noopener noreferrer">Open Course Finder in New Tab ↗</a>`
              : ''
          }
        </div>
      </div>
      ${
        embedSrc
          ? `<section class="sp-embed-card" aria-label="${embedTitle}">
              <iframe
                id="${embedId}"
                class="sp-embed-iframe sp-embed-courses"
                src="${escapeHtml(embedSrc)}"
                title="${embedTitle}"
                loading="lazy"
              ></iframe>
            </section>`
          : ''
      }
    </article>
  `;
}

function renderAboutUsPage(page, org) {
  const heroSrc = safeHref(page.heroImage);
  const sections = Array.isArray(page.sections) ? page.sections : [];
  const contact = page.contact || {};
  const email = contact.email || org?.email || '';
  const phone = contact.phone || org?.phone || '';
  const phoneHref = safeHref(org?.phoneHref || (phone ? `tel:${phone.replace(/[^+\d]/g, '')}` : ''));
  const emailHref = safeHref(email ? `mailto:${email}` : '');
  const address = contact.address || org?.address || '';

  const sectionCards = sections
    .map(
      (s) => `
      <section class="sp-card sp-prose">
        <h2>${escapeHtml(s.heading || '')}</h2>
        ${renderParagraphs(s.paragraphs)}
        ${
          s.cta?.page
            ? `<div class="sp-cta-row">
                <a class="btn-primary sp-btn-link" href="${pageHref(s.cta.page)}" data-nav-page="${escapeHtml(s.cta.page)}">${escapeHtml(s.cta.label || 'Learn More')} →</a>
              </div>`
            : ''
        }
      </section>
    `
    )
    .join('');

  return `
    <article class="sp-page">
      ${renderBreadcrumb(page.eyebrow, page.title)}
      ${
        heroSrc
          ? `<div class="sp-hero-banner">
              <img src="${escapeHtml(heroSrc)}" alt="${escapeHtml(page.heroAlt || page.heading || 'Eastern Wyoming backcountry')}" />
              <div class="sp-hero-overlay">
                <span class="sp-hero-eyebrow">${escapeHtml(page.eyebrow || 'About')}</span>
                <h1>${escapeHtml(page.heading || page.title)}</h1>
                ${page.subHeading ? `<p>${escapeHtml(page.subHeading)}</p>` : ''}
              </div>
            </div>`
          : `<header class="sp-header">
              <h1>${escapeHtml(page.heading || page.title)}</h1>
              ${page.subHeading ? `<p class="sp-intro">${escapeHtml(page.subHeading)}</p>` : ''}
            </header>`
      }
      ${
        Array.isArray(page.originParagraphs) && page.originParagraphs.length
          ? `<section class="sp-card sp-prose">${renderParagraphs(page.originParagraphs)}</section>`
          : ''
      }
      <div class="sp-section-stack">${sectionCards}</div>
      <section class="sp-card sp-contact-card">
        <h2>${escapeHtml(contact.heading || 'Contact Us')}</h2>
        <div class="sp-prose">${renderParagraphs(contact.paragraphs)}</div>
        <div class="sp-contact-grid">
          ${
            email && emailHref
              ? `<div class="sp-contact-item">
                  <span class="sp-contact-label">Email</span>
                  <a href="${escapeHtml(emailHref)}">${escapeHtml(email)}</a>
                </div>`
              : ''
          }
          ${
            phone && phoneHref
              ? `<div class="sp-contact-item">
                  <span class="sp-contact-label">Phone</span>
                  <a href="${escapeHtml(phoneHref)}">${escapeHtml(phone)}</a>
                </div>`
              : ''
          }
          ${
            address
              ? `<div class="sp-contact-item">
                  <span class="sp-contact-label">Mailing Address</span>
                  <span>${escapeHtml(address)}</span>
                </div>`
              : ''
          }
        </div>
      </section>
    </article>
  `;
}

function renderWhoWeArePage(page) {
  const groups = Array.isArray(page.groups) ? page.groups : [];
  const memberList = [];

  const groupsHtml = groups
    .map((g) => {
      const members = Array.isArray(g.members) ? g.members : [];
      const cards = members
        .map((m) => {
          const idx = memberList.length;
          memberList.push(m);
          const photoSrc = safeHref(m.photo);
          const initials = escapeHtml(m.initials || (m.name || '?').slice(0, 2).toUpperCase());
          const hasBio = Boolean(m.bio && (Array.isArray(m.bio) ? m.bio.length : String(m.bio).trim()));

          return `
            <article class="sp-member-card ${hasBio ? 'has-bio' : ''}">
              <div class="sp-member-avatar">
                ${
                  photoSrc
                    ? `<img class="sp-member-photo" src="${escapeHtml(photoSrc)}" alt="${escapeHtml(m.name)}" loading="lazy" />`
                    : ''
                }
                <span class="sp-member-initials" ${photoSrc ? 'hidden' : ''}>${initials}</span>
              </div>
              <div class="sp-member-body">
                <h3 class="sp-member-name">${escapeHtml(m.name || '')}</h3>
                ${m.role ? `<p class="sp-member-role">${escapeHtml(m.role)}</p>` : ''}
                ${m.since ? `<span class="sp-since-badge">Since ${escapeHtml(m.since)}</span>` : ''}
                ${
                  hasBio
                    ? `<button type="button" class="sp-bio-btn" data-sp-member-idx="${idx}">Read Bio →</button>`
                    : ''
                }
              </div>
            </article>
          `;
        })
        .join('');

      return `
        <section class="sp-team-group">
          <h2 class="sp-section-heading">${escapeHtml(g.heading || '')}</h2>
          <div class="sp-team-grid">${cards}</div>
        </section>
      `;
    })
    .join('');

  return {
    html: `
      <article class="sp-page">
        ${renderBreadcrumb(page.eyebrow, page.title)}
        <header class="sp-header">
          <h1>${escapeHtml(page.heading || page.title)}</h1>
          ${page.intro ? `<p class="sp-intro">${escapeHtml(page.intro)}</p>` : ''}
        </header>
        ${groupsHtml}
      </article>
    `,
    members: memberList
  };
}

function renderZeffySupportPage(page, org) {
  const iframeSrc = safeHref(page.embed?.iframeSrc);
  const directFormUrl = safeHref(
    page.embed?.iframeSrc?.replace('/embed/', '/') ||
      (page.embed?.formPath ? `https://www.zeffy.com/${String(page.embed.formPath).replace(/^\/+/, '')}` : '')
  );
  const fallbackHref = directFormUrl || iframeSrc;
  const embedTitle = escapeHtml(page.embed?.title || page.heading || 'Secure Zeffy Form');

  return `
    <article class="sp-page">
      ${renderBreadcrumb(page.eyebrow, page.title)}
      <header class="sp-header">
        <h1>${escapeHtml(page.heading || page.title)}</h1>
        ${page.subHeading ? `<p class="sp-intro">${escapeHtml(page.subHeading)}</p>` : ''}
        ${page.intro ? `<p class="sp-intro">${escapeHtml(page.intro)}</p>` : ''}
      </header>
      ${
        Array.isArray(page.paragraphs) && page.paragraphs.length
          ? `<section class="sp-card sp-prose">${renderParagraphs(page.paragraphs)}</section>`
          : ''
      }
      ${renderNonprofitBadge(org, page.taxNote)}
      ${
        iframeSrc
          ? `<section class="sp-embed-card sp-zeffy-card" aria-label="${embedTitle}">
              <div class="sp-zeffy-head">
                <span>Secure 100% fee-free checkout powered by Zeffy</span>
                ${
                  fallbackHref
                    ? `<a class="btn-secondary sp-btn-link" href="${escapeHtml(fallbackHref)}" target="_blank" rel="noopener noreferrer">Open Secure Zeffy Form in New Tab ↗</a>`
                    : ''
                }
              </div>
              <div class="sp-zeffy-frame-wrap">
                <iframe
                  class="sp-embed-iframe sp-embed-zeffy"
                  src="${escapeHtml(iframeSrc)}"
                  title="${embedTitle}"
                  allowpaymentrequest
                  allow="payment"
                  loading="lazy"
                ></iframe>
              </div>
            </section>`
          : ''
      }
    </article>
  `;
}

/* ============================================================================
 * Public Export: renderSitePage
 * ========================================================================== */

export function renderSitePage(containerEl, pageId, content, { onNavigate } = {}) {
  if (!containerEl) return;
  bindNavDelegation(containerEl, onNavigate);
  bindImageFallback(containerEl);

  const pages = content?.pages || {};
  const org = content?.org || {};
  const page = pages[pageId];

  if (!page) {
    containerEl.innerHTML = `
      <article class="sp-page">
        <div class="sp-card sp-prose">
          <h1>Page Not Found</h1>
          <p>The page you requested could not be found.</p>
          <div class="sp-cta-row">
            <a class="btn-primary sp-btn-link" href="${pageHref('')}" data-nav-page="">Return to Interactive Map</a>
          </div>
        </div>
      </article>
    `;
    return;
  }

  let html = '';
  let activeFlyers = [];
  let activeMembers = [];

  switch (pageId) {
    case 'education/learn':
      html = renderLearnPage(page);
      activeFlyers = Array.isArray(page.flyers) ? page.flyers : [];
      break;
    case 'education/avalanche-awareness-classes':
      html = renderAwarenessClassesPage(page);
      break;
    case 'education/courses-by-external-providers':
      html = renderExternalCoursesPage(page);
      break;
    case 'about/about-us':
      html = renderAboutUsPage(page, org);
      break;
    case 'about/who-we-are': {
      const built = renderWhoWeArePage(page);
      html = built.html;
      activeMembers = built.members;
      break;
    }
    case 'support/donate':
    case 'support/community-partnership':
      html = renderZeffySupportPage(page, org);
      break;
    default:
      html = `
        <article class="sp-page">
          ${renderBreadcrumb(page.eyebrow, page.title)}
          <header class="sp-header"><h1>${escapeHtml(page.heading || page.title)}</h1></header>
          <section class="sp-card sp-prose">${renderParagraphs(page.paragraphs || (page.intro ? [page.intro] : []))}</section>
        </article>
      `;
  }

  containerEl.innerHTML = html;

  if (pageId === 'education/courses-by-external-providers' && page.embed?.resizerScript) {
    initIframeResizer(page.embed.resizerScript, page.embed.id || 'avy-web-embed-courses').catch(() => {});
  }

  // Bind page-specific modal triggers cleanly (replacing any prior handler on this container)
  const prevHandler = _pageClickHandlers.get(containerEl);
  if (prevHandler) containerEl.removeEventListener('click', prevHandler);

  const onPageClick = (e) => {
    const flyerBtn = e.target.closest('[data-sp-flyer-idx]');
    if (flyerBtn && containerEl.contains(flyerBtn)) {
      const f = activeFlyers[Number(flyerBtn.dataset.spFlyerIdx)];
      if (f) openFlyerModal(f);
      return;
    }
    const bioBtn = e.target.closest('[data-sp-member-idx]');
    if (bioBtn && containerEl.contains(bioBtn)) {
      const m = activeMembers[Number(bioBtn.dataset.spMemberIdx)];
      if (m) openMemberBioModal(m);
    }
  };
  _pageClickHandlers.set(containerEl, onPageClick);
  containerEl.addEventListener('click', onPageClick);
}

/* ============================================================================
 * Public Export: renderSponsorsStrip
 * ========================================================================== */

export function renderSponsorsStrip(containerEl, content, { onNavigate } = {}) {
  if (!containerEl) return;
  bindNavDelegation(containerEl, onNavigate);
  bindImageFallback(containerEl);

  const sponsors = Array.isArray(content?.sponsors) ? content.sponsors : [];
  if (!sponsors.length) {
    containerEl.innerHTML = '';
    return;
  }

  const tiles = sponsors
    .map((sp) => {
      const href = safeHref(sp.url);
      const logo = safeHref(sp.logo);
      const name = escapeHtml(sp.name || 'Community Partner');
      const inner = `
        ${logo ? `<img class="sp-sponsor-logo" src="${escapeHtml(logo)}" alt="${name}" loading="lazy" />` : ''}
        <span class="sp-sponsor-fallback" ${logo ? 'hidden' : ''}>${name}</span>
      `;
      if (href) {
        return `<a class="sp-sponsor-tile" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${name}">${inner}</a>`;
      }
      return `<div class="sp-sponsor-tile" title="${name}">${inner}</div>`;
    })
    .join('');

  containerEl.innerHTML = `
    <div class="sp-sponsors-inner">
      <div class="sp-sponsors-head">
        <span class="sp-sponsors-title">Community Partners &amp; Sponsors</span>
        <a class="sp-sponsors-cta" href="${pageHref('support/community-partnership')}" data-nav-page="support/community-partnership">Become a Partner →</a>
      </div>
      <div class="sp-sponsors-grid">${tiles}</div>
    </div>
  `;
}

/* ============================================================================
 * Public Export: renderSiteFooter
 * ========================================================================== */

export function renderSiteFooter(containerEl, content, { onNavigate } = {}) {
  if (!containerEl) return;
  bindNavDelegation(containerEl, onNavigate);
  bindImageFallback(containerEl);

  const org = content?.org || {};
  const name = org.name || 'Eastern Wyoming Avalanche Information Center';
  const tagline = org.tagline || 'Community-Powered Backcountry Avalanche & Weather Information';
  const shieldLogo = safeHref(org.logoShield || './assets/logo-shield.jpg');
  const usfsLogo = safeHref(org.usfsLogo);
  const address = org.address || '415 West Pine, Rawlins, WY 82301';
  const phone = org.phone || '307-338-8881';
  const phoneHref = safeHref(org.phoneHref || `tel:${phone.replace(/[^+\d]/g, '')}`);
  const email = org.email || 'saravops@gmail.com';
  const emailHref = safeHref(`mailto:${email}`);
  const fbHref = safeHref(org.facebookUrl || 'https://www.facebook.com/EWAIC');
  const ein = org.ein || '39-4237512';
  const nonprofitStatus = org.nonprofitStatus || '501(c)(3) Nonprofit Organization';
  const year = org.copyrightYear || '2026';
  const disclaimer =
    org.disclaimer ||
    'Backcountry travel in avalanche terrain is inherently dangerous. Forecasts, weather data, and observations are tools to inform—not replace—your own terrain assessment and decision-making.';

  containerEl.innerHTML = `
    <div class="sp-footer-inner">
      <div class="sp-footer-top">
        <div class="sp-footer-brand">
          <div class="sp-footer-logos">
            ${shieldLogo ? `<img class="sp-footer-shield" src="${escapeHtml(shieldLogo)}" alt="${escapeHtml(name)} Shield Logo" loading="lazy" />` : ''}
            ${usfsLogo ? `<img class="sp-footer-usfs" src="${escapeHtml(usfsLogo)}" alt="U.S. Forest Service Partner" loading="lazy" />` : ''}
          </div>
          <div class="sp-footer-brand-copy">
            <strong>${escapeHtml(name)}</strong>
            <p>${escapeHtml(tagline)}</p>
          </div>
        </div>

        <nav class="sp-footer-nav" aria-label="Footer navigation">
          <span class="sp-footer-col-title">Explore</span>
          <ul>
            <li><a href="${pageHref('')}" data-nav-page="">Map &amp; Forecasts</a></li>
            <li><a href="${pageHref('education/learn')}" data-nav-page="education/learn">Learn</a></li>
            <li><a href="${pageHref('education/courses-by-external-providers')}" data-nav-page="education/courses-by-external-providers">Find a Course</a></li>
            <li><a href="${pageHref('about/about-us')}" data-nav-page="about/about-us">About Us</a></li>
            <li><a href="${pageHref('about/who-we-are')}" data-nav-page="about/who-we-are">Who We Are</a></li>
            <li><a href="${pageHref('support/donate')}" data-nav-page="support/donate">Donate</a></li>
            <li><a href="${pageHref('support/community-partnership')}" data-nav-page="support/community-partnership">Community Partnership</a></li>
            <li><a href="${escapeHtml(SUBMIT_OBSERVATION_URL)}" target="_blank" rel="noopener noreferrer">Submit Observation ↗</a></li>
          </ul>
        </nav>

        <div class="sp-footer-contact">
          <span class="sp-footer-col-title">Contact</span>
          <p class="sp-footer-address">${escapeHtml(address)}</p>
          ${phoneHref ? `<p><a href="${escapeHtml(phoneHref)}">${escapeHtml(phone)}</a></p>` : ''}
          ${emailHref ? `<p><a href="${escapeHtml(emailHref)}">${escapeHtml(email)}</a></p>` : ''}
          ${
            fbHref
              ? `<a class="sp-fb-link" href="${escapeHtml(fbHref)}" target="_blank" rel="noopener noreferrer" aria-label="Follow EWAIC on Facebook">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M22 12.07C22 6.48 17.52 2 11.93 2 6.35 2 1.87 6.48 1.87 12.07c0 4.99 3.64 9.13 8.4 9.93v-7.03H7.74v-2.9h2.53V9.85c0-2.5 1.49-3.88 3.77-3.88 1.09 0 2.23.2 2.23.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56v1.88h2.78l-.44 2.9h-2.34V22c4.76-.8 8.4-4.94 8.4-9.93Z"/>
                  </svg>
                  <span>Follow EWAIC on Facebook</span>
                </a>`
              : ''
          }
        </div>
      </div>

      <div class="sp-footer-nonprofit">
        ${escapeHtml(nonprofitStatus)} · Tax-Deductible Donations · EIN <strong>${escapeHtml(ein)}</strong>
      </div>

      <div class="sp-footer-bottom">
        <p class="sp-footer-disclaimer">${escapeHtml(disclaimer)}</p>
        <p class="sp-footer-copy">All Content © ${escapeHtml(year)} ${escapeHtml(name)}.</p>
      </div>
    </div>
  `;
}
