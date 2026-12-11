import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { gitInfo, gitStatus } from './git.js';
import { parseTranscript } from './transcript.js';
import { renderAutoSnapshot, buildInjection, relativeTime } from './render.js';
import { redact } from './redact.js';
import {
  slugify,
  snapshotFile,
  writeAtomic,
  pruneSnapshots,
  findHandoff,
  listSnapshots,
  handoffDir,
  NO_GIT_SLUG,
} from './store.js';

export const INJECT_SOURCES = new Set(['startup', 'resume', 'clear', 'compact']);
const DAY_MS = 24 * 60 * 60 * 1000;
const HOOK_DEADLINE_MS = 950;
const NEWER_SNAPSHOT_GRACE_MS = 15 * 60 * 1000;

/**
 * Project root: the git top level when there is one, otherwise the session cwd.
 * Throws when the cwd is not an existing directory, so a bad payload never creates folders elsewhere.
 */
export function resolveRoot(input = {}, env = process.env) {
  const cwd = (typeof input.cwd === 'string' && input.cwd) || env.CLAUDE_PROJECT_DIR || process.cwd();
  let isDir = false;
  try {
    isDir = fs.statSync(cwd).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new Error(`cwd is not a directory: ${cwd}`);
  const info = gitInfo(cwd);
  return { root: info.isRepo ? info.root : cwd, cwd, info };
}

/** With commit on, branch handoffs are shared but snapshots and the vendored runtime stay local. */
export function selfIgnoreContent(commit) {
  return commit ? 'auto/\nruntime/\n' : '*\n';
}

/**
 * Without this, a plugin user who never ran `handoff init` could commit .handoff/ by accident.
 * A .gitignore inside .handoff/ keeps it out of git without touching the project's own .gitignore.
 */
export function ensureSelfIgnore(root, commit) {
  const file = path.join(handoffDir(root), '.gitignore');
  const wanted = selfIgnoreContent(commit);
  try {
    if (fs.existsSync(file)) return;
    fs.mkdirSync(handoffDir(root), { recursive: true });
    fs.writeFileSync(file, wanted);
  } catch {
    /* best effort */
  }
}

/**
 * PreCompact and SessionEnd: build a mechanical snapshot from the transcript.
 * Prints nothing: PreCompact stdout would become compaction instructions.
 */
export function runSnapshot(input = {}, { reason = 'before compaction', now = new Date(), env = process.env, warn = () => {} } = {}) {
  const { root, info } = resolveRoot(input, env);
  const config = loadConfig(root, { warn });
  if (!config.autoSnapshots) return { written: null, skipped: 'autoSnapshots is false' };
  const transcript = input.transcript_path;
  if (typeof transcript !== 'string' || !transcript) return { written: null, skipped: 'no transcript_path' };

  const parsed = parseTranscript(transcript, { root });
  if (!parsed.userMessages.length && !parsed.files.length && !parsed.commands.length) {
    return { written: null, skipped: 'transcript has nothing to save' };
  }
  const git = info.isRepo ? { ...info, ...gitStatus(info.root, info.sha) } : info;
  const slug = git.isRepo ? slugify(git.branch) : NO_GIT_SLUG;
  const content = renderAutoSnapshot({ parsed, git, now, reason, redactOpts: { extra: config.extraRedactPatterns } });
  const file = snapshotFile(root, slug, now);
  ensureSelfIgnore(root, config.commit);
  writeAtomic(file, content);
  const pruned = pruneSnapshots(root, slug, config.keepSnapshots);
  return { written: file, pruned, slug };
}

/**
 * SessionStart: find this branch's handoff and return the hook JSON that injects it.
 * Returns { output: null, reason } when nothing should be injected.
 */
export function runSessionStart(input = {}, { now = new Date(), env = process.env, warn = () => {} } = {}) {
  const source = input.source || 'startup';
  if (!INJECT_SOURCES.has(source)) return { output: null, reason: `source ${source} is not injected` };
  const { root, info: git } = resolveRoot(input, env);
  const config = loadConfig(root, { warn });
  const slug = git.isRepo ? slugify(git.branch) : NO_GIT_SLUG;
  const found = findHandoff(root, slug, git.isRepo ? git.branch : null);
  if (!found) return { output: null, reason: 'no handoff for this branch' };

  const ageMs = now - found.writtenAt;
  if (ageMs > config.maxAgeDays * DAY_MS) {
    return { output: null, reason: `handoff is older than ${config.maxAgeDays} days`, path: found.path };
  }

  const branchLabel = git.isRepo ? git.branch || slug : 'no-git';
  const notes = [];
  if (found.header.branch && git.isRepo && slugify(found.header.branch) !== slug) {
    notes.push(`Warning: this handoff names branch ${found.header.branch}, but the current branch is ${branchLabel}.`);
  }
  if (found.header.commit && git.sha) {
    const c = found.header.commit.split(/\s/)[0].toLowerCase();
    if (/^[0-9a-f]{7,40}$/.test(c) && !git.sha.startsWith(c)) {
      notes.push(`It was written at commit ${c.slice(0, 7)}; HEAD is now ${git.sha.slice(0, 7)}. Run git diff --stat ${c.slice(0, 7)} to see what changed.`);
    }
  }
  if (found.kind === 'auto') notes.push('This is a mechanical auto snapshot, not an agent-written handoff.');
  if (found.kind === 'agent') {
    const [latest] = listSnapshots(root, slug);
    // /handoff followed by /clear always leaves a SessionEnd snapshot seconds later; only flag real drift.
    if (latest && latest.date - found.writtenAt > NEWER_SNAPSHOT_GRACE_MS) {
      notes.push(
        `A newer auto snapshot exists (.handoff/auto/${latest.name}, ${relativeTime(latest.date, now)}). Read it if this handoff looks out of date.`,
      );
    }
  }

  const { text, truncated } = buildInjection({
    branch: branchLabel,
    writtenAt: found.writtenAt,
    // Agent-written files are not redacted when written, so redact again before they reach the model.
    content: redact(found.content, { extra: config.extraRedactPatterns }),
    now,
    maxChars: config.maxInjectChars,
    notes,
  });
  const output = JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text },
  });
  return { output, reason: 'injected', path: found.path, kind: found.kind, truncated, chars: text.length };
}

