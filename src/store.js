import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const HANDOFF_DIR = '.handoff';
export const AUTO_DIR = 'auto';
export const NO_GIT_SLUG = 'no-git';
const MAX_SLUG = 60;

/**
 * Branch name -> file-safe slug: lowercase, every run of characters other than a-z and 0-9
 * becomes "-", trimmed, max 60 chars. This is exactly the rule the skills give the agent,
 * so agent-written files and hooks agree. A name with no usable characters (for example an
 * all-CJK branch) gets "branch-" plus a stable hash so two such branches never share a file.
 */
export function slugify(branch) {
  if (branch === null || branch === undefined || branch === '') return NO_GIT_SLUG;
  let slug = String(branch).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) slug = 'branch-' + crypto.createHash('sha1').update(String(branch)).digest('hex').slice(0, 8);
  if (slug.length > MAX_SLUG) slug = slug.slice(0, MAX_SLUG).replace(/-+$/g, '');
  return slug;
}

export function handoffDir(root) {
  return path.join(root, HANDOFF_DIR);
}

export function autoDir(root) {
  return path.join(root, HANDOFF_DIR, AUTO_DIR);
}

export function branchFile(root, slug) {
  return path.join(handoffDir(root), `${slug}.md`);
}

/** ISO timestamp with ":" replaced by "-" so it is valid on Windows. */
export function fileTimestamp(date = new Date()) {
  return date.toISOString().replace(/:/g, '-');
}

export function snapshotFile(root, slug, date = new Date()) {
  return path.join(autoDir(root), `${slug}-${fileTimestamp(date)}.md`);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TS = '(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}(?:\\.\\d+)?Z)';

/** Parse "2026-12-11T17-12-00.123Z" back into a Date. */
export function parseFileTimestamp(ts) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(\.\d+)?Z$/.exec(ts);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${m[5] || ''}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Snapshots for one branch slug, newest first. Exact match only, so "main" never picks up "main-v2". */
export function listSnapshots(root, slug) {
  const dir = autoDir(root);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const re = new RegExp(`^${escapeRe(slug)}-${TS}\\.md$`);
  const out = [];
  for (const name of names) {
    const m = re.exec(name);
    if (!m) continue;
    const date = parseFileTimestamp(m[1]);
    if (date) out.push({ path: path.join(dir, name), name, date });
  }
  return out.sort((a, b) => b.date - a.date || (a.name < b.name ? 1 : -1));
}

/** Every slug that has at least one snapshot. */
export function snapshotSlugs(root) {
  let names;
  try {
    names = fs.readdirSync(autoDir(root));
  } catch {
    return [];
  }
  const re = new RegExp(`^(.+)-${TS}\\.md$`);
  const slugs = new Set();
  for (const name of names) {
    const m = re.exec(name);
    if (m) slugs.add(m[1]);
  }
  return [...slugs];
}

/** Keep the newest `keep` snapshots for a slug, delete the rest. Returns deleted paths. */
export function pruneSnapshots(root, slug, keep = 5) {
  const removed = [];
  for (const s of listSnapshots(root, slug).slice(Math.max(0, keep))) {
    try {
      fs.unlinkSync(s.path);
      removed.push(s.path);
    } catch {
      /* already gone */
    }
  }
  return removed;
}

export function pruneAll(root, keep = 5) {
  return snapshotSlugs(root).flatMap((slug) => pruneSnapshots(root, slug, keep));
}

/** Write via a temp file and rename, so a killed process never leaves half a handoff. */
export function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/** Read "- Date: ..." and "- Branch: ..." from a handoff header. */
export function parseHeader(content) {
  const head = String(content).split(/\r?\n/).slice(0, 15).join('\n');
  const pick = (label) => {
    const m = new RegExp(`^\\s*[-*]?\\s*\\**${label}\\**\\s*:\\s*(.+?)\\s*$`, 'im').exec(head);
    return m ? m[1].replace(/^`|`$/g, '').trim() : null;
  };
  const dateText = pick('Date');
  const date = dateText ? new Date(dateText) : null;
  return {
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    branch: pick('Branch'),
    commit: pick('Commit'),
  };
}

function readAgentFile(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    const content = fs.readFileSync(file, 'utf8');
    const header = parseHeader(content);
    return { kind: 'agent', path: file, content, header, writtenAt: header.date || stat.mtime };
  } catch {
    return null;
  }
}

/**
 * An agent may get the file name wrong (unusual branch names, a typo). If its "Branch:" line
 * names the current branch exactly, it is still this branch's handoff. Newest wins.
 */
function findByBranchHeader(root, branch, skip) {
  if (!branch) return null;
  let names;
  try {
    names = fs.readdirSync(handoffDir(root));
  } catch {
    return null;
  }
  let best = null;
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    const file = path.join(handoffDir(root), name);
    if (file === skip) continue;
    const found = readAgentFile(file);
    if (found && found.header.branch === branch && (!best || found.writtenAt > best.writtenAt)) best = found;
  }
  return best;
}

/**
 * Find the handoff for a branch: the agent-written file first (by name, then by its Branch:
 * line), then the newest auto snapshot. Returns null when none exists.
 */
export function findHandoff(root, slug, branch = null) {
  const agent = branchFile(root, slug);
  const direct = readAgentFile(agent);
  if (direct) return direct;
  const byHeader = findByBranchHeader(root, branch, agent);
  if (byHeader) return byHeader;
  return readNewestSnapshot(root, slug);
}

function readNewestSnapshot(root, slug) {
  const [latest] = listSnapshots(root, slug);
  if (!latest) return null;
  try {
    const content = fs.readFileSync(latest.path, 'utf8');
    return { kind: 'auto', path: latest.path, content, header: parseHeader(content), writtenAt: latest.date };
  } catch {
    return null;
  }
}

/** Writing a handoff and then clearing leaves a snapshot moments later; only a real gap counts as newer work. */
export const NEWER_SNAPSHOT_GRACE_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Decide what the next session should see:
 * - handoff: the agent-written file, or the newest snapshot when there is no usable agent file
 * - newer: a snapshot of work done well after the agent file was written, otherwise null
 * - expired: the newest thing found when everything is older than maxAgeDays
 */
export function resolveHandoff(root, slug, branch = null, { maxAgeDays = Infinity, now = new Date() } = {}) {
  const fresh = (h) => h && now - h.writtenAt <= maxAgeDays * DAY_MS;
  const found = findHandoff(root, slug, branch);
  if (!found) return { handoff: null, newer: null, expired: null };
  if (found.kind === 'auto') {
    return fresh(found) ? { handoff: found, newer: null, expired: null } : { handoff: null, newer: null, expired: found };
  }
  const snapshot = readNewestSnapshot(root, slug);
  // An agent file past its age limit must not hide recent work.
  if (!fresh(found)) {
    return fresh(snapshot) ? { handoff: snapshot, newer: null, expired: null } : { handoff: null, newer: null, expired: found };
  }
  const isNewer = snapshot && snapshot.writtenAt - found.writtenAt > NEWER_SNAPSHOT_GRACE_MS;
  return { handoff: found, newer: isNewer ? snapshot : null, expired: null };
}
