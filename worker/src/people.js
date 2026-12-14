// The roster, in the database.
//
// ⚠️ It used to live in site.config.yml. That made access reviewable in a diff,
// and it also put every address in the repository — and, once committed, in its
// history permanently, carried by any clone, fork or extracted template even
// after somebody was removed. Nothing about a person is in git now.
//
// What replaces the diff is `membership_log`: append-only, never updated, shown
// on the admin page. A record after the fact rather than review before it, which
// is the honest trade.

import { HOST } from './site.generated.js';

const ROLES = ['admin', 'contributor', 'user'];

const shape = (row) => ({
  authenticated: true,
  can_write: !row.disabled_at,
  sub: row.email,
  email: row.email,
  name: row.name || row.email,
  role: row.role,
  audiences: JSON.parse(row.audiences || '[]'),
  disabled: !!row.disabled_at,
});

// ⚠️ The root admin is set at deploy and is NOT in the table. It is the
// bootstrap: an empty or lost database must not lock the owner out of their own
// site, and somebody has to be able to add the first person. It is a secret, so
// not even this one address is in the repository.
function rootAdmin(env) {
  const email = String(env.ROOT_ADMIN || '').trim().toLowerCase();
  return email || null;
}

export function isRoot(env, email) {
  const root = rootAdmin(env);
  return !!root && String(email || '').trim().toLowerCase() === root;
}

export async function findByEmail(env, email) {
  const want = String(email || '').trim().toLowerCase();
  if (!want) return null;

  const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(want).first();
  if (row) {
    const person = shape(row);
    // The root admin is an admin whatever the row says, so a mistaken edit
    // cannot demote the only account guaranteed to work.
    return isRoot(env, want) ? { ...person, role: 'admin', can_write: true, disabled: false } : person;
  }

  if (isRoot(env, want)) {
    return {
      authenticated: true, can_write: true, sub: want, email: want,
      name: 'Owner', role: 'admin', audiences: [], disabled: false, root: true,
    };
  }
  return null;
}

// Sign-up by domain (v1.18.0, `auth.join`). ⚠️ Call joinRule only with an
// address a provider has PROVEN -- a sign-in link that reached its inbox, or
// Google with email_verified. It is the project's decision (site.config.yml, in
// a diff), applied to a proven fact; the provider still decides nothing.
export function joinRule(env, email) {
  const at = String(email || '').trim().toLowerCase().split('@');
  if (at.length !== 2 || !at[0] || !at[1]) return null;
  const rules = (env.COLLAB_HOST || HOST).join || [];
  return rules.find((r) => r.domain === at[1]) || null;
}

// Gives a proven address its row, once. A person who already has a row --
// disabled included -- is never touched: disabling somebody must not be undone
// by their signing in again. (Deleting the row would let them rejoin; disable.)
export async function joinByDomain(env, email) {
  const want = String(email || '').trim().toLowerCase();
  const rule = joinRule(env, want);
  if (!rule) return null;
  if (await env.DB.prepare('SELECT email FROM users WHERE email = ?').bind(want).first()) return findByEmail(env, want);
  // ⚠️ users.name is NOT NULL, and OR IGNORE skips a NOT NULL failure as
  // quietly as a duplicate: v1.18.0 passed null here, so no row was ever made
  // and every join ended "Not on this project". Name them from the address
  // (ana.lopez -> Ana Lopez); an admin can rename them on the People page.
  const name = want.split('@')[0].split(/[._-]+/).filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || want;
  await env.DB.prepare(
    'INSERT OR IGNORE INTO users (email, name, role, audiences, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(want, name, rule.role, JSON.stringify(rule.audiences), new Date().toISOString(), `domain:${rule.domain}`).run();
  const person = await findByEmail(env, want);
  if (person) await record(env, want, 'joined', want, `signed in with an address at ${rule.domain}, as ${rule.role}`);
  else console.warn(`[join] no roster row was made for ${want}`);
  return person;
}

export async function listPeople(env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM users ORDER BY (role = \'admin\') DESC, name').all();
  const people = (results || []).map(shape).map((p) => (isRoot(env, p.email) ? { ...p, root: true } : p));
  const root = rootAdmin(env);
  if (root && !people.some((p) => p.email === root)) {
    people.unshift({ email: root, name: 'Owner', role: 'admin', audiences: [], disabled: false, root: true, implicit: true });
  }
  return people;
}

export async function record(env, actor, action, subject, detail) {
  await env.DB.prepare(
    'INSERT INTO membership_log (id, at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), new Date().toISOString(), actor, action, subject, detail || null).run();
}

export async function readLog(env, limit = 200) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM membership_log ORDER BY at DESC LIMIT ?').bind(limit).all();
  return results || [];
}

export function validRole(role) { return ROLES.includes(role); }
export { ROLES };
