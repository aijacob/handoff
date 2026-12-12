import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES = path.join(ROOT, 'test', 'fixtures');

export function tmpdir(prefix = 'handoff-test-') {
  // .native expands Windows 8.3 short names (RUNNER~1) to the long names git reports.
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function rm(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

export function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A git repo on `branch` with one commit. */
export function makeRepo(branch = 'main', { commit = true } = {}) {
  const dir = tmpdir();
  sh(dir, 'init', '-q');
  sh(dir, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  if (commit) {
    fs.writeFileSync(path.join(dir, 'README.md'), '# test\n');
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-q', '-m', 'init');
  }
  return dir;
}

/** Run a hook script with JSON on stdin. */
export function runHookProcess(name, input, { cwd = ROOT, env = {} } = {}) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(ROOT, 'hooks', `${name}.mjs`)], {
    cwd,
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 10000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr, ms: Date.now() - started };
}

export function runCli(args, { cwd = ROOT } = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'handoff.js'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 20000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** Recursively hash every file under dir (relative path -> content) for idempotency checks. */
export function snapshotTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = { content: fs.readFileSync(p, 'utf8'), mtime: fs.statSync(p).mtimeMs };
    }
  };
  walk(dir);
  return out;
}
