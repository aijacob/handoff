import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../src/cli.js';
import { listSnapshots } from '../src/store.js';
import { runCli, makeRepo, tmpdir, rm, FIXTURES, ROOT } from './_helpers.js';

test('--version and --help', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const v = runCli(['--version']);
  assert.equal(v.code, 0);
  assert.equal(v.stdout.trim(), pkg.version);
  assert.equal(runCli(['-v']).stdout.trim(), pkg.version);
  const h = runCli(['--help']);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /Usage:/);
  assert.equal(runCli([]).code, 0);
});

test('unknown flags and commands print help and exit 2', () => {
  for (const args of [['--nope'], ['init', '--nope'], ['bogus'], ['show', 'extra'], ['show', '--branch'], ['init', '--claude=yes']]) {
    const r = runCli(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, /Usage:/);
  }
});

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['show', '--branch', 'feat/x']), { command: 'show', flags: { branch: 'feat/x' } });
  assert.deepEqual(parseArgs(['show', '--branch=feat/x']), { command: 'show', flags: { branch: 'feat/x' } });
  assert.deepEqual(parseArgs(['init', '--all', '--commit']), { command: 'init', flags: { all: true, commit: true } });
});

test('show prints the handoff, or exits 1 when there is none', () => {
  const repo = makeRepo('feat/login');
  try {
    let r = runCli(['show'], { cwd: repo });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No handoff for branch feat\/login/);
    fs.mkdirSync(path.join(repo, '.handoff'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.handoff', 'feat-login.md'), '# Handoff: feat/login\r\n\r\n## Next steps\r\n1. go\r\n');
    r = runCli(['show'], { cwd: repo });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /<!-- \.handoff\/feat-login\.md \(agent\) -->/);
    assert.ok(!r.stdout.includes('\r'));
    // Work done after the handoff is printed first, in the order the next session sees it.
    fs.writeFileSync(path.join(repo, '.handoff', 'feat-login.md'), '# Handoff: feat/login\n\n- Date: 2026-12-11T08:00:00Z\n\nwritten part\n');
    fs.mkdirSync(path.join(repo, '.handoff', 'auto'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.handoff', 'auto', 'feat-login-2026-12-11T12-00-00.000Z.md'), '# newer part\n');
    r = runCli(['show'], { cwd: repo });
    assert.ok(r.stdout.indexOf('# newer part') >= 0 && r.stdout.indexOf('# newer part') < r.stdout.indexOf('written part'));
    fs.writeFileSync(path.join(repo, '.handoff', 'main.md'), '# main');
    assert.match(runCli(['show', '--branch', 'main'], { cwd: repo }).stdout, /# main/);
  } finally {
    rm(repo);
  }
});

test('snapshot --transcript builds an auto snapshot', () => {
  const repo = makeRepo('main');
  try {
    const r = runCli(['snapshot', '--transcript', path.join(FIXTURES, 'session.jsonl')], { cwd: repo });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout.trim(), /^\.handoff\/auto\/main-.+\.md$/);
    assert.equal(listSnapshots(repo, 'main').length, 1);
    assert.equal(runCli(['snapshot', '--transcript', 'missing.jsonl'], { cwd: repo }).code, 1);
    assert.equal(runCli(['snapshot', '--transcript', path.join(FIXTURES, 'empty.jsonl')], { cwd: repo }).code, 1);
    const c = runCli(['snapshot', '--transcript', path.join(FIXTURES, 'corrupted.jsonl')], { cwd: repo });
    assert.equal(c.code, 0);
    assert.match(c.stderr, /skipped 3 unreadable line/);
  } finally {
    rm(repo);
  }
});

test('prune applies retention', () => {
  const dir = tmpdir();
  try {
    for (let i = 0; i < 7; i++) runCli(['snapshot', '--transcript', path.join(FIXTURES, 'session.jsonl')], { cwd: dir });
    // snapshot already prunes per write; lower the limit and prune explicitly.
    fs.writeFileSync(path.join(dir, '.handoff.json'), JSON.stringify({ keepSnapshots: 2 }));
    const r = runCli(['prune'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /Removed \d+ snapshot\(s\), keeping the newest 2 per branch\./);
    assert.equal(listSnapshots(dir, 'no-git').length, 2);
  } finally {
    rm(dir);
  }
});
