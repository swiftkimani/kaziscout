import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isScannable, loadBoards, type Board } from '../boards/registry.js';
import { PROJECT_URL } from '../providers/http.js';
import { PROMPT_MENU } from './prompts.js';

/** Reads a file the web app owns, so this page shares its tokens and brand mark instead of copying them. */
function readWebFile(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../web/${path}`, import.meta.url)), 'utf8');
}

const TOKENS = readWebFile('src/styles/tokens.css');

/**
 * Screens from KaziScout itself, shown on the page and served at /screens/<name>. The path
 * resolves to server/assets/mcp from both src/mcp and dist/mcp.
 */
export const SCREENS: ReadonlyMap<string, Buffer> = new Map(
  ['today.webp', 'weak-match.webp'].map((name) => [
    name,
    readFileSync(fileURLToPath(new URL(`../../assets/mcp/${name}`, import.meta.url))),
  ]),
);
const FAVICON = `data:image/svg+xml,${encodeURIComponent(readWebFile('public/favicon.svg'))}`;

/** A design token's value as tokens.css writes it. Clerk's appearance options take values, not CSS variables. */
export function tokenValue(name: string): string {
  const value = new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`, 'm').exec(TOKENS)?.[1];
  if (!value) throw new Error(`Design token ${name} is missing from tokens.css`);
  return value.replace(/\s+/g, ' ').trim();
}

const REGION = new Intl.DisplayNames(['en'], { type: 'region' });

function placeOf(countries: readonly string[]): string {
  if (countries.includes('REMOTE')) return 'Remote jobs';
  if (countries.includes('PAN') || countries.length > 1) return 'Across Africa';
  const [code = ''] = countries;
  return REGION.of(code) ?? code;
}

/** The sources a scan reads, grouped by where their jobs are: Africa-wide first, remote last. */
export function sourcesByPlace(boards: readonly Board[]): { place: string; names: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const board of boards.filter(isScannable)) {
    const place = placeOf(board.countries);
    groups.set(place, [...(groups.get(place) ?? []), board.name]);
  }
  const rank = (place: string) => (place === 'Across Africa' ? 0 : place === 'Remote jobs' ? 2 : 1);
  return [...groups.entries()]
    .map(([place, names]) => ({ place, names: names.sort((a, b) => a.localeCompare(b)) }))
    .sort(
      (a, b) =>
        rank(a.place) - rank(b.place) ||
        b.names.length - a.names.length ||
        a.place.localeCompare(b.place),
    );
}

