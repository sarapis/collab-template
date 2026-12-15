// The band layout (`site.layout: band`), served by the Worker for one viewer.
//
// Each feature HOST-CONTRACT.md Part 2 calls PORTABLE is asserted here as what a
// reader is actually served, and the gate's own detectors run over those pages.
// ⚠️ Most of these are assertions of what a viewer CANNOT see. A layout that
// renders is easy to notice; one that leaks a members-only title into a count
// looks exactly like one that works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { MCP_HANDLERS } from '../src/index.js';
import * as d from '../../test/detectors.js';
import { bandEnv, sampleVersion, get, read, ADMIN, EDITOR, READER, host } from './fixture.js';

const fetch = (env, p, who) => worker.fetch(get(p, who), env);
const html = async (env, p, who) => { const r = await fetch(env, p, who); return { r, body: await r.text() }; };
const CSS = read('design/tokens.css') + read('site/site.css') + read('site/band.css') + read('widget/collab.css');

const plan = (v) => v.manifest.questions.find((q) => q.slug === 'first-audience');

test('Home: the band, the pills, the Tools box, the rail and the version footer', async () => {
  const v = sampleVersion();
  const env = await bandEnv({ version: v });
  const { r, body } = await html(env, '/', ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(body, /<header class="band">/);
  // Home is the project's own page: a breadcrumb there would be one crumb
  // repeating the name right under it. Every other page has one.
  assert.doesNotMatch(body, /class="crumbs"/);
  const doc = (await html(env, '/plan/', ADMIN)).body;
  assert.match(doc, /<nav class="crumbs" aria-label="Breadcrumb"><a href="\/">Sample Project<\/a><span class="crumb-sep" aria-hidden="true">\/<\/span><span aria-current="page">The plan<\/span><\/nav>/);
  const pills = body.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0];
  assert.equal((pills.match(/aria-current="page"/g) || []).length, 1, 'exactly one pill is current');
  assert.match(pills, /href="\/plan\/"/);
  for (const t of ['/about/', '/activity/', '/questions/', '/get-involved/']) assert.match(body, new RegExp(`class="tool" href="${t}"`));
  assert.match(body, /class="rail-docs"[\s\S]*href="\/plan\/"/);
  assert.match(body, new RegExp(`data-digest="${v.digest}"`), 'the footer names the live version’s digest');
  assert.match(body, /from commit <code>abc1234<\/code>/);
});

test('Home counts are the manifest’s, never typed', async () => {
  const v = sampleVersion();
  const { body } = await html(await bandEnv({ version: v }), '/', ADMIN);
  const c = v.manifest.counts;
  assert.match(body, new RegExp(`<strong class="home-figure">${c.open}</strong><span class="counts">open of ${c.visible}</span>`));
  const listed = v.manifest.docs.filter((x) => x.type === 'doc' && !x.partial && !x.menu).length;
  assert.match(body, new RegExp(`${c.questions} questions · ${c.open} open · ${c.resolved} resolved · ${listed} documents?`));
  assert.ok(listed < c.documents, 'the rail counts the listed documents, not every compiled file');
});

test('Home tells a signed-in person how many questions wait on them', async () => {
  const { body } = await html(await bandEnv(), '/', ADMIN);
  // The admin is in `team`, which first-audience is addressed to, and has not answered it.
  assert.match(body, /1 waiting for you/);
});

test('the Tools box starts as project.tools says, with no script', async () => {
  const closed = sampleVersion();
  assert.doesNotMatch((await html(await bandEnv({ version: closed }), '/', ADMIN)).body, /id="tools-check" checked/);
  const open = sampleVersion();
  open.manifest.project.tools = 'open';
  assert.match((await html(await bandEnv({ version: open }), '/', ADMIN)).body, /id="tools-check" checked/);
});

test('About replaces Start here and the Summary; Decisions are Activity', async () => {
  const env = await bandEnv();
  for (const [from, to] of [['/start/', '/about/'], ['/summary/', '/about/'], ['/decisions/', '/activity/?type=decisions']]) {
    const r = await fetch(env, from, ADMIN);
    assert.equal(r.status, 301, from);
    assert.equal(r.headers.get('location'), to, from);
  }
  const { body } = await html(env, '/about/', ADMIN);
  assert.match(body, /<h2 id="where-things-stand">Where things stand<\/h2>/);
  assert.match(body, /aria-current="page" title="About"|href="\/about\/" aria-current="page"/);
});

