// The band layout's pages, and the one read path every door shares.
//
// `site.layout: band` (worker/src/settings.js). The Worker renders the pages
// made from the content per viewer, from the live version (version.js), and
// wraps the pages Eleventy built (admin, design, notifications) in the same
// layout. `site.layout: classic` never reaches this file.
//
// ⚠️ viewEnv() is THE read path. It hands a handler an `ASSETS` whose
// /manifest.json, /sections.json and /source/... are the live version AS THIS
// VIEWER MAY SEE IT. Pages, /api/, /mcp, /connect and the assistant all read
// content through it, so a members-only document is removed in one place
// (forViewer) and a door added later inherits that by reading the way the
// others do. A handler that read env.ASSETS directly would see the build.
import { HOST } from './site.generated.js';
import { liveVersion, forViewer, statusOf, sourceByPath, readVersion, liveId, realAssets, markWrapped, isWrapped } from './version.js';
import { canRead, isEditor } from './identity.js';
import { flag } from './flag.js';
import * as R from './render.js';
import { waitsOnAny } from './waits.js';
import { listPeople } from './people.js';
import { tasksOn, taskPages, taskActivity, tasksByQuestion, questionTasksLine, makeTaskHref } from './tasks.js';

export const hostOf = (env) => env.COLLAB_HOST || HOST;
export const isBand = (env) => hostOf(env)?.settings?.layout === 'band';

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
// ⚠️ Every page the Worker renders is per viewer, so none may be cached by
// anything between the Worker and the reader (Databook decision 39).
// ⚠️ In rows mode a contributor's markdown is rendered with its raw HTML for
// every reader, admins included, so no script but the site's own files may run:
// no inline <script>, no on*= handler, no javascript: link. The layout loads
// only /collab.js and /content-editor.js. Git content is reviewed as commits and
// keeps what it has.
export const CSP = "script-src 'self'; object-src 'none'; base-uri 'self'";
const page = (html, status = 200, env = null) => new Response(html, {
  status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    ...(env && hostOf(env).settings.content.source === 'rows' ? { 'content-security-policy': CSP } : {}) } });
const redirect = (to, status = 301) => new Response(null, { status, headers: { location: to, 'cache-control': 'no-store' } });
const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

// What this viewer may see of the live version. Memoized on the request.
const views = new WeakMap();
export async function viewFor(request, env, me) {
  if (views.has(request)) return views.get(request);
  const host = hostOf(env);
  const p = (async () => {
    const version = await liveVersion(env, request, host.settings);
    return version ? { version, view: forViewer(version, env, me) } : null;
  })();
  views.set(request, p);
  return p;
}


function viewAssets(env, request, me) {
  const real = realAssets(env.ASSETS);
  const view = {
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(input, init);
      const p = new URL(req.url).pathname;
      if (p === '/manifest.json' || p === '/sections.json' || p.startsWith('/source/')) {
        const v = await viewFor(request, env, me);
        if (!v) return new Response('no version', { status: 404 });
        if (p === '/manifest.json') return json(v.view.manifest);
        if (p === '/sections.json') return json(v.view.sections || {});
        const text = sourceByPath(v.view, decodeURIComponent(p.slice('/source/'.length)));
        return text == null ? notFound() : new Response(text, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' } });
      }
      if (p.startsWith('/_build/')) return notFound();
      return real ? real.fetch(req) : new Response('no assets bound', { status: 500 });
    },
  };
  markWrapped(view, real);
  return view;
}

// The environment a handler reads content through. Classic: unchanged.
export function viewEnv(request, env, me) {
  if (!isBand(env) || isWrapped(env.ASSETS)) return env;
  return { ...env, ASSETS: viewAssets(env, request, me) };
}

// --- live data the pages show ---------------------------------------------

async function waitingFor(env, m, me) {
  if (!me?.authenticated) return null;
  const mine = m.questions.filter((q) => !q.resolved && !q.hidden && waitsOnAny(q, me.audiences));
  if (!mine.length) return 0;
  const { results } = await env.DB.prepare('SELECT question_id, MAX(created_at) AS latest FROM answers WHERE author_sub = ? GROUP BY question_id')
    .bind(me.sub).all().catch(() => ({ results: [] }));
  const opened = (q) => m.asked_rounds?.[q.asked]?.opened || '1970-01-01T00:00:00.000Z';
  return mine.filter((q) => !(results || []).some((r) => r.question_id === q.id && r.latest >= opened(q))).length;
}