const STYLE = `${TOKENS}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--text); font: var(--text-md)/var(--leading-body) var(--font-sans); }
p { margin: 0; }
h1, h2, h3 { line-height: var(--leading-heading); }
a { color: var(--primary); }
a:hover { color: var(--primary-hover); }
:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: 2px; }

.topbar { background: var(--brand-bg); color: var(--brand-fg); }
.bar { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); max-width: var(--content-max); margin: 0 auto; padding: var(--space-3) var(--space-6); }
.brand { display: inline-flex; align-items: center; gap: var(--space-3); color: var(--brand-fg); font-size: var(--text-lg); font-weight: var(--weight-bold); text-decoration: none; }
.brand:hover { color: var(--brand-fg); }
.brand-for { color: var(--brand-fg-muted); font-weight: var(--weight-regular); }
.bar .source { color: var(--brand-fg-muted); font-size: var(--text-sm); }
.bar .source:hover { color: var(--brand-fg); }

.layout { display: grid; gap: var(--space-8); grid-template-columns: minmax(0, 1fr); grid-template-areas: "intro" "panel" "details"; max-width: var(--content-max); margin: 0 auto; padding: var(--space-8) var(--space-6) var(--space-12); }
.intro { grid-area: intro; }
.panel { grid-area: panel; }
.details { grid-area: details; display: grid; gap: var(--space-8); }
h1 { margin: 0 0 var(--space-2); font-size: var(--text-2xl); }
.intro p { max-width: var(--measure); color: var(--text-muted); }
.intro p + p { margin-top: var(--space-3); }
.details h2 { margin: 0 0 var(--space-1); font-size: var(--text-lg); }
.section-note { margin-bottom: var(--space-3); color: var(--text-muted); font-size: var(--text-sm); }
.screen { margin: 0 0 var(--space-6); }
.screen img { display: block; width: 100%; height: auto; background: var(--surface); border: var(--border-width) solid var(--border); border-radius: var(--radius-md); }
.screen figcaption { margin-top: var(--space-2); color: var(--text-muted); font-size: var(--text-sm); }
.rows { margin: 0; padding: 0; list-style: none; background: var(--surface); border: var(--border-width) solid var(--border); border-radius: var(--radius-md); }
.rows li { display: grid; gap: var(--space-1); padding: var(--space-3) var(--space-4); }
.rows li + li { border-top: var(--border-width) solid var(--border); }
.rows span { color: var(--text-muted); font-size: var(--text-sm); }

.panel { padding: var(--space-6); background: var(--surface); border: var(--border-width) solid var(--border); border-radius: var(--radius-md); }
.panel h2 { margin: 0 0 var(--space-3); font-size: var(--text-lg); }
.steps { display: grid; gap: var(--space-1); margin: 0 0 var(--space-6); padding-left: var(--space-6); color: var(--text-muted); font-size: var(--text-sm); }
.skeleton { display: grid; gap: var(--space-3); }
.skeleton span { display: block; height: var(--target-min); background: var(--surface-sunken); border-radius: var(--radius-sm); animation: pulse var(--duration-pulse) var(--ease) infinite; }
@keyframes pulse { 50% { opacity: 0.4; } }
.signed-as { margin-bottom: var(--space-4); color: var(--text-muted); font-size: var(--text-sm); }
.signed-as strong { color: var(--text); }
.hint { margin-top: var(--space-3); color: var(--text-muted); font-size: var(--text-sm); }
.fine { margin-top: var(--space-6); padding-top: var(--space-4); border-top: var(--border-width) solid var(--border); color: var(--text-muted); font-size: var(--text-sm); }

form { display: grid; gap: var(--space-4); }
label { display: grid; gap: var(--space-1); font-weight: var(--weight-medium); }
input { min-height: var(--target-min); padding: var(--space-2) var(--space-3); font: inherit; color: var(--text); background: var(--surface); border: var(--border-width) solid var(--border-strong); border-radius: var(--radius-sm); }
button { min-height: var(--target-min); padding: var(--space-2) var(--space-4); font: inherit; font-weight: var(--weight-medium); color: var(--primary-fg); background: var(--primary); border: 0; border-radius: var(--radius-sm); cursor: pointer; transition: background var(--duration-fast) var(--ease); }
button:hover { background: var(--primary-hover); }
button:disabled { opacity: 0.6; cursor: progress; }
.wide { width: 100%; }
.link { min-height: var(--space-6); padding: 0; color: var(--primary); background: none; font-size: inherit; text-decoration: underline; }
.link:hover { color: var(--primary-hover); background: none; }
code, .secret { padding: var(--space-1) var(--space-2); font-family: var(--font-mono); font-size: var(--text-sm); background: var(--surface-sunken); border-radius: var(--radius-sm); overflow-wrap: anywhere; }
.secret { display: block; padding: var(--space-3); color: var(--text); }
.address { display: flex; align-items: stretch; gap: var(--space-2); margin-top: var(--space-3); }
.address .secret { flex: 1; min-width: 0; }
.note { padding: var(--space-3); color: var(--warning); background: var(--warning-soft); border-radius: var(--radius-sm); font-size: var(--text-sm); }
.error { margin-bottom: var(--space-4); padding: var(--space-3); color: var(--danger); background: var(--danger-soft); border-radius: var(--radius-sm); }
.how { margin-top: var(--space-6); }
.how h3 { margin: 0 0 var(--space-2); font-size: var(--text-md); }
.how ol { display: grid; gap: var(--space-2); margin: 0 0 var(--space-3); padding-left: var(--space-6); font-size: var(--text-sm); }
.how p { color: var(--text-muted); font-size: var(--text-sm); }

footer { border-top: var(--border-width) solid var(--border); }
.foot { max-width: var(--content-max); margin: 0 auto; padding: var(--space-6); color: var(--text-muted); font-size: var(--text-sm); }

@media (min-width: 640px) {
  .rows-table li { grid-template-columns: var(--label-width) minmax(0, 1fr); column-gap: var(--space-4); align-items: baseline; }
}
@media (min-width: 960px) {
  .layout { grid-template-columns: minmax(0, 1fr) var(--panel-width); grid-template-areas: "intro panel" "details panel"; column-gap: var(--space-12); align-items: start; }
  .panel { position: sticky; top: var(--space-6); }
}
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}
`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** JSON that is safe inside a script element: nothing in it can close the tag. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const INTRO = `<section class="intro">
<h1>Connect KaziScout to Claude</h1>
<p>KaziScout reads job boards and employer career pages, scores each posting from 1 to 5 against your CV, and keeps track of your applications. Connected to Claude, it lets Claude search, judge postings and draft applications from your own data. It never applies for you; you press Submit.</p>
<p>Remote jobs that are closed to the country you live in are marked down, and postings that ask applicants for money are flagged.</p>
</section>`;