test('Activity filters by type and tags decisions about the site', async () => {
  const v = sampleVersion();
  v.manifest.project.site_decisions = ['decisions/2026-10-01-one-site'];
  const env = await bandEnv({ version: v });
  const all = (await html(env, '/activity/', ADMIN)).body;
  const kinds = new Set([...all.matchAll(/data-type="(\w+)"/g)].map((m) => m[1]));
  for (const k of ['decisions', 'posts', 'questions', 'updates']) assert.ok(kinds.has(k), `the unfiltered feed has ${k}`);
  const only = (await html(env, '/activity/?type=decisions', ADMIN)).body;
  const types = [...only.matchAll(/data-type="(\w+)"/g)].map((m) => m[1]);
  assert.ok(types.length > 0, 'the filter kept something');
  assert.deepEqual([...new Set(types)], ['decisions']);
  assert.match(only, /<span class="tag">About this site<\/span>/);
  assert.match(only, /href="\/activity\/\?type=decisions" aria-pressed="true"/);
});

test('Activity carries answers and comments, credited, from the database', async () => {
  const v = sampleVersion();
  const env = await bandEnv({ version: v });
  await env.DB.prepare('INSERT INTO answers (id, question_id, author_sub, author_name, body, created_at, revision_count) VALUES (?, ?, ?, ?, ?, ?, 0)')
    .bind('a1', plan(v).id, READER, 'Reader Person', 'The team first.', '2026-10-05T00:00:00Z').run();
  const { body } = await html(env, '/activity/?type=answers', ADMIN);
  assert.match(body, /Reader Person on <a href="\/questions\/#q1">Q1<\/a>/);
  assert.match(body, /The team first\./);
});

test('question topics carry their names, in the order declared', async () => {
  const v = sampleVersion();
  v.manifest.project.groups = [{ key: 'scope', label: 'Scope and audience' }];
  const { body } = await html(await bandEnv({ version: v }), '/questions/', ADMIN);
  assert.match(body, /<h2 id="g-scope">Scope and audience<\/h2>/);
});

test('Get involved: the project’s own words, then the ways in this Worker offers', async () => {
  const { body } = await html(await bandEnv(), '/get-involved/', ADMIN);
  assert.match(body, /<h2 id="ways-in">Ways in<\/h2>/);
  assert.match(body, /https:\/\/collab\.test\/mcp/);
  assert.match(body, /https:\/\/collab\.test\/connect/);
  assert.match(body, /href="\/auth\/login"/);
  assert.match(body, /Access is by invitation/, 'without auth.join, by invitation');
  assert.doesNotMatch(body, /Claude Desktop use this site/, 'the desktop app cannot send a token; it uses /connect');
});

test('Get involved: a site that lets a domain join says so', async () => {
  const env = await bandEnv();
  env.COLLAB_HOST = { ...env.COLLAB_HOST, join: [{ domain: 'example.org', role: 'user' }] };
  const { body } = await html(env, '/get-involved/', ADMIN);
  assert.match(body, /Anyone with an <strong>@example\.org<\/strong> address can sign in and is added the first time they do\. Anyone else is by invitation/);
});

test('a page Eleventy built is wrapped in the same layout', async () => {
  const env = await bandEnv({ pages: { '/admin/people/': '<!--collab:band {"title":"People","doc":""}-->\n<h1>People</h1><h2 id="who">Who</h2>' } });
  const { body } = await html(env, '/admin/people/', ADMIN);
  assert.match(body, /<header class="band">/);
  assert.match(body, /<main><h1>People<\/h1>/);
  assert.match(body, /<a href="#who">Who<\/a>/, 'its contents list is made from its headings');
  assert.match(body, /<span aria-current="page">People<\/span>/);
});

test('the build’s version file is never served, to anyone', async () => {
  const env = await bandEnv({ publicRead: true });
  for (const who of [null, ADMIN]) assert.equal((await fetch(env, '/_build/version.json', who)).status, 404);
});

test('a private band site still sends a stranger to sign in', async () => {
  const r = await fetch(await bandEnv(), '/plan/', null);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^\/auth\/login/);
});

// --- the per-item gate --------------------------------------------------------