// Who each open question is still waiting on, for the Questions page's "Waiting on"
// menu. The same rule as the badge (waitingFor): addressed to one of the person's
// groups, and no answer from them since the question's round opened.
//
// ⚠️ Only names leave the server. A person is keyed by a hash of their address, never
// the address, and the whole thing is for signed-in viewers only: on a public-read
// site the Questions page is public, and the roster's names are not (tasks.js).
async function personKey(email) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(email).toLowerCase()));
  return 'p' + [...new Uint8Array(buf)].slice(0, 5).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function waitingOn(env, m, me) {
  if (!me?.authenticated) return null;
  const people = (await listPeople(env).catch(() => []))
    .filter((p) => !p.disabled && !p.implicit && (p.audiences || []).length);
  if (!people.length) return null;
  const { results } = await env.DB.prepare(
    'SELECT question_id, author_sub, MAX(created_at) AS latest FROM answers GROUP BY question_id, author_sub')
    .all().catch(() => ({ results: [] }));
  const latest = new Map((results || []).map((r) => [`${r.question_id}\u0000${String(r.author_sub).toLowerCase()}`, r.latest]));
  const opened = (q) => m.asked_rounds?.[q.asked]?.opened || '1970-01-01T00:00:00.000Z';
  const keyed = await Promise.all(people.map(async (p) => ({ p, key: await personKey(p.email) })));
  const byQuestion = new Map();
  const counts = new Map();
  for (const q of m.questions) {
    if (q.resolved || q.hidden) continue;
    const who = keyed.filter(({ p }) => waitsOnAny(q, p.audiences)
      && !((latest.get(`${q.id}\u0000${String(p.email).toLowerCase()}`) || '') >= opened(q)));
    byQuestion.set(q.id, who.map((w) => w.key));
    for (const w of who) counts.set(w.key, (counts.get(w.key) || 0) + 1);
  }
  return { people: keyed.map(({ p, key }) => ({ key, name: p.name, count: counts.get(key) || 0 })), byQuestion };
}

export async function versionsList(env, settings, version, limit = 20) {
  if (settings.content.source !== 'rows') return version ? [{ ...version, live: true }] : [];
  const live = await liveId(env);
  const { results } = await env.DB.prepare('SELECT id, digest, created_at, created_by_name, reason FROM site_versions ORDER BY id DESC LIMIT ?')
    .bind(limit).all().catch(() => ({ results: [] }));
  return (results || []).map((r) => ({ id: r.id, digest: r.digest, published_at: r.created_at, published_by: r.created_by_name, reason: r.reason, live: r.id === live }));
}

