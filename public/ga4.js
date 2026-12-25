const MEASUREMENT_ID = 'G-JKEV22J6J2';
const LINKER_DOMAINS = [
  'devinpei.com',
  'spontaneous.run',
  'sguniversity.education',
  'stage.aero-lab.ai',
];
const APP_NAME = 'url2mcp';
const PROD_HOST = 'url2mcp.devinpei.com';
const GL_PARAM_RE = /^1\*[A-Za-z0-9_-]{4,32}\*_ga\*[A-Za-z0-9._*-]{6,200}$/;
const ALLOWED_HASHES = new Set([
  '#compiler',
  '#playground',
  '#export-deck',
  '#telemetry-deck',
  '#privacy-deck',
  '#self-host',
]);
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function sanitizeTargetHost(rawUrl) {
  if (!rawUrl) return 'invalid';
  try {
    const input = /^https?:\/\//i.test(String(rawUrl).trim())
      ? String(rawUrl).trim()
      : 'https://' + String(rawUrl).trim();
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !host.includes('.') ||
      IPV4_RE.test(host) ||
      host.includes(':') ||
      host === 'localhost'
    ) {
      return 'invalid';
    }
    return host.slice(0, 64);
  } catch {
    return 'invalid';
  }
}

export function extractSafeToolName(rawBody) {
  if (typeof rawBody !== 'string') return '';
  try {
    const parsed = JSON.parse(rawBody);
    if (parsed?.method && parsed.method !== 'tools/call') return null;
    const name = typeof parsed?.params?.name === 'string' ? parsed.params.name.trim() : '';
    return /^[a-z0-9_-]{2,48}$/i.test(name) && !/^fc-/i.test(name) ? name : '';
  } catch {
    return '';
  }
}

export function sanitizeText(value, max = 80) {
  if (value == null) return '';
  return String(value)
    .replace(/\s+/g, ' ')
    .replace(/fc-[a-z0-9_-]{8,}/gi, '[redacted]')
    .replace(/[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .trim()
    .slice(0, max);
}

function slugify(value, max = 64) {
  return sanitizeText(value, max)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max);
}

function sanitizeUrl(rawHref) {
  if (!rawHref || typeof location === 'undefined') return '';
  if (rawHref.startsWith('#')) {
    return ALLOWED_HASHES.has(rawHref.toLowerCase()) ? rawHref.toLowerCase() : '#section';
  }
  try {
    const parsed = new URL(rawHref, location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return (parsed.origin + parsed.pathname).slice(0, 120);
  } catch {
    return '';
  }
}

function sanitizeReferrer(rawRef) {
  if (!rawRef || typeof location === 'undefined') return '';
  try {
    const parsed = new URL(rawRef);
    const host = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      IPV4_RE.test(host) ||
      host.includes(':')
    ) {
      return '';
    }
    return (parsed.origin + '/').slice(0, 120);
  } catch {
    return '';
  }
}

function isGpcEnabled() {
  return typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true;
}

function isDebugVerify() {
  try {
    return new URLSearchParams(location.search).get('ga_verify') === '1';
  } catch {
    return false;
  }
}

function extractValidGl() {
  try {
    const gl = new URLSearchParams(location.search).get('_gl') || '';
    return GL_PARAM_RE.test(gl) ? gl : '';
  } catch {
    return '';
  }
}

export function isHostedProductionHost(hostname, protocol = 'https:') {
  return protocol === 'https:' && hostname === PROD_HOST;
}

function shouldLoadRemoteScript() {
  if (typeof window === 'undefined' || isGpcEnabled()) return false;
  if (!isHostedProductionHost(location.hostname, location.protocol)) return false;
  return navigator.webdriver !== true || isDebugVerify();
}

function currentSafeRoute() {
  const qs = [];
  try {
    const sp = new URLSearchParams(location.search);
    const p = sp.get('preset') || '';
    if (/^[a-z0-9-]{2,40}$/.test(p) && !/^fc-/i.test(p)) qs.push('preset=' + p);
    const t = sp.get('tool') || '';
    if (/^[a-z0-9_-]{2,48}$/i.test(t) && !/^fc-/i.test(t)) qs.push('tool=' + t);
  } catch {}
  const hash = ALLOWED_HASHES.has(location.hash.toLowerCase()) ? location.hash.toLowerCase() : '';
  return ('/' + (qs.length ? '?' + qs.join('&') : '') + hash).slice(0, 80);
}

function safePageLocation(routeOverride) {
  const r = routeOverride || currentSafeRoute();
  const gl = !routeOverride ? extractValidGl() : '';
  if (gl) {
    return (location.origin + '/?_gl=' + encodeURIComponent(gl)).slice(0, 260);
  }
  return (location.origin + r).slice(0, 120);
}

function track(name, params = {}) {
  if (typeof window === 'undefined' || isGpcEnabled()) return;
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };
  }
  const out = {
    app_name: APP_NAME,
    project_slug: 'url2mcp',
    ...(isDebugVerify() ? { debug_mode: true } : {}),
  };
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    out[k] = typeof v === 'string'
      ? sanitizeText(v, k === 'page_location' ? 260 : (k === 'destination_url' || k === 'page_referrer' ? 120 : 80))
      : v;
  }
  window.gtag('event', name, out);
}