async function membersOnly() {
  const v = sampleVersion();
  v.statuses = { plan: 'members' };
  const env = await bandEnv({ version: v, publicRead: true });
  await env.DB.prepare('INSERT INTO answers (id, question_id, author_sub, author_name, body, created_at, revision_count) VALUES (?, ?, ?, ?, ?, ?, 0)')
    .bind('a1', plan(v).id, READER, 'Reader', 'SECRET-ANSWER', '2026-10-05T00:00:00Z').run();
  return { v, env };
}
const SENTINEL = 'Who is the first reader this site has to serve';

test('members-only: a stranger is answered exactly as for a page that does not exist', async () => {
  const { env } = await membersOnly();
  const hidden = await fetch(env, '/plan/', null);
  const missing = await fetch(env, '/no-such-page/', null);
  assert.equal(hidden.status, 404);
  assert.equal(hidden.headers.get('cache-control'), 'no-store');
  assert.equal(await hidden.text(), await missing.text());
});

test('members-only: no page, list, count or file tells a stranger it exists', async () => {
  const { v, env } = await membersOnly();
  for (const p of ['/', '/questions/', '/activity/', '/about/', '/get-involved/', '/manifest.json', '/sections.json']) {
    const body = await (await fetch(env, p, null)).text();
    assert.ok(!body.includes(SENTINEL), `${p} carries the members-only question`);
    assert.ok(!body.includes('The plan'), `${p} names the members-only document`);
    assert.ok(!body.includes('SECRET-ANSWER'), `${p} carries an answer to it`);
  }
  const m = await (await fetch(env, '/manifest.json', null)).json();
  assert.equal(m.counts.questions, 0, 'the counts are the stranger’s, recomputed');
  assert.ok(v.manifest.counts.questions > 0, 'and the unfiltered count was not zero');
  assert.equal((await fetch(env, '/source/plan.md', null)).status, 404);
});

test('members-only: the API refuses a stranger its answers and comments', async () => {
  const { v, env } = await membersOnly();
  await env.DB.prepare('INSERT INTO comments (id, thread, doc, author_sub, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('c1', 'general', 'plan', READER, 'Reader', 'SECRET-COMMENT', '2026-10-05T00:00:00Z').run();
  const a = await (await fetch(env, `/api/answers?q=${encodeURIComponent(plan(v).id)}`, null)).json();
  assert.deepEqual(a.answers, {});
  const c = await (await fetch(env, '/api/comments?doc=plan', null)).json();
  assert.ok(!JSON.stringify(c).includes('SECRET-COMMENT'));
});

test('members-only: MCP does not list it, read it or quote it to a stranger', async () => {
  const { env } = await membersOnly();
  const call = async (name, args) => {
    const req = new Request('https://collab.test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return JSON.stringify(await (await handleMcp(req, env, { authenticated: false, can_write: false, audiences: [] }, MCP_HANDLERS)).json());
  };
  assert.ok(!(await call('list_documents', {})).includes('"plan"'));
  assert.ok(!(await call('read_document', { slug: 'plan' })).includes(SENTINEL));
  assert.ok(!(await call('list_questions', {})).includes('SECRET-ANSWER'));
});

test('members-only: MCP reads the live version, so a member is shown it', async () => {
  // The other half of the test above: a stranger seeing nothing must be the
  // filter working, not MCP failing to read anything at all.
  const { env } = await membersOnly();
  const req = new Request('https://collab.test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_document', arguments: { slug: 'plan' } } }) });
  const me = { authenticated: true, can_write: true, sub: READER, audiences: [] };
  assert.ok(JSON.stringify(await (await handleMcp(req, env, me, MCP_HANDLERS)).json()).includes(SENTINEL));
});

