import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  slugify,
  snapshotFile,
  listSnapshots,
  pruneSnapshots,
  pruneAll,
  findHandoff,
  branchFile,
  parseHeader,
  fileTimestamp,
  parseFileTimestamp,
  writeAtomic,
} from '../src/store.js';
import { tmpdir, rm } from './_helpers.js';

test('slugify: slashes, case, punctuation', () => {
  assert.equal(slugify('main'), 'main');
  assert.equal(slugify('feat/Auth-v2'), 'feat-auth-v2');
  assert.equal(slugify('feature//double__under'), 'feature-double-under');
  assert.equal(slugify('/leading/and/trailing/'), 'leading-and-trailing');
  assert.equal(slugify('release/1.2.3'), 'release-1-2-3');
});

test('slugify: unicode follows the same rule the skills give the agent', () => {
  assert.equal(slugify('feat/café-crème'), 'feat-caf-cr-me');
  const cjk = slugify('功能/登录');
  assert.match(cjk, /^branch-[0-9a-f]{8}$/);
  assert.notEqual(cjk, slugify('功能/注册'), 'different non-Latin branches get different slugs');
  assert.equal(cjk, slugify('功能/登录'), 'stable');
  assert.equal(slugify('fix/🔥-hotfix'), 'fix-hotfix');
});

test('slugify: detached HEAD, empty and long names', () => {
  assert.equal(slugify('detached-abc1234'), 'detached-abc1234');
  assert.equal(slugify(null), 'no-git');
  assert.equal(slugify(''), 'no-git');
  const long = slugify('feature/' + 'a-'.repeat(80));
  assert.ok(long.length <= 60);
  assert.ok(!long.endsWith('-'));
});

test('file timestamps round-trip and contain no colons', () => {
  const d = new Date('2026-12-11T17:12:00.123Z');
  const ts = fileTimestamp(d);
  assert.equal(ts, '2026-12-11T17-12-00.123Z');
  assert.ok(!ts.includes(':'));
  assert.equal(parseFileTimestamp(ts).toISOString(), d.toISOString());
  assert.equal(parseFileTimestamp('nope'), null);
});

test('retention keeps exactly the newest 5 per branch and leaves others alone', () => {
  const root = tmpdir();
  try {
    const base = Date.parse('2026-12-01T00:00:00Z');
    for (let i = 0; i < 8; i++) writeAtomic(snapshotFile(root, 'main', new Date(base + i * 60000)), `m${i}`);
    for (let i = 0; i < 3; i++) writeAtomic(snapshotFile(root, 'main-v2', new Date(base + i * 60000)), `v${i}`);
    writeAtomic(snapshotFile(root, 'release-2026', new Date(base)), 'r');
    fs.writeFileSync(path.join(root, '.handoff', 'auto', 'notes.txt'), 'not a snapshot');

    assert.equal(listSnapshots(root, 'main').length, 8, 'main does not pick up main-v2');
    const removed = pruneSnapshots(root, 'main', 5);
    assert.equal(removed.length, 3);
    const kept = listSnapshots(root, 'main');
    assert.equal(kept.length, 5);
    assert.deepEqual(
      kept.map((s) => fs.readFileSync(s.path, 'utf8')),
      ['m7', 'm6', 'm5', 'm4', 'm3'],
    );
    assert.equal(listSnapshots(root, 'main-v2').length, 3);
    assert.equal(listSnapshots(root, 'release-2026').length, 1);
    assert.ok(fs.existsSync(path.join(root, '.handoff', 'auto', 'notes.txt')));

    // Running again removes nothing.
    assert.deepEqual(pruneSnapshots(root, 'main', 5), []);
    for (let i = 0; i < 4; i++) writeAtomic(snapshotFile(root, 'main-v2', new Date(base + (10 + i) * 60000)), 'x');
    pruneAll(root, 5);
    assert.equal(listSnapshots(root, 'main-v2').length, 5);
    assert.equal(listSnapshots(root, 'main').length, 5);
  } finally {
    rm(root);
  }
});

test('findHandoff prefers the agent file, then the newest snapshot', () => {
  const root = tmpdir();
  try {
    assert.equal(findHandoff(root, 'main'), null);
    writeAtomic(snapshotFile(root, 'main', new Date('2026-12-10T00:00:00Z')), 'old');
    writeAtomic(snapshotFile(root, 'main', new Date('2026-12-11T00:00:00Z')), 'new');
    let f = findHandoff(root, 'main');
    assert.equal(f.kind, 'auto');
    assert.equal(f.content, 'new');
    assert.equal(f.writtenAt.toISOString(), '2026-12-11T00:00:00.000Z');

    writeAtomic(branchFile(root, 'main'), '# Handoff: main\r\n\r\n- Date: 2026-12-09T08:00:00Z\r\n- Branch: main\r\n');
    f = findHandoff(root, 'main');
    assert.equal(f.kind, 'agent');
    assert.equal(f.writtenAt.toISOString(), '2026-12-09T08:00:00.000Z');
    assert.equal(f.header.branch, 'main');
  } finally {
    rm(root);
  }
});

test('parseHeader reads common header styles', () => {
  const h = parseHeader('# Handoff\n\n- **Date**: 2026-12-11T10:00:00Z\n* Branch: `feat/x`\n- Commit: abc1234 (dirty)\n');
  assert.equal(h.date.toISOString(), '2026-12-11T10:00:00.000Z');
  assert.equal(h.branch, 'feat/x');
  assert.equal(h.commit, 'abc1234 (dirty)');
  assert.deepEqual(parseHeader('no header'), { date: null, branch: null, commit: null });
});