export function initUrl2McpAnalytics() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__u2mGa4Init) return;
  window.__u2mGa4Init = true;

  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };
  }

  if (isGpcEnabled()) {
    window['ga-disable-' + MEASUREMENT_ID] = true;
    return;
  }

  // Self-hosted instances outside url2mcp.devinpei.com stay inert unless running local tests
  const isLocalHost =
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1' ||
    location.hostname === '[::1]';
  if (!isHostedProductionHost(location.hostname, location.protocol) && !isLocalHost) {
    return;
  }

  const initialLoc = safePageLocation();
  const initialPath = currentSafeRoute();
  const initialRef = sanitizeReferrer(document.referrer);
  const initialTitle = sanitizeText(document.title, 80);
  const debugFields = isDebugVerify() ? { debug_mode: true } : {};

  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  window.gtag('set', 'linker', { domains: LINKER_DOMAINS, accept_incoming: true });
  window.gtag('set', {
    send_page_view: false,
    app_name: APP_NAME,
    page_location: initialLoc,
    page_path: initialPath,
    page_referrer: initialRef,
    page_title: initialTitle,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    ...debugFields,
  });
  window.gtag('js', new Date());
  window.gtag('config', MEASUREMENT_ID, {
    send_page_view: false,
    app_name: APP_NAME,
    project_slug: 'url2mcp',
    page_location: initialLoc,
    page_path: initialPath,
    page_referrer: initialRef,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    linker: { domains: LINKER_DOMAINS, accept_incoming: true },
    ...debugFields,
  });
  track('page_view', {
    page_location: initialLoc,
    page_path: initialPath,
    page_referrer: initialRef,
    page_title: initialTitle,
  });

  if (shouldLoadRemoteScript() && !document.querySelector('script[data-ga4-loader="true"]')) {
    const script = document.createElement('script');
    script.async = true;
    script.dataset.ga4Loader = 'true';
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + MEASUREMENT_ID;
    document.head.append(script);
  }

  let lastRoute = initialPath;
  function notifyRoute() {
    const next = currentSafeRoute();
    if (next === lastRoute) return;
    lastRoute = next;
    const nextLoc = safePageLocation(next);
    const nextTitle = sanitizeText(document.title, 80);
    window.gtag('set', {
      page_location: nextLoc,
      page_path: next,
      page_title: nextTitle,
    });
    track('page_view', {
      page_location: nextLoc,
      page_path: next,
      page_title: nextTitle,
    });
  }
  const origPush = history.pushState;
  history.pushState = function (...args) {
    const r = origPush.apply(this, args);
    notifyRoute();
    return r;
  };
  const origReplace = history.replaceState;
  history.replaceState = function (...args) {
    const r = origReplace.apply(this, args);
    notifyRoute();
    return r;
  };
  window.addEventListener('popstate', notifyRoute);
  window.addEventListener('hashchange', notifyRoute);

  // Only explicit user tool runs (form submit, key-dialog live resume, or tool dropdown change) count as tool_try.
  // Use macrotask setTimeout(..., 0) rather than queueMicrotask because browsers run a microtask checkpoint
  // between capture-phase listeners (ga4.js) and target/bubble listeners (app.js).
  let allowNextToolTry = false;
  let allowKeyResumeSubmit = false;
  let toolTryGen = 0;
  let keyResumeGen = 0;
  function armExplicitToolTry() {
    allowNextToolTry = true;
    const gen = ++toolTryGen;
    setTimeout(() => {
      if (toolTryGen === gen) allowNextToolTry = false;
    }, 0);
  }

  document.addEventListener(
    'submit',
    (event) => {
      const formId = event?.target && typeof event.target.id === 'string' ? event.target.id : '';
      if (formId === 'key-form' && event.isTrusted) {
        allowKeyResumeSubmit = true;
        const gen = ++keyResumeGen;
        setTimeout(() => {
          if (keyResumeGen === gen) allowKeyResumeSubmit = false;
        }, 0);
      } else if (formId === 'tool-call-form' && (event.isTrusted || allowKeyResumeSubmit)) {
        allowKeyResumeSubmit = false;
        armExplicitToolTry();
      }
    },
    true,
  );

  // Track actual compile and live tool calls on successful same-origin fetch (never double-counted or blocked by key dialog)
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      let action = null;
      try {
        const reqUrl = typeof input === 'string' ? input : input?.url || '';
        const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
        const u = new URL(reqUrl, location.origin);
        if (u.origin === location.origin && method === 'POST') {
          if (u.pathname === '/api/compile') {
            let host = 'site';
            if (typeof init?.body === 'string') {
              const parsedBody = JSON.parse(init.body);
              host = sanitizeTargetHost(parsedBody?.url || '');
            }
            if (host !== 'invalid') {
              action = { ui_section: 'compiler', element_type: 'api_action', element_id: 'compile_submit', element_label: 'Compile MCP', interaction_detail: host };
            }
          } else if (u.pathname.startsWith('/mcp/') || u.pathname.startsWith('/api/try')) {
            const shouldTrackTry = allowNextToolTry;
            allowNextToolTry = false;
            if (shouldTrackTry) {
              const safeTool = extractSafeToolName(init?.body);
              if (safeTool !== null) {
                action = {
                  ui_section: 'playground',
                  element_type: 'api_action',
                  element_id: 'tool_try',
                  element_label: 'Run MCP tool',
                  ...(safeTool ? { interaction_detail: safeTool } : {}),
                };
              }
            }
          }
        }
      } catch {}
      const promise = origFetch.apply(this, arguments);
      if (action && promise && typeof promise.then === 'function') {
        promise
          .then(async (res) => {
            if (!res || !res.ok) return;
            if (typeof res.clone === 'function') {
              try {
                const payload = await res.clone().json();
                if (payload?.ok === false || payload?.error || payload?.result?.isError) return;
              } catch {}
            }
            track('app_core_action', action);
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  document.addEventListener(
    'change',
    (event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      if (typeof HTMLSelectElement !== 'undefined' && target instanceof HTMLSelectElement) {
        const val = /^[a-z0-9_-]{1,48}$/i.test(target.value) && !/^fc-/i.test(target.value) ? target.value : '';
        track('ui_click', {
          ui_section: 'playground',
          element_type: 'filter',
          element_id: slugify(target.id || 'select', 64) || 'select',
          element_label: sanitizeText(target.getAttribute('aria-label') || target.id || 'Select', 80),
          interaction_detail: val,
        });
        if (target.id === 'tool-selector') {
          armExplicitToolTry();
        }
        if (target.id === 'source-select') {
          track('app_core_action', {
            ui_section: 'playground',
            element_type: 'filter',
            element_id: 'preset_select',
            element_label: 'Select preset',
            interaction_detail: val,
          });
        } else if (target.id === 'custom-select') {
          track('app_core_action', {
            ui_section: 'playground',
            element_type: 'filter',
            element_id: 'custom_server_select',
            element_label: 'Select custom server',
          });
        }
      } else if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement && target.type === 'checkbox') {
        track('ui_click', {
          ui_section: target.closest('#compile-form') ? 'compiler' : 'playground',
          element_type: 'checkbox',
          element_id: slugify(target.id || 'option', 64) || 'option',
          element_label: sanitizeText(target.closest('label')?.textContent || target.id || 'Option', 80),
          interaction_detail: target.checked ? 'on' : 'off',
        });
      }
    },
    true,
  );

  document.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted) return;
      const target = typeof Element !== 'undefined' && event.target instanceof Element ? event.target : null;
      if (!target) return;
      const el = target.closest('a[href], button, summary, [role="button"], [role="tab"]');
      if (!el) return;

      const href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
      let label = sanitizeText(
        el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '',
        80,
      );
      let dest = sanitizeUrl(href);

      // Never expose user-supplied compiled URL paths or query parameters from #active-server-url
      if (el.id === 'active-server-url') {
        const safeHost = sanitizeTargetHost(href);
        label = safeHost === 'invalid' ? 'Source site' : safeHost;
        dest = safeHost === 'invalid' ? '' : 'https://' + safeHost + '/';
      }

      const secEl = el.closest('section[id], dialog[id], header, footer');
      const section = secEl ? slugify(secEl.id || secEl.tagName.toLowerCase(), 40) : 'compiler';
      const elementType =
        el.tagName === 'A'
          ? href.startsWith('http') && !href.startsWith(location.origin)
            ? 'outbound_link'
            : 'link'
          : 'button';
      const rawId =
        el.id || el.dataset.slug || el.dataset.source || el.dataset.category || el.dataset.client || label || elementType;
      const elementId = slugify(rawId, 64) || elementType;

      track('ui_click', {
        ui_section: section,
        element_type: elementType,
        element_id: elementId,
        element_label: label,
        destination_url: dest,
      });

      if (el.matches('.preset, .satellite')) {
        track('app_core_action', {
          ui_section: section,
          element_type: elementType,
          element_id: 'preset_select',
          element_label: label,
          interaction_detail: el.dataset.slug || el.dataset.source || elementId,
        });
      } else if (/(copy|endpoint)/.test(elementId) || el.matches('.copy-output, .copy-btn')) {
        track('app_core_action', {
          ui_section: section,
          element_type: 'copy_button',
          element_id: 'artifact_copy',
          element_label: label,
        });
      } else if (el.id === 'confirm-drift') {
        track('app_core_action', {
          ui_section: 'drift_dialog',
          element_type: 'button',
          element_id: 'drift_test',
          element_label: 'Run drift test',
        });
      }
    },
    true,
  );
}

if (typeof window !== 'undefined') {
  initUrl2McpAnalytics();
}