// Every comment, oldest first, as a reader gets it, keeping those on a document
// in `docs` (null: all of them) and those on no document.
//
// ⚠️ A reply is on its parent's document. One stored before v1.12.3 has no doc
// of its own and was read as project-wide, so a reply in a members-only thread
// reached anonymous readers; it takes its thread's doc here, and one whose
// thread cannot be found is not shown. ⚠️ Never `author_sub`: it is the
// person's email address. `mine` says what the widget needs, as answers do.
export async function commentsFor(env, me, docs = null) {
  const { results } = await env.DB.prepare(
    'SELECT id, thread, doc, section, parent_id, author_sub, author_name, body, created_at FROM comments ORDER BY created_at').all();
  const rows = results || [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const docOf = (r) => {
    for (const seen = new Set(); r && !r.doc && r.parent_id; r = byId.get(r.parent_id)) {
      if (seen.has(r.id)) return undefined;
      seen.add(r.id);
    }
    return r ? r.doc || null : undefined;
  };
  const out = [];
  for (const r of rows) {
    const doc = docOf(r);
    if (doc === undefined || (doc && docs && !docs.has(doc))) continue;
    out.push({ id: r.id, thread: r.thread, doc, section: r.section, parent_id: r.parent_id,
      author_name: r.author_name, body: r.body, created_at: r.created_at, mine: !!me?.sub && r.author_sub === me.sub });
  }
  return out;
}

async function activityLive(env, settings, version, view, me, request) {
  const ids = new Set(view.manifest.questions.map((q) => q.id));
  const docs = new Set(view.manifest.docs.map((d) => d.slug));
  const [a, c] = await Promise.all([
    env.DB.prepare('SELECT question_id, author_name, body, created_at FROM answers ORDER BY created_at DESC LIMIT 50').all().catch(() => ({ results: [] })),
    commentsFor(env, me, docs).catch(() => []),
  ]);
  return {
    answers: (a.results || []).filter((r) => ids.has(r.question_id)),
    comments: c.slice(-50).reverse(),
    versions: await versionsList(env, settings, version),
    // Absent (not empty) when tasks are off, so Activity offers no Tasks filter.
    ...(tasksOn(env) ? { tasks: await taskActivity(request, env, me) } : {}),
  };
}

// What the questions page and the margin show of tasks: a line per question
// that spawned any, and "Make a task" for an editor. Empty when tasks are off.
async function taskExtras(request, env, me) {
  if (!tasksOn(env)) return {};
  const by = await tasksByQuestion(request, env, me);
  return {
    taskLine: (q) => questionTasksLine(by.get(q.number)),
    makeTask: isEditor(me) ? (q) => `<p class="q-actions"><a class="q-make-task" href="${makeTaskHref(q)}">Make a task</a></p>` : null,
  };
}

// --- the pages --------------------------------------------------------------

export function ctxFor(env, view) {
  const host = hostOf(env);
  return { version: view, project: view.manifest.project || {}, settings: host.settings, navArtifacts: host.nav_artifacts, chat: host.chat, tasks: tasksOn(env) };
}

const docTitle = (view, slug) => view.manifest.docs.find((d) => d.slug === slug)?.title || slug;

// A page of the site for this viewer, or null to fall through to the assets.
export async function bandPage(request, env, me, url) {
  const host = hostOf(env);
  const p = url.pathname;
  if (p.startsWith('/_build/')) return notFound();

  // Databook decision 29: About replaces Start here and the Summary.
  // Decision 35: Decisions are a type of Activity.
  if (p === '/start/' || p === '/start' || p === '/summary/' || p === '/summary') return redirect('/about/');
  if (p === '/decisions/' || p === '/decisions') return redirect('/activity/?type=decisions');

  const pages = ['/', '/about/', '/get-involved/', '/questions/', '/activity/'];
  const v = await viewFor(request, env, me);
  if (!v) return null;
  const { version, view } = v;
  const ctx = ctxFor(env, view);
  const render = (title, body, extra = {}) => page(R.layout(ctx, { path: p, title, body, ...extra }), 200, env);

  if (p === '/manifest.json' || p === '/sections.json' || p.startsWith('/source/')) return viewAssets(env, request, me).fetch(new Request(url));
  // Tasks (tasks.js), when the instance turned them on: null otherwise, and for
  // a task this viewer may not see, so either falls through to a 404.
  const tasks = await taskPages(request, env, me, url,
    (title, body, extra = {}) => R.layout(ctx, { path: p, title, body, ...extra }), (html, code) => page(html, code, env));
  if (tasks) return tasks;
  if (p === '/') return render(view.manifest.project?.name || 'Home', R.homePage(view, { waiting: await waitingFor(env, view.manifest, me) }));
  if (p === '/about/') return render('About', R.aboutPage(view), { doc: 'start' });
  if (p === '/get-involved/') return render('Get involved', R.getInvolvedPage(view, { origin: url.origin, publicRead: flag(env, 'PUBLIC_READ'), joinDomains: (hostOf(env).join || []).map((r) => r.domain).filter(Boolean) }));
  if (p === '/questions/') return render('Questions', R.questionsPage(view, { ...(await taskExtras(request, env, me)), waiting: await waitingOn(env, view.manifest, me) }));
  if (p === '/activity/') return render('Activity', R.activityPage(view, await activityLive(env, host.settings, version, view, me, request), url.searchParams.get('type')));
  if (pages.includes(p + '/')) return redirect(p + '/' + url.search);

  // A document. ⚠️ One that exists but this viewer may not see answers exactly
  // as one that does not exist: a 404 that differs would say it is there.
  const slug = p.replace(/^\/|\/$/g, '');
  const full = version.manifest.docs.find((d) => d.slug === slug && !d.partial);
  if (full) {
    if (!p.endsWith('/')) return redirect(p + '/' + url.search);
    const status = statusOf(version, slug);
    if (!canRead(env, me, { status })) return notFound();
    const d = view.manifest.docs.find((x) => x.slug === slug);
    const crumb = d.type === 'decision' ? { href: '/activity/?type=decisions', label: 'Decisions' }
      : d.type === 'post' ? { href: '/activity/?type=posts', label: 'Activity' } : null;
    return render(d.title, R.docPage(view, slug, await taskExtras(request, env, me)), { doc: slug, status: status === 'published' ? null : status, crumb });
  }
  return null;
}

// A page Eleventy built for the band layout: `<!--collab:band {...}-->` and the
// page's own content. Wrapped here so every page has one layout.
export async function wrapBuilt(response, request, env, me, url) {
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !type.includes('text/html')) return response;
  const text = await response.text();
  const m = text.match(/^<!--collab:band (\{[\s\S]*?\})-->\n?/);
  if (!m) return new Response(text, response);
  const meta = JSON.parse(m[1]);
  const v = await viewFor(request, env, me);
  if (!v) return new Response(text, response);
  return page(R.layout(ctxFor(env, v.view), { path: url.pathname, title: meta.title || '', doc: meta.doc || '', body: text.slice(m[0].length) }), 200, env);
}

// /llms.txt on a public rows instance: built from what an anonymous reader sees.
export async function publicIndexFor(request, env, anon) {
  const v = await viewFor(request, env, anon);
  return v ? R.publicIndex(v.view, hostOf(env).public) : null;
}

export { readVersion };
