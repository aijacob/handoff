import { execFileSync } from 'node:child_process';

const GIT_TIMEOUT_MS = 300;

/** Run git and return trimmed stdout, or null on any failure. Never throws. */
export function git(cwd, args, { timeout = GIT_TIMEOUT_MS, trim = true } = {}) {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    });
    return trim ? out.replace(/\r\n/g, '\n').trim() : out.replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

export function repoRoot(cwd) {
  return git(cwd, ['rev-parse', '--show-toplevel']);
}

/**
 * Current branch name. Detached HEAD becomes "detached-<short sha>".
 * Returns null outside a repo. Works on an unborn branch (no commits yet).
 */
export function currentBranch(cwd) {
  const name = git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (name) return name;
  const short = git(cwd, ['rev-parse', '--short', 'HEAD']);
  return short ? `detached-${short}` : null;
}

/**
 * Collect everything git can tell us. Outside a repo every git field is null,
 * so callers omit them instead of failing.
 */
export function gitInfo(cwd, { withStatus = false } = {}) {
  const root = repoRoot(cwd);
  if (!root) {
    return { isRepo: false, root: null, branch: null, sha: null, dirty: null, status: null, diffStat: null };
  }
  const branch = currentBranch(root);
  const sha = git(root, ['rev-parse', 'HEAD']);
  const info = {
    isRepo: true,
    root: normalizeGitPath(root),
    branch,
    sha: sha || null,
    dirty: null,
    status: null,
    diffStat: null,
  };
  if (withStatus) Object.assign(info, gitStatus(info.root, info.sha));
  return info;
}

/**
 * Working-tree state. status and diff are the only calls that scale with repo size, so they get
 * tighter limits and only run for snapshots. A timeout leaves the field null, never throws.
 */
export function gitStatus(root, sha) {
  const status = git(root, ['status', '--porcelain'], { timeout: 400 });
  return {
    status,
    dirty: status === null ? null : status.length > 0,
    diffStat: sha ? git(root, ['diff', '--stat', 'HEAD'], { timeout: 250 }) : null,
  };
}

/** git prints forward slashes on Windows ("C:/Users/..."); keep native separators for fs calls. */
export function normalizeGitPath(p) {
  if (process.platform === 'win32' && p) return p.replace(/\//g, '\\');
  return p;
}