// v1.12.3: a reply was stored with no doc and read as project-wide, and MCP
// list_comments read every row unfiltered.
const mcpCall = async (env, me, name, args = {}) => {
  const req = new Request('https://collab.test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  return JSON.stringify(await (await handleMcp(req, env, me, MCP_HANDLERS)).json());
};
const STRANGER = { authenticated: false, can_write: false, audiences: [] };

test('members-only: a comment on it, or a reply in its thread, reaches no stranger by any door', async () => {
  const { env } = await membersOnly();
  await env.DB.prepare('INSERT INTO comments (id, thread, doc, author_sub, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('c1', 'general', 'plan', READER, 'Reader', 'SECRET-COMMENT', '2026-10-05T00:00:00Z').run();
  // A reply stored before v1.12.3: no doc of its own.
  await env.DB.prepare('INSERT INTO comments (id, thread, doc, parent_id, author_sub, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('c2', 'general', null, 'c1', ADMIN, 'Admin', 'SECRET-OLD-REPLY', '2026-10-05T00:01:00Z').run();
  // A reply posted now, through the API, as a widget would.
  const posted = await worker.fetch(new Request('https://collab.test/api/comments', { method: 'POST',
    headers: { cookie: `collab_session=${READER}`, 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'SECRET-NEW-REPLY', parent_id: 'c1' }) }), env);
  assert.equal(posted.status, 201);
  assert.equal((await env.DB.prepare("SELECT doc FROM comments WHERE body = 'SECRET-NEW-REPLY'").first()).doc, 'plan', 'a reply is on its parent’s document');

  const seen = [
    await (await fetch(env, '/api/comments', null)).text(),
    await (await fetch(env, '/api/comments?doc=about', null)).text(),
    await (await fetch(env, '/activity/', null)).text(),
    await mcpCall(env, STRANGER, 'list_comments'),
  ];
  for (const [i, text] of seen.entries()) assert.doesNotMatch(text, /SECRET-/, `door ${i} shows a stranger the members-only thread`);

  // The filter, not an empty table: a member is shown all three.
  const member = await mcpCall(env, { authenticated: true, can_write: true, sub: READER, audiences: [] }, 'list_comments');
  for (const s of ['SECRET-COMMENT', 'SECRET-OLD-REPLY', 'SECRET-NEW-REPLY']) assert.ok(member.includes(s), s);
});

test('comments never carry a commenter’s email address, by the API or MCP', async () => {
  const env = await bandEnv({ publicRead: true });
  await env.DB.prepare('INSERT INTO comments (id, thread, doc, author_sub, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('c1', 'general', null, READER, 'Reader', 'a public remark', '2026-10-05T00:00:00Z').run();
  for (const text of [
    await (await fetch(env, '/api/comments', null)).text(),
    await (await fetch(env, '/api/comments', ADMIN)).text(),
    await mcpCall(env, STRANGER, 'list_comments'),
  ]) {
    assert.match(text, /a public remark/);
    assert.ok(!text.includes(READER) && !text.includes('author_sub'), text);
  }
  const mine = await (await fetch(env, '/api/comments', READER)).json();
  assert.equal(mine.comments[0].mine, true);
  assert.equal((await (await fetch(env, '/api/comments', ADMIN)).json()).comments[0].mine, false);
});

test('an admin reads the Conversation log the admin menu links to, and is told what to fold', async () => {
  const v = sampleVersion();
  const env = await bandEnv({ version: v });
  await env.DB.prepare('INSERT INTO answers (id, question_id, author_sub, author_name, body, created_at, revision_count) VALUES (?, ?, ?, ?, ?, ?, 0)')
    .bind('a1', plan(v).id, READER, 'Reader', 'The team first.', '2026-10-05T00:00:00Z').run();
  assert.equal((await fetch(env, '/api/chat/sessions', ADMIN)).status, 200);
  assert.equal((await fetch(env, '/api/chat/sessions', READER)).status, 403, 'and a reader still is not');
  const n = await (await fetch(env, '/api/notifications', ADMIN)).json();
  assert.ok(n.items.some((i) => i.kind === 'fold'), JSON.stringify(n.items));
});

test('members-only: somebody on the roster sees it, under a banner', async () => {
  const { env } = await membersOnly();
  const { r, body } = await html(env, '/plan/', READER);
  assert.equal(r.status, 200);
  assert.match(body, /class="status-banner members"/);
  assert.ok(body.includes(SENTINEL));
});

test('archived: the address still opens, with a banner, and it has left the menus and lists', async () => {
  const v = sampleVersion();
  v.statuses = { plan: 'archived' };
  const env = await bandEnv({ version: v });
  const { r, body } = await html(env, '/plan/', ADMIN);
  assert.equal(r.status, 200);
  assert.match(body, /class="status-banner archived"/);
  const home = (await html(env, '/', ADMIN)).body;
  assert.doesNotMatch(home.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0], /\/plan\//);
  assert.doesNotMatch(home.match(/<nav class="rail-section"[\s\S]*?<\/nav>/)[0], /\/plan\//);
});

// --- the gate's own detectors, over what the Worker serves -------------------

async function served() {
  const v = sampleVersion();
  v.statuses = {};
  const env = await bandEnv({ version: v });
  const paths = ['/', '/about/', '/get-involved/', '/questions/', '/activity/', '/activity/?type=decisions',
    ...v.manifest.docs.filter((x) => !x.partial && x.slug !== 'start').map((x) => `/${x.slug}/`)];
  return Promise.all(paths.map(async (p) => ({ path: p, html: (await html(env, p, ADMIN)).body })));
}

test('band pages: every class used is styled', async () => {
  const pages = await served();
  assert.ok(pages.length >= 7);
  assert.deepEqual(d.unstyledClasses(pages, CSS), []);
});
test('band pages: the unstyled-class check can see an unstyled band class', () => {
  assert.equal(d.unstyledClasses([{ path: '/', html: '<p class="band-nonsense"></p>' }], CSS).length, 1);
});
test('band pages: in-page anchors all resolve', async () => assert.deepEqual(d.danglingInPageAnchors(await served()), []));
test('band.css uses only tokens the design system defines', () => {
  assert.deepEqual(d.undefinedTokens(read('site/band.css'), read('design/tokens.css')), []);
  assert.equal(d.undefinedTokens('a{color:var(--band-typo)}', read('design/tokens.css')).length, 1);
});
test('band.css hard-codes no colour', () => {
  const css = read('site/band.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) || [], []);
});

test('classic is untouched: without the setting no band page is rendered', async () => {
  const env = await bandEnv();
  env.COLLAB_HOST = host({ layout: 'classic' });
  const r = await fetch(env, '/about/', ADMIN);
  assert.equal(r.status, 404, 'classic serves /about/ from the assets, which have none');
});

test('the bindings are probed for nothing: a runtime-shaped ASSETS serves a signed-in page', async () => {
  // fixture.js rpcBinding: any property the code asks of the binding is a
  // truthy stub that throws when used, as in the Workers runtime.
  const env = await bandEnv();
  assert.equal(typeof env.ASSETS.anything, 'function', 'the test double behaves like a runtime stub');
  for (const p of ['/', '/how-we-work/', '/questions/', '/activity/']) {
    const r = await fetch(env, p.replace('how-we-work', 'plan'), ADMIN);
    assert.equal(r.status, 200, `${p} answered ${r.status}`);
  }
});

test('Activity: a post or decision is titled once, as an h2 that links to it', async () => {
  const { body } = await html(await bandEnv(), '/activity/', ADMIN);
  const main = body.split('<main>')[1].split('</main>')[0];
  assert.equal((main.match(/<h1[\s>]/g) || []).length, 1, 'one h1 on the page');
  assert.match(main, /<h2 class="activity-title"><a href="\/decisions\/2026-10-01-one-site\/">/);
});

test('the Tools box offers the admin pages as icons too, so a closed box still reaches them', async () => {
  const { body } = await html(await bandEnv(), '/', ADMIN);
  const admin = body.split('id="menu-admin"')[1].split('</div>')[0];
  const links = admin.match(/<a class="tool"[\s\S]*?<\/a>/g) || [];
  assert.ok(links.length >= 3);
  for (const l of links) assert.match(l, /<svg class="tool-icon"/, `${l.slice(0, 60)} has no icon`);
});

test('project.pills chooses the header’s pills; unset, every listed document is one', async () => {
  const v = sampleVersion();
  const pillsOf = (b) => [...b.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0].matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pillsOf((await html(await bandEnv({ version: v }), '/', ADMIN)).body), ['/', '/plan/']);
  v.manifest.project.pills = [];
  assert.deepEqual(pillsOf((await html(await bandEnv({ version: v }), '/', ADMIN)).body), ['/'], 'an empty list leaves Home alone');
  v.manifest.project.pills = ['no-such-doc', 'plan'];
  assert.deepEqual(pillsOf((await html(await bandEnv({ version: v }), '/', ADMIN)).body), ['/', '/plan/'], 'a slug that is not a listed document is skipped');
});

test('a pill never names a document this viewer may not see', async () => {
  const v = sampleVersion();
  v.manifest.project.pills = ['plan'];
  v.statuses = { plan: 'members' };
  const env = await bandEnv({ version: v, publicRead: true });
  const body = await (await fetch(env, '/', null)).text();
  assert.doesNotMatch(body.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0], /\/plan\//);
});

test('project.doc_groups groups the documents in the rail and on Home', async () => {
  const v = sampleVersion();
  v.manifest.project.doc_groups = [{ prefix: 'pl', label: 'Plans' }];
  const { body } = await html(await bandEnv({ version: v }), '/', ADMIN);
  assert.match(body, /<p class="menu-head">Plans<\/p><ul class="rail-docs"><li><a href="\/plan\/"/);
  v.manifest.project.doc_groups = [{ prefix: 'runbooks/', label: 'Runbooks' }];
  const none = (await html(await bandEnv({ version: v }), '/', ADMIN)).body;
  assert.match(none, /<p class="menu-head">Documents<\/p>/, 'an empty group is not drawn, and a lone remainder keeps the plain heading');
  assert.doesNotMatch(none, /Runbooks/);
});

// --- header menus (project.header_menus: true) --------------------------------

function menusVersion() {
  const v = sampleVersion();
  // A second and third document, so groups and "More" have something to hold.
  for (const [slug, title] of [['runbooks/one', 'Runbook one'], ['runbooks/two', 'Runbook two'], ['notes', 'Notes']]) {
    v.manifest.docs.push({ slug, title, nav: 50, nav_id: slug, type: 'doc', menu: null, partial: false, date: null, author: null, source: `${slug}.md`, headings: [] });
    v.fragments[slug] = `<h1 id="t">${title}</h1>`;
  }
  Object.assign(v.manifest.project, { header_menus: true, pills: ['plan'], doc_groups: [{ label: 'Runbooks', docs: ['runbooks/two', 'runbooks/one'] }] });
  return v;
}
const navOf = (b) => b.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0];

test('header menus: pills, then a dropdown per group, then More; the rail lists no documents', async () => {
  const { body } = await html(await bandEnv({ version: menusVersion() }), '/', ADMIN);
  const nav = navOf(body);
  assert.match(nav, /<a class="pill" href="\/plan\/">The plan<\/a>/);
  const runbooks = nav.match(/<details class="nav-group"><summary class="pill">Runbooks<\/summary><div class="nav-menu">([\s\S]*?)<\/div><\/details>/);
  assert.ok(runbooks, 'a Runbooks dropdown');
  assert.deepEqual([...runbooks[1].matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['/runbooks/two/', '/runbooks/one/'], 'in the order the group names them');
  assert.match(nav, /<summary class="pill">More<\/summary><div class="nav-menu"><a class="nav-item" href="\/notes\/">Notes<\/a>/);
  assert.doesNotMatch(body, /aria-label="Documents"/, 'the rail does not list them again');
});

test('header menus: every listed document is in the header exactly once', async () => {
  const v = menusVersion();
  const { body } = await html(await bandEnv({ version: v }), '/', ADMIN);
  const hrefs = [...navOf(body).matchAll(/href="\/([^"]+)\/"/g)].map((m) => m[1]);
  for (const d of v.manifest.docs.filter((x) => x.type === 'doc' && !x.partial && !x.menu)) {
    assert.equal(hrefs.filter((h) => h === d.slug).length, 1, `${d.slug} appears once`);
  }
});

test('header menus: the page you are on is marked, in its menu and on its group', async () => {
  const { body } = await html(await bandEnv({ version: menusVersion() }), '/runbooks/one/', ADMIN);
  const nav = navOf(body);
  assert.equal((nav.match(/aria-current="page"/g) || []).length, 1);
  assert.match(nav, /<summary class="pill is-current">Runbooks<\/summary>/);
  assert.match(nav, /<a class="nav-item" href="\/runbooks\/one\/" aria-current="page">/);
});

test('header menus: a members-only document is in no menu for a stranger', async () => {
  const v = menusVersion();
  v.statuses = { 'runbooks/one': 'members' };
  const body = await (await fetch(await bandEnv({ version: v, publicRead: true }), '/', null)).text();
  assert.doesNotMatch(navOf(body), /runbooks\/one/);
  assert.match(navOf(body), /runbooks\/two/);
});

test('header menus are off unless asked for: the rail keeps its documents list', async () => {
  const { body } = await html(await bandEnv(), '/', ADMIN);
  assert.doesNotMatch(body, /nav-group/);
  assert.match(body, /aria-label="Documents"/);
});

// --- Questions: "Waiting on" a person -----------------------------------------

const personOptions = (body) => [...body.matchAll(/<option value="(p[0-9a-f]{10})">([^<]+) \((\d+)\)<\/option>/g)]
  .map((m) => ({ key: m[1], name: m[2], count: Number(m[3]) }));
const waitingPeople = (body, id) => {
  const card = body.match(new RegExp(`<article[^>]*data-question="${id}"[^>]*>`))[0];
  const m = card.match(/data-waiting-people="([^"]*)"/);
  return m ? m[1].split(' ').filter(Boolean) : null;
};
const answer = (env, qid, who, at) => env.DB.prepare(
  'INSERT INTO answers (id, question_id, author_sub, author_name, body, created_at, revision_count) VALUES (?, ?, ?, ?, ?, ?, 0)')
  .bind(crypto.randomUUID(), qid, who, who.split('@')[0], 'An answer.', at).run();

test('Questions: the Waiting on menu names each person with how many questions wait on them', async () => {
  const { body } = await html(await bandEnv(), '/questions/', ADMIN);
  const people = personOptions(body);
  // Assert the menu is THERE before reading anything off it: an absent menu would
  // make every per-person check below pass on nothing.
  assert.match(body, /<select id="q-person">/);
  assert.deepEqual(people.map((p) => [p.name, p.count]).sort(), [['admin', 1], ['editor', 1], ['reader', 1]]);
  const key = Object.fromEntries(people.map((p) => [p.name, p.key]));
  assert.deepEqual(waitingPeople(body, 'sample:first-audience').sort(), [key.admin, key.editor].sort());
  assert.deepEqual(waitingPeople(body, 'sample:success-measure'), [key.reader]);
  // Only names leave the server: no address, in the menu or anywhere on the page.
  assert.doesNotMatch(body, /@example\.org/);
});

test('Questions: answering takes you off a question; an answer to an earlier round does not', async () => {
  const env = await bandEnv();
  await answer(env, 'sample:first-audience', ADMIN, '2026-10-05T00:00:00.000Z');
  // The editor answered before the round opened (2026-10-01): that answered an
  // earlier wording, so the question still waits on them, as the badge says.
  await answer(env, 'sample:first-audience', EDITOR, '2026-09-01T00:00:00.000Z');
  const { body } = await html(env, '/questions/', ADMIN);
  const people = Object.fromEntries(personOptions(body).map((p) => [p.name, p]));
  assert.equal(people.admin.count, 0);
  assert.equal(people.editor.count, 1);
  assert.deepEqual(waitingPeople(body, 'sample:first-audience'), [people.editor.key]);
});

test('Questions: a stranger on a public site sees no roster names', async () => {
  const env = await bandEnv({ publicRead: true });
  const { r, body } = await html(env, '/questions/', null);
  assert.equal(r.status, 200);
  assert.match(body, /data-question="sample:first-audience"/, 'the page must be the worksheet, or this proves nothing');
  assert.doesNotMatch(body, /id="q-person"/);
  assert.doesNotMatch(body, /data-waiting-people=/);
  assert.match(body, /id="q-sort"/);
});

test('MCP: an answer posted as asking back is stored and reported as such', async () => {
  // Real SQLite (fixture.js), so the table, the ON CONFLICT and the read all run.
  const env = await bandEnv();
  const me = { authenticated: true, can_write: true, sub: ADMIN, name: 'admin', role: 'admin', audiences: ['team'] };
  const posted = await mcpCall(env, me, 'post_answer', { slug: 'first-audience', body: 'Which team do you mean?', asks_back: true });
  assert.match(JSON.stringify(posted), /marked as asking back/);
  const read = JSON.stringify(await mcpCall(env, me, 'read_question', { slug: 'first-audience' }));
  assert.match(read, /Which team do you mean\?/);
  assert.match(read, /asks_back[\\":\s]+true/);
});

test('the Home tab names the project once; other pages add it after their own title', async () => {
  const v = sampleVersion();
  const env = await bandEnv({ version: v });
  const name = v.manifest.project.name;
  const home = (await html(env, '/', ADMIN)).body.match(/<title>([^<]*)<\/title>/)[1];
  assert.equal(home, name.replace(/&/g, '&amp;'), 'Home is the project name alone, not "name · name"');
  const plan = (await html(env, '/plan/', ADMIN)).body.match(/<title>([^<]*)<\/title>/)[1];
  assert.match(plan, / · /, 'a document keeps "title · project"');
});

test('project.header_nav replaces the header pills with the links it lists', async () => {
  const v = sampleVersion();
  v.manifest.project.header_nav = [
    { label: 'Home', href: '/' },
    { label: 'Guides', items: [
      { label: 'The plan', href: '/plan/', note: 'What we will build' },
      { label: 'Design', href: '/plan/#design' },
      { label: 'Live site', href: 'https://example.org/', external: true },
    ] },
    { label: 'Elsewhere', href: 'https://example.com/', external: true },
  ];
  const env = await bandEnv({ version: v });
  const nav = (p) => html(env, p, ADMIN).then(({ body }) => body.match(/<nav class="pills"[\s\S]*?<\/nav>/)[0]);
  const plan = await nav('/plan/');
  assert.deepEqual([...plan.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ['/', '/plan/', '/plan/#design', 'https://example.org/', 'https://example.com/'], 'exactly the listed links, in order');
  assert.match(plan, /<summary class="pill is-current">Guides<\/summary>/, 'a dropdown holding the current page is marked');
  assert.match(plan, /<a class="nav-item" href="\/plan\/" aria-current="page">/, 'the exact address is current');
  assert.doesNotMatch(plan, /href="\/plan\/#design"[^>]*aria-current/, 'a #fragment link is never marked by the server');
  assert.match(plan, /<span class="nav-note">What we will build<\/span>/);
  assert.match(plan, /href="https:\/\/example\.org\/" target="_blank" rel="noopener">.*opens in a new tab/, 'external links open in a new tab and say so');
  const home = await nav('/');
  assert.match(home, /<a class="pill" href="\/" aria-current="page">Home<\/a>/);
  assert.match(home, /<summary class="pill">Guides<\/summary>/, 'not marked when none of its links is current');
});

test('project.header_nav is checked: labels, hrefs, and https only when external', async () => {
  const { settingsProblems } = await import('../src/settings.js');
  const ok = { site: { layout: 'band' }, project: { header_nav: [{ label: 'Home', href: '/' }, { label: 'M', items: [{ label: 'X', href: 'https://x.org', external: true }] }] } };
  assert.deepEqual(settingsProblems(ok), []);
  const probs = (nav) => settingsProblems({ site: { layout: 'band' }, project: { header_nav: nav } }).join(' | ');
  assert.match(probs([]), /header_nav is a list/);
  assert.match(probs([{ label: 'A' }]), /no label or href/);
  assert.match(probs([{ label: 'A', href: 'https://x.org' }]), /needs external: true/);
  assert.match(probs([{ label: 'A', href: 'http://x.org', external: true }]), /needs external: true|starts with/);
  assert.match(probs([{ label: 'M', items: [] }]), /dropdown with no label or no items/);
});

test('project.logo is its own link before the name, which stays the link home', async () => {
  const v = sampleVersion();
  const before = (await html(await bandEnv({ version: v }), '/plan/', ADMIN)).body;
  assert.doesNotMatch(before, /band-logo/, 'unset, the header is as before');
  v.manifest.project.logo = { src: '/brand/logo.png', alt: 'Example Org', href: 'https://example.org/' };
  const { body } = await html(await bandEnv({ version: v }), '/plan/', ADMIN);
  assert.match(body, /<a class="band-logo" href="https:\/\/example\.org\/" target="_blank" rel="noopener"><img src="\/brand\/logo\.png" alt="Example Org \(opens in a new tab\)"><\/a><p class="band-name"><a href="\/">/,
    'the logo links where it says, in a new tab when it leaves the site, then the name links home');
  v.manifest.project.logo = { src: '/brand/logo.png', alt: 'Home', href: '/' };
  const inside = (await html(await bandEnv({ version: v }), '/plan/', ADMIN)).body;
  assert.match(inside, /<a class="band-logo" href="\/"><img src="\/brand\/logo\.png" alt="Home"><\/a>/, 'a site path stays in the tab');
  const { settingsProblems } = await import('../src/settings.js');
  const probs = (logo) => settingsProblems({ site: { layout: 'band' }, project: { logo } }).join(' | ');
  assert.equal(probs({ src: '/l.png', alt: 'L' }), '');
  assert.equal(probs({ src: '/l.png', alt: 'L', href: 'https://x.org' }), '');
  assert.match(probs({ src: 'l.png', alt: 'L' }), /project\.logo is/);
  assert.match(probs({ src: '/l.png' }), /project\.logo is/);
  assert.match(probs({ src: '/l.png', alt: 'L', href: 'http://x.org' }), /project\.logo is/);
});