export function readStdin(stream = process.stdin) {
  return new Promise((resolve) => {
    if (stream.isTTY) return resolve('');
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

/**
 * Entry point for hooks/*.mjs. Never throws, never exits non-zero:
 * any problem becomes one stderr line and exit 0, so the session always continues.
 */
export async function runHook(name) {
  const warnLine = (msg) => {
    try {
      process.stderr.write(`handoff: ${String(msg).split('\n')[0]}\n`);
    } catch {
      /* nothing left to do */
    }
  };
  const bail = (err) => {
    warnLine(`${name} hook skipped (${err && err.message ? err.message : err})`);
    process.exit(0);
  };
  process.on('uncaughtException', bail);
  process.on('unhandledRejection', bail);
  setTimeout(() => {
    warnLine(`${name} hook stopped at the ${HOOK_DEADLINE_MS}ms limit`);
    process.exit(0);
  }, HOOK_DEADLINE_MS).unref();

  try {
    const raw = await readStdin();
    let input = {};
    if (raw.trim()) {
      try {
        input = JSON.parse(raw);
      } catch {
        warnLine(`${name} hook skipped (stdin was not JSON)`);
        process.exitCode = 0;
        return;
      }
    }
    const warn = (m) => warnLine(m);
    if (name === 'sessionstart') {
      const res = runSessionStart(input, { warn });
      if (res.output) process.stdout.write(res.output + '\n');
    } else if (name === 'precompact' || name === 'sessionend') {
      const reason =
        name === 'sessionend' ? `session end (${input.reason || 'other'})` : `before compaction (${input.trigger || 'auto'})`;
      runSnapshot(input, { reason, warn });
    } else {
      warnLine(`unknown hook ${name}`);
    }
  } catch (err) {
    warnLine(`${name} hook skipped (${err && err.message ? err.message : err})`);
  }
  process.exitCode = 0;
}
