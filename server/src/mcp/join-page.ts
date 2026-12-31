import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The web app's own design tokens, so this page matches KaziScout without copying values.
const TOKENS = readFileSync(
  fileURLToPath(new URL('../../../web/src/styles/tokens.css', import.meta.url)),
  'utf8',
);

const STYLE = `${TOKENS}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--text); font: var(--text-md)/var(--leading-body) var(--font-sans); }
header { background: var(--brand-bg); color: var(--brand-fg); padding: var(--space-4) var(--space-6); font-weight: var(--weight-bold); font-size: var(--text-lg); }
main { max-width: var(--measure); margin: 0 auto; padding: var(--space-8) var(--space-6); }
h1 { font-size: var(--text-2xl); line-height: var(--leading-heading); margin: 0 0 var(--space-4); }
h2 { font-size: var(--text-lg); line-height: var(--leading-heading); margin: var(--space-6) 0 var(--space-2); }
p, li { color: var(--text-muted); }
form { display: grid; gap: var(--space-4); margin-top: var(--space-6); }
label { display: grid; gap: var(--space-1); font-weight: var(--weight-medium); }
input { font: inherit; min-height: var(--target-min); padding: var(--space-2) var(--space-3); border: var(--border-width) solid var(--border-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--text); }
button { font: inherit; font-weight: var(--weight-medium); min-height: var(--target-min); padding: var(--space-2) var(--space-4); border: 0; border-radius: var(--radius-sm); background: var(--primary); color: var(--primary-fg); cursor: pointer; justify-self: start; }
button:hover { background: var(--primary-hover); }
button:disabled { opacity: 0.6; cursor: progress; }
button.quiet { background: transparent; color: var(--text-muted); border: var(--border-width) solid var(--border); }
:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: 2px; }
code, .secret { font-family: var(--font-mono); font-size: var(--text-sm); background: var(--surface-sunken); border-radius: var(--radius-sm); padding: var(--space-1) var(--space-2); overflow-wrap: anywhere; }
.secret { display: block; padding: var(--space-3); color: var(--text); margin: var(--space-2) 0; }
.error { background: var(--danger-soft); color: var(--danger); padding: var(--space-3); border-radius: var(--radius-sm); }
.note { background: var(--warning-soft); color: var(--warning); padding: var(--space-3); border-radius: var(--radius-sm); }
.actions { display: flex; gap: var(--space-3); flex-wrap: wrap; margin-top: var(--space-4); }
`;

const INTRO = `<h1>Your job search, inside Claude</h1>
<p>KaziScout reads job boards and employer career pages across Africa and beyond, and keeps your jobs, CV and applications. Connect it to Claude and ask things like “what are my best matches today?” or “should I apply to this one?”. Claude judges each job against your CV and helps you write the application. You still press Submit yourself.</p>
<p>Each person gets their own private KaziScout. Nobody else can see your CV or your tracker.</p>`;

const HOW_TO_ADD = `<h2>Add it to Claude</h2>
<ul>
<li><strong>claude.ai or Claude Desktop:</strong> Settings → Connectors → Add custom connector, then paste the address.</li>
<li><strong>Claude Code:</strong> run <code>claude mcp add --transport http kaziscout &lt;your address&gt;</code></li>
</ul>
<p>Then ask Claude: “Set up KaziScout with my CV”, and paste your CV.</p>`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} · KaziScout for Claude</title><style>${STYLE}</style></head><body><header>KaziScout for Claude</header><main>${body}</main></body></html>`;
}

/** Local mode, for a server on this computer only: sign-up by name, no account provider. */
export function joinForm(options: { error?: string; name?: string } = {}): string {
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : '';
  return page(
    'Get your connector',
    `${INTRO}
${error}
<form method="post" action="/join">
<label>Your name<input name="name" required maxlength="80" autocomplete="name" value="${escapeHtml(options.name ?? '')}"></label>
<button type="submit">Create my connector</button>
</form>`,
  );
}

/** Local mode: shown once after sign-up. The connector address holds the person's token. */
export function joinDone(options: { name: string; connectorUrl: string }): string {
  return page(
    'Your connector',
    `<h1>Welcome, ${escapeHtml(options.name)}</h1>