function details(sources: { place: string; names: string[] }[]): string {
  const total = sources.reduce((sum, group) => sum + group.names.length, 0);
  const workflows = PROMPT_MENU.map(
    (workflow) =>
      `<li><strong>${escapeHtml(workflow.title)}</strong><span>${escapeHtml(workflow.description)}</span></li>`,
  ).join('');
  const places = sources
    .map(
      (group) =>
        `<li><strong>${escapeHtml(group.place)}</strong><span>${escapeHtml(group.names.join(', '))}</span></li>`,
    )
    .join('');
  return `<div class="details">
<section aria-labelledby="screens-title">
<h2 id="screens-title">What it looks like</h2>
<p class="section-note">Screens from KaziScout with a sample CV. The postings are real.</p>
<figure class="screen"><img src="/screens/today.webp" width="1240" height="677" alt="KaziScout's Today screen: new postings, each with a score out of 5, its board and how long ago it was listed."><figcaption>New postings, each scored from 1 to 5 against the CV.</figcaption></figure>
<figure class="screen"><img src="/screens/weak-match.webp" width="1240" height="605" loading="lazy" alt="A remote posting limited to the US, scored 2 of 5 for someone in Kenya. Location shows 0 percent and the gap reads: Remote, but limited to US Only."><figcaption>A remote job open only in the US scores 2 of 5 for someone in Kenya.</figcaption></figure>
</section>
<section aria-labelledby="menu-title">
<h2 id="menu-title">What Claude can do with it</h2>
<p class="section-note">These appear in Claude’s prompt menu once the connector is added. You can also ask in your own words.</p>
<ul class="rows">${workflows}</ul>
</section>
<section aria-labelledby="sources-title">
<h2 id="sources-title">Where it looks</h2>
<p class="section-note">${total} sources, each read through its public feed or API.</p>
<ul class="rows rows-table">${places}</ul>
</section>
</div>`;
}

const DETAILS = details(sourcesByPlace(loadBoards()));

const PRIVATE_NOTE = `<p class="fine">Your KaziScout has its own database. Other people who connect cannot see your CV or your tracker.</p>`;

