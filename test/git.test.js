import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitInfo, currentBranch } from '../src/git.js';
import { slugify } from '../src/store.js';
import { tmpdir, rm, makeRepo, sh } from './_helpers.js';

test('non-git folder: every git field is null', () => {
  const dir = tmpdir();
  try {
    const info = gitInfo(dir, { withStatus: true });
    assert.deepEqual(info, { isRepo: false, root: null, branch: null, sha: null, dirty: null, status: null, diffStat: null });
    assert.equal(currentBranch(dir), null);
  } finally {
    rm(dir);
  }
});

test('repo: branch, sha, dirty, status and diff stat', () => {
  const dir = makeRepo('feat/login');
  try {
    let info = gitInfo(dir, { withStatus: true });
    assert.equal(info.isRepo, true);
    assert.equal(info.branch, 'feat/login');
    assert.match(info.sha, /^[0-9a-f]{40}$/);
    assert.equal(info.dirty, false);
    assert.equal(info.status, '');
    fs.writeFileSync(path.join(dir, 'README.md'), '# changed\n');
    info = gitInfo(path.join(dir), { withStatus: true });
    assert.equal(info.dirty, true);
    assert.match(info.status, /README\.md/);
    assert.match(info.diffStat, /README\.md/);
  } finally {
    rm(dir);
  }
});

test('subdirectory resolves to the repo root', () => {
  const dir = makeRepo('main');
  try {
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    const real = (p) => {
      const r = fs.realpathSync.native(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    assert.equal(real(gitInfo(path.join(dir, 'a', 'b')).root), real(dir));
  } finally {
    rm(dir);
  }
});

test('detached HEAD becomes detached-<sha>', () => {
  const dir = makeRepo('main');
  try {
    const sha = sh(dir, 'rev-parse', 'HEAD');
    sh(dir, 'checkout', '-q', '--detach');
    const branch = currentBranch(dir);
    assert.match(branch, /^detached-[0-9a-f]{7,}$/);
    assert.ok(sha.startsWith(branch.slice('detached-'.length)));
    assert.equal(slugify(branch), branch);
  } finally {
    rm(dir);
  }
});

test('unborn branch (no commits yet) still has a name and no sha', () => {
  const dir = makeRepo('main', { commit: false });
  try {
    const info = gitInfo(dir, { withStatus: true });
    assert.equal(info.branch, 'main');
    assert.equal(info.sha, null);
    assert.equal(info.diffStat, null);
  } finally {
    rm(dir);
  }
});