<p class="note">This address works like a password, and it is shown only once. Copy it now.</p>
<span class="secret">${escapeHtml(options.connectorUrl)}</span>
${HOW_TO_ADD}`,
  );
}

// Runs in the browser. Plain string concatenation, so nothing here is read as a template.
const CLERK_SCRIPT = `
(function () {
  var signInMounted = false;
  function el(id) { return document.getElementById(id); }
  function say(text, kind) {
    var box = el('result');
    box.textContent = '';
    var line = document.createElement('p');
    if (kind) line.className = kind;
    line.textContent = text;
    box.appendChild(line);
  }
  function render() {
    var clerk = window.Clerk;
    var user = clerk.user;
    el('signed-out').hidden = Boolean(user);
    el('signed-in').hidden = !user;
    if (user) {
      el('who').textContent = user.fullName || (user.primaryEmailAddress && user.primaryEmailAddress.emailAddress) || 'you';
      if (signInMounted) { clerk.unmountSignIn(el('sign-in')); signInMounted = false; }
    } else if (!signInMounted) {
      clerk.mountSignIn(el('sign-in'));
      signInMounted = true;
    }
  }
  function showConnector(url) {
    var box = el('result');
    box.textContent = '';
    var note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'This address works like a password, and it is shown only once. Copy it now.';
    var secret = document.createElement('span');
    secret.className = 'secret';
    secret.textContent = url;
    var copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy address';
    copy.addEventListener('click', function () {
      navigator.clipboard.writeText(url).then(function () { copy.textContent = 'Copied'; }, function () { copy.textContent = 'Select the address and copy it'; });
    });
    box.appendChild(note);
    box.appendChild(secret);
    box.appendChild(copy);
    el('how-to-add').hidden = false;
  }
  window.kaziStart = function () {
    // Clerk v6 ships its sign-in screens separately; ui.browser.js registers them first.
    window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } }).then(function () {
      window.Clerk.addListener(render);
      render();
    }, function () {
      el('load-error').hidden = false;
    });
  };
  window.kaziLoadFailed = function () { el('load-error').hidden = false; };
  document.addEventListener('DOMContentLoaded', function () {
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
    el('sign-out').addEventListener('click', function () { window.Clerk.signOut(); el('result').textContent = ''; el('how-to-add').hidden = true; });
  });
})();
`;

/** Hosted mode: sign in with Clerk, then make a personal connector address. */
export function clerkPage(options: { publishableKey: string; frontendApi: string }): string {
  const host = `https://${options.frontendApi}/npm`;
  const uiSrc = `${host}/@clerk/ui@1/dist/ui.browser.js`;
  const src = `${host}/@clerk/clerk-js@6/dist/clerk.browser.js`;
  return page(
    'Get your connector',
    `${INTRO}
<p class="error" id="load-error" role="alert" hidden>Sign-in could not load. Check your connection and refresh the page.</p>
<noscript><p class="error">This page needs JavaScript to sign you in.</p></noscript>
<section id="signed-out"><h2>Sign in to get your connector</h2><div id="sign-in"></div></section>
<section id="signed-in" hidden>
<p>Signed in as <strong id="who"></strong>.</p>
<button type="button" id="create">Create my connector address</button>
<p>Making a new address switches off any address you made before, so you can always replace a lost one.</p>
<div id="result" aria-live="polite"></div>
<div id="how-to-add" hidden>${HOW_TO_ADD}</div>
<div class="actions"><button type="button" class="quiet" id="sign-out">Sign out</button></div>
</section>
<script>${CLERK_SCRIPT}</script>
<script src="${escapeHtml(uiSrc)}" crossorigin="anonymous" onerror="kaziLoadFailed()"></script>
<script src="${escapeHtml(src)}" data-clerk-publishable-key="${escapeHtml(options.publishableKey)}" crossorigin="anonymous" onload="kaziStart()" onerror="kaziLoadFailed()"></script>`,
  );
}
