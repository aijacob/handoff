import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSnapshot } from '../src/hooks.js';
import { listSnapshots } from '../src/store.js';
import { makeRepo, tmpdir, rm, runHookProcess, FIXTURES } from './_helpers.js';

const transcript = path.join(FIXTURES, 'session.jsonl');

test('writes a redacted auto snapshot for the current branch', () => {
  const repo = makeRepo('feat/login');
  try {
    fs.writeFileSync(path.join(repo, 'README.md'), 'changed\n');
    const res = runSnapshot({ cwd: repo, transcript_path: transcript, trigger: 'manual' }, { now: new Date('2026-12-11T12:00:00Z') });
    assert.ok(res.written);
    assert.equal(path.basename(res.written), 'feat-login-2026-12-11T12-00-00.000Z.md');
    const md = fs.readFileSync(res.written, 'utf8');
    assert.match(md, /- Dirty: yes/);
    assert.match(md, /README\.md/);
    assert.ok(!md.includes('hunter2horse'));
    assert.equal(fs.readFileSync(path.join(repo, '.handoff', '.gitignore'), 'utf8'), '*\n', 'self-ignores');
  } finally {
    rm(repo);
  }
});

test('keeps only keepSnapshots per branch', () => {
  const repo = makeRepo('main');
  try {
    const base = Date.parse('2026-12-11T00:00:00Z');
    for (let i = 0; i < 7; i++) runSnapshot({ cwd: repo, transcript_path: transcript }, { now: new Date(base + i * 1000) });
    assert.equal(listSnapshots(repo, 'main').length, 5);
    fs.writeFileSync(path.join(repo, '.handoff.json'), JSON.stringify({ keepSnapshots: 2 }));
    runSnapshot({ cwd: repo, transcript_path: transcript }, { now: new Date(base + 99000) });
    assert.equal(listSnapshots(repo, 'main').length, 2);
  } finally {
    rm(repo);
  }
});

test('autoSnapshots false and empty transcripts write nothing', () => {
  const repo = makeRepo('main');
  try {
    assert.equal(runSnapshot({ cwd: repo, transcript_path: path.join(FIXTURES, 'empty.jsonl') }).written, null);
    assert.equal(runSnapshot({ cwd: repo }).written, null);
    fs.writeFileSync(path.join(repo, '.handoff.json'), JSON.stringify({ autoSnapshots: false }));
    assert.equal(runSnapshot({ cwd: repo, transcript_path: transcript }).written, null);
    assert.equal(fs.existsSync(path.join(repo, '.handoff', 'auto')), false);
  } finally {
    rm(repo);
  }
});

test('non-git folder snapshots under no-git without git sections', () => {
  const dir = tmpdir();
  try {
    const res = runSnapshot({ cwd: dir, transcript_path: transcript });
    assert.match(path.basename(res.written), /^no-git-/);
    const md = fs.readFileSync(res.written, 'utf8');
    assert.ok(!md.includes('## Git status'));
    assert.ok(!md.includes('- Commit:'));
  } finally {
    rm(dir);
  }
});

test('bad config warns and uses defaults', () => {
  const repo = makeRepo('main');
  try {
    fs.writeFileSync(path.join(repo, '.handoff.json'), '{ not json');
    const warnings = [];
    const res = runSnapshot({ cwd: repo, transcript_path: transcript }, { warn: (m) => warnings.push(m) });
    assert.ok(res.written);
    assert.equal(warnings.length, 1);
  } finally {
    rm(repo);
  }
});

test('hook process: PreCompact prints nothing, exits 0, under 1 second', () => {
  const repo = makeRepo('main');
  try {
    const r = runHookProcess('precompact', {
      session_id: 'abc123',
      transcript_path: transcript,
      cwd: repo,
      hook_event_name: 'PreCompact',
      trigger: 'auto',
      custom_instructions: null,
    });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '', 'stdout would become compaction instructions');
    assert.equal(r.stderr, '');
    assert.ok(r.ms < 1000, `took ${r.ms}ms`);
    assert.equal(listSnapshots(repo, 'main').length, 1);
  } finally {
    rm(repo);
  }
});

test('hook process: SessionEnd snapshots too', () => {
  const repo = makeRepo('main');
  try {
    const r = runHookProcess('sessionend', { transcript_path: transcript, cwd: repo, hook_event_name: 'SessionEnd', reason: 'clear' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    const [snap] = listSnapshots(repo, 'main');
    assert.match(fs.readFileSync(snap.path, 'utf8'), /session end \(clear\)/);
  } finally {
    rm(repo);
  }
});

test('hook process: internal errors still exit 0 with one stderr line', () => {
  const dir = tmpdir();
  try {
    // .handoff is a file, so creating .handoff/auto fails inside the hook.
    fs.writeFileSync(path.join(dir, '.handoff'), 'blocking file');
    const r = runHookProcess('precompact', { transcript_path: transcript, cwd: dir, hook_event_name: 'PreCompact', trigger: 'auto' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    const lines = r.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, r.stderr);
    assert.match(lines[0], /^handoff: precompact hook skipped/);
  } finally {
    rm(dir);
  }
});

test('hook process: garbage stdin exits 0', () => {
  for (const name of ['precompact', 'sessionend']) {
    const r = runHookProcess(name, '}{');
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
  }
});