const HOW_TO_ADD = `<div class="how">
<h3>Add it to Claude</h3>
<ol>
<li><strong>claude.ai or Claude Desktop:</strong> Settings, then Connectors, then Add custom connector. Name it KaziScout and paste the address.</li>
<li><strong>Claude Code:</strong> <code>claude mcp add --transport http kaziscout &lt;address&gt;</code></li>
</ol>
<p>Then start a chat and say “Set up KaziScout with my CV”, and paste your CV.</p>
</div>`;

function page(options: { title: string; panel: string; scripts?: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(options.title)} · KaziScout for Claude</title><meta name="description" content="Connect KaziScout, an open-source job-search agent, to Claude."><link rel="icon" href="${FAVICON}"><style>${STYLE}</style></head><body>
<header class="topbar"><div class="bar"><a class="brand" href="/"><img src="${FAVICON}" alt="" width="32" height="32">KaziScout <span class="brand-for">for Claude</span></a><a class="source" href="${PROJECT_URL}">Source code</a></div></header>
<main class="layout">${INTRO}${options.panel}${DETAILS}</main>
<footer><p class="foot">KaziScout is open source under the GNU AGPL 3.0. <a href="${PROJECT_URL}">Source code on GitHub</a>.</p></footer>
${options.scripts ?? ''}</body></html>`;
}

/** Local mode, for a server on this computer only: sign-up by name, no account provider. */
export function joinForm(options: { error?: string; name?: string } = {}): string {
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : '';
  return page({
    title: 'Get your connector',
    panel: `<aside class="panel" aria-labelledby="panel-title">
<h2 id="panel-title">Get your connector</h2>
${error}
<form method="post" action="/join">
<label>Your name<input name="name" required maxlength="80" autocomplete="name" value="${escapeHtml(options.name ?? '')}"></label>
<button type="submit" class="wide">Create my connector</button>
</form>
${PRIVATE_NOTE}
</aside>`,
  });
}

/** Local mode: shown once after sign-up. The connector address holds the person's token. */
export function joinDone(options: { name: string; connectorUrl: string }): string {
  return page({
    title: 'Your connector',
    panel: `<aside class="panel" aria-labelledby="panel-title">
<h2 id="panel-title">Your connector, ${escapeHtml(options.name)}</h2>
<p class="note">This address works like a password, and it is shown only once. Copy it now.</p>
<span class="secret">${escapeHtml(options.connectorUrl)}</span>
${HOW_TO_ADD}
${PRIVATE_NOTE}
</aside>`,
  });
}

/** Clerk's sign-in, dressed in KaziScout's tokens and sitting flat inside the panel. */
function clerkAppearance() {
  const flat = { boxShadow: 'none', border: 'none', borderRadius: '0', background: 'transparent' };
  // Clerk draws control edges faintly, under a [data-variant] rule that outranks plain element
  // styles; !important lets these edges meet the 3:1 contrast that inputs and buttons need.
  const important = (value: string) => `${value} !important`;
  const edge = (colour: string) => important(`${tokenValue('--border-width')} solid ${colour}`);
  const ring = {
    boxShadow: important(`0 0 0 ${tokenValue('--focus-width')} ${tokenValue('--focus-ring')}`),
  };
  const control = { border: edge(tokenValue('--border-strong')), boxShadow: important('none') };
  return {
    variables: {
      colorPrimary: tokenValue('--primary'),
      colorPrimaryForeground: tokenValue('--primary-fg'),
      colorDanger: tokenValue('--danger'),
      colorSuccess: tokenValue('--success'),
      colorWarning: tokenValue('--warning'),
      colorNeutral: tokenValue('--text'),
      colorForeground: tokenValue('--text'),
      colorMutedForeground: tokenValue('--text-muted'),
      colorBackground: tokenValue('--surface'),
      colorInput: tokenValue('--surface'),
      colorInputForeground: tokenValue('--text'),
      colorBorder: tokenValue('--border-strong'),
      colorRing: tokenValue('--focus-ring'),
      fontFamily: tokenValue('--font-sans'),
      fontFamilyButtons: tokenValue('--font-sans'),
      fontSize: tokenValue('--text-sm'),
      borderRadius: tokenValue('--radius-sm'),
    },
    options: {
      logoPlacement: 'none',
      socialButtonsVariant: 'blockButton',
      shimmer: false,
      unsafe_disableDevelopmentModeWarnings: true,
    },
    elements: {
      rootBox: { width: '100%' },
      cardBox: { ...flat, width: '100%', maxWidth: 'none' },
      card: { ...flat, padding: '0' },
      footer: { ...flat },
      formFieldInput: {
        ...control,
        '&[data-feedback="error"]': { border: edge(tokenValue('--danger')) },
        '&:focus': ring,
      },
      socialButtonsBlockButton: {
        ...control,
        '&:hover': { background: important(tokenValue('--surface-sunken')) },
        '&:focus-visible': ring,
      },
      formButtonPrimary: {
        boxShadow: important('none'),
        '&::after': { backgroundImage: important('none') },
        '&:hover': { background: important(tokenValue('--primary-hover')) },
        '&:focus-visible': ring,
      },
    },
  };
}

// Runs in the browser. Plain string concatenation, so nothing here is read as a template.
const CLERK_SCRIPT = `
(function () {
  var config = JSON.parse(document.getElementById('kazi-config').textContent);
  var signInMounted = false;
  function el(id) { return document.getElementById(id); }
  function say(text, kind) {
    var box = el('result');
    box.textContent = '';
    var line = document.createElement('p');
    line.className = kind || 'hint';
    line.textContent = text;
    box.appendChild(line);
  }
  function render() {
    var clerk = window.Clerk;
    var user = clerk.user;
    el('signed-out').hidden = Boolean(user);
    el('signed-in').hidden = !user;
    if (user) {
      el('sign-in-loading').hidden = true;
      el('who').textContent = user.fullName || (user.primaryEmailAddress && user.primaryEmailAddress.emailAddress) || 'you';
      if (signInMounted) { clerk.unmountSignIn(el('sign-in')); signInMounted = false; }
    } else if (!signInMounted) {
      clerk.mountSignIn(el('sign-in'), { withSignUp: true });
      signInMounted = true;
    }
  }
  function showConnector(url) {
    var box = el('result');
    box.textContent = '';
    var note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'This address works like a password, and it is shown only once. Copy it now.';
    var row = document.createElement('div');
    row.className = 'address';
    var secret = document.createElement('code');
    secret.className = 'secret';
    secret.textContent = url;
    var copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy';
    copy.addEventListener('click', function () {
      navigator.clipboard.writeText(url).then(function () { copy.textContent = 'Copied'; }, function () { copy.textContent = 'Select it and copy'; });
    });
    row.appendChild(secret);
    row.appendChild(copy);
    box.appendChild(note);
    box.appendChild(row);
    el('create').hidden = true;
    el('create-hint').hidden = true;
    el('how-to-add').hidden = false;
  }
  function loadFailed() {
    el('sign-in-loading').hidden = true;
    el('load-error').hidden = false;
  }
  new MutationObserver(function (changes, observer) {
    if (el('sign-in').childElementCount) { el('sign-in-loading').hidden = true; observer.disconnect(); }
  }).observe(el('sign-in'), { childList: true, subtree: true });
  // Both Clerk scripts have run by the window's load event; one missing means it did not load.
  window.addEventListener('load', function () {
    if (!window.Clerk || !window.__internal_ClerkUICtor) return loadFailed();
    // Clerk v6 ships its sign-in screens separately, in ui.browser.js.
    window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor }, appearance: config.appearance, telemetry: false }).then(function () {
      window.Clerk.addListener(render);
      render();
    }, loadFailed);
  });
  el('create').addEventListener('click', function () {
    var button = el('create');
    button.disabled = true;
    say('Creating your connector…');
    window.Clerk.session.getToken().then(function (token) {
      return fetch('/connector', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (body) {
        if (!response.ok) throw new Error((body.error && body.error.message) || 'Something went wrong. Please try again.');
        showConnector(body.data.connectorUrl);
      });
    }).catch(function (error) {
      say(error.message || 'Something went wrong. Please try again.', 'error');
    }).then(function () { button.disabled = false; });
  });
  el('sign-out').addEventListener('click', function () {
    el('result').textContent = '';
    el('how-to-add').hidden = true;
    el('create').hidden = false;
    el('create-hint').hidden = false;
    window.Clerk.signOut();
  });
})();
`;

// The page's one inline script is allowed by its hash, so no other inline script can run.
const CLERK_SCRIPT_HASH = `'sha256-${createHash('sha256').update(CLERK_SCRIPT).digest('base64')}'`;
const TURNSTILE = 'https://challenges.cloudflare.com';

/**
 * The Content-Security-Policy for these pages. Local mode runs no script at all. Hosted mode
 * allows what Clerk's CSP guide lists: its Frontend API, its image host, and Cloudflare's bot
 * check on sign-up. Clerk writes its own styles at run time, so inline styles stay allowed.
 */
export function pageSecurityPolicy(frontendApi?: string): string {
  const clerk = frontendApi ? `https://${frontendApi}` : undefined;
  return [
    "default-src 'none'",
    clerk ? `script-src ${CLERK_SCRIPT_HASH} ${clerk} ${TURNSTILE}` : "script-src 'none'",
    "style-src 'unsafe-inline'",
    clerk ? "img-src 'self' data: https://img.clerk.com" : "img-src 'self' data:",
    clerk ? `connect-src 'self' ${clerk}` : "connect-src 'none'",
    ...(clerk ? [`frame-src ${TURNSTILE}`, "worker-src 'self' blob:"] : []),
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Hosted mode: sign in with Clerk, then make a personal connector address. */
export function clerkPage(options: { publishableKey: string; frontendApi: string }): string {
  const host = `https://${options.frontendApi}/npm`;
  const uiSrc = `${host}/@clerk/ui@1/dist/ui.browser.js`;
  const src = `${host}/@clerk/clerk-js@6/dist/clerk.browser.js`;
  return page({
    title: 'Get your connector',
    panel: `<aside class="panel" aria-labelledby="panel-title">
<h2 id="panel-title">Get your connector</h2>
<ol class="steps">
<li>Sign in with Google or your email.</li>
<li>Create your connector address and copy it.</li>
<li>Paste it into Claude as a custom connector.</li>
</ol>
<p class="error" id="load-error" role="alert" hidden>Sign-in could not load. Check your connection and refresh the page.</p>
<noscript><p class="error">This page needs JavaScript to sign you in.</p></noscript>
<div id="signed-out">
<div class="skeleton" id="sign-in-loading" aria-hidden="true"><span></span><span></span><span></span></div>
<div id="sign-in"></div>
</div>
<div id="signed-in" hidden>
<p class="signed-as">Signed in as <strong id="who"></strong>. <button type="button" class="link" id="sign-out">Sign out</button></p>
<button type="button" class="wide" id="create">Create my connector address</button>
<p class="hint" id="create-hint">A new address switches off the old one, so you can replace a lost address at any time.</p>
<div id="result" aria-live="polite"></div>
<div id="how-to-add" hidden>${HOW_TO_ADD}</div>
</div>
${PRIVATE_NOTE}
</aside>`,
    scripts: `<script type="application/json" id="kazi-config">${scriptJson({ appearance: clerkAppearance() })}</script>
<script>${CLERK_SCRIPT}</script>
<script src="${escapeHtml(uiSrc)}" crossorigin="anonymous"></script>
<script src="${escapeHtml(src)}" data-clerk-publishable-key="${escapeHtml(options.publishableKey)}" crossorigin="anonymous"></script>`,
  });
}
