import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSessionStart } from '../src/hooks.js';
import { branchFile, snapshotFile, writeAtomic } from '../src/store.js';
import { makeRepo, tmpdir, rm, runHookProcess, sh } from './_helpers.js';

const DAY = 86400000;
const handoffDoc = (branch, date, extra = '') =>
  `# Handoff: ${branch}\n\n- Date: ${date.toISOString()}\n- Branch: ${branch}\n\n## Goal\nShip it.\n\n## Next steps\n1. Run the tests\n${extra}`;

test('injects the branch handoff with the documented header and JSON shape', () => {
  const repo = makeRepo('feat/login');
  try {
    const now = new Date();
    writeAtomic(branchFile(repo, 'feat-login'), handoffDoc('feat/login', new Date(now - 2 * 3600 * 1000)));
    const res = runSessionStart({ cwd: repo, source: 'clear' }, { now });
    assert.equal(res.reason, 'injected');
    assert.equal(res.kind, 'agent');
    const out = JSON.parse(res.output);
    assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    const ctx = out.hookSpecificOutput.additionalContext;
    assert.ok(
      ctx.startsWith('Previous session handoff for branch feat/login, written 2 hours ago. Verify against the current code before acting on it.'),
      ctx.slice(0, 160),
    );
    assert.ok(ctx.includes('1. Run the tests'));
    assert.ok(ctx.length <= 8000);
  } finally {
    rm(repo);
  }
});

test('injects on startup, resume, clear and compact only', () => {
  const repo = makeRepo('main');
  try {
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date()));
    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      assert.equal(runSessionStart({ cwd: repo, source }).reason, 'injected', source);
    }
    assert.equal(runSessionStart({ cwd: repo, source: 'fork' }).output, null);
  } finally {
    rm(repo);
  }
});

test('does not inject a handoff older than maxAgeDays', () => {
  const repo = makeRepo('main');
  try {
    const now = new Date();
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(now - 15 * DAY)));
    let res = runSessionStart({ cwd: repo, source: 'startup' }, { now });
    assert.equal(res.output, null);
    assert.match(res.reason, /older than 14 days/);

    writeAtomic(path.join(repo, '.handoff.json'), JSON.stringify({ maxAgeDays: 30 }));
    res = runSessionStart({ cwd: repo, source: 'startup' }, { now });
    assert.equal(res.reason, 'injected');

    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(now - 13 * DAY)));
    writeAtomic(path.join(repo, '.handoff.json'), '{}');
    assert.equal(runSessionStart({ cwd: repo, source: 'startup' }, { now }).reason, 'injected');
  } finally {
    rm(repo);
  }
});

test("another branch's handoff is never injected", () => {
  const repo = makeRepo('main');
  try {
    writeAtomic(branchFile(repo, 'feat-other'), handoffDoc('feat/other', new Date()));
    writeAtomic(snapshotFile(repo, 'feat-other', new Date()), '# auto');
    const res = runSessionStart({ cwd: repo, source: 'startup' });
    assert.equal(res.output, null);
    assert.equal(res.reason, 'no handoff for this branch');
  } finally {
    rm(repo);
  }
});

test('a handoff that names a different branch is injected with a warning', () => {
  const repo = makeRepo('main');
  try {
    writeAtomic(branchFile(repo, 'main'), handoffDoc('feat/old-name', new Date()));
    const ctx = JSON.parse(runSessionStart({ cwd: repo, source: 'startup' }).output).hookSpecificOutput.additionalContext;
    assert.match(ctx, /Warning: this handoff names branch feat\/old-name, but the current branch is main\./);
  } finally {
    rm(repo);
  }
});

test('commit drift is noted', () => {
  const repo = makeRepo('main');
  try {
    const first = sh(repo, 'rev-parse', 'HEAD');
    writeAtomic(branchFile(repo, 'main'), `# Handoff: main\n\n- Date: ${new Date().toISOString()}\n- Branch: main\n- Commit: ${first}\n\n## Next steps\n1. x\n`);
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'second');
    const ctx = JSON.parse(runSessionStart({ cwd: repo, source: 'resume' }).output).hookSpecificOutput.additionalContext;
    assert.match(ctx, new RegExp(`written at commit ${first.slice(0, 7)}; HEAD is now [0-9a-f]{7}`));
  } finally {
    rm(repo);
  }
});

test('falls back to the newest auto snapshot and labels it', () => {
  const repo = makeRepo('main');
  try {
    const now = new Date();
    writeAtomic(snapshotFile(repo, 'main', new Date(now - 3600e3)), '# Handoff (auto snapshot): main\n\n## Next steps\nold\n');
    writeAtomic(snapshotFile(repo, 'main', new Date(now - 60e3)), '# Handoff (auto snapshot): main\n\n## Recent user messages\n1. newest\n');
    const res = runSessionStart({ cwd: repo, source: 'compact' }, { now });
    assert.equal(res.kind, 'auto');
    const ctx = JSON.parse(res.output).hookSpecificOutput.additionalContext;
    assert.match(ctx, /written 1 minute ago/);
    assert.ok(ctx.includes('1. newest'));
    assert.match(ctx, /mechanical auto snapshot/);
  } finally {
    rm(repo);
  }
});

const snapshotDoc = (date, tail = '') =>
  `# Handoff (auto snapshot): main\n\n- Date: ${date.toISOString()}\n- Branch: main\n- Dirty: yes\n- Source: auto snapshot\n\n## Recent user messages\n1. newest request\n\n## Tasks\n- [x] Run the tests (completed)\n${tail}`;
const contextOf = (res) => JSON.parse(res.output).hookSpecificOutput.additionalContext;

test('work done after the handoff comes first, then the handoff marked as possibly out of date', () => {
  const repo = makeRepo('main');
  try {
    const now = new Date();
    const wrote = new Date(now - 5 * 3600e3);
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', wrote, '\n## Dead ends\n- regex only: failed\n'));
    writeAtomic(snapshotFile(repo, 'main', new Date(now - 60e3)), snapshotDoc(new Date(now - 60e3)));
    const res = runSessionStart({ cwd: repo, source: 'clear' }, { now });
    assert.ok(res.newer);
    const ctx = contextOf(res);
    assert.ok(ctx.startsWith('Previous session handoff for branch main, written 1 minute ago. Verify'), ctx.slice(0, 120));
    const order = ['# Latest activity (auto snapshot, 1 minute ago)', '1. newest request', '# Earlier handoff (written 5 hours ago, may be out of date)', '1. Run the tests', '- regex only: failed'];
    const at = order.map((t) => ctx.indexOf(t));
    assert.ok(at.every((i) => i >= 0), `all parts present: ${at}`);
    assert.deepEqual(at, [...at].sort((x, y) => x - y), 'in this order');

    // /handoff then /clear: the SessionEnd snapshot lands moments later, so the handoff is used alone.
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(now - 90e3)));
    const quick = runSessionStart({ cwd: repo, source: 'clear' }, { now });
    assert.equal(quick.newer, null);
    assert.doesNotMatch(contextOf(quick), /Latest activity|out of date/);
  } finally {
    rm(repo);
  }
});

test('both parts are redacted and stay inside the cap, and next steps are never cut', () => {
  const repo = makeRepo('main');
  try {
    const now = new Date();
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n');
    const steps = many(40, (i) => `${i + 2}. step number ${i} with a few words of detail`);
    const files = `\n## Files touched\n${many(300, (i) => `- \`src/f${i}.js\`: file ${i}`)}\n`;
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(now - 5 * 3600e3), `${steps}\nuse DB_PASSWORD=hunter2horse\n${files}`));
    writeAtomic(snapshotFile(repo, 'main', now), snapshotDoc(now, `${files}\n## Commands\n- \`API_TOKEN=abcd1234efgh deploy\` (exit 0)\n`));
    for (const maxInjectChars of [8000, 4000]) {
      writeAtomic(path.join(repo, '.handoff.json'), JSON.stringify({ maxInjectChars }));
      const ctx = contextOf(runSessionStart({ cwd: repo, source: 'clear' }, { now }));
      assert.ok(ctx.length <= maxInjectChars, `length ${ctx.length} of ${maxInjectChars}`);
      assert.ok(ctx.includes('1. newest request'));
      for (let i = 0; i < 40; i++) assert.ok(ctx.includes(`step number ${i} with`), `step ${i} kept at ${maxInjectChars}`);
      assert.ok(!ctx.includes('hunter2horse') && !ctx.includes('abcd1234efgh'));
    }
  } finally {
    rm(repo);
  }
});

test('an expired handoff does not hide a recent snapshot', () => {
  const repo = makeRepo('main');
  try {
    const now = new Date();
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(now - 20 * DAY)));
    writeAtomic(snapshotFile(repo, 'main', new Date(now - 3600e3)), snapshotDoc(new Date(now - 3600e3)));
    const res = runSessionStart({ cwd: repo, source: 'startup' }, { now });
    assert.equal(res.kind, 'auto');
    assert.ok(contextOf(res).includes('1. newest request'));
    assert.ok(!contextOf(res).includes('Ship it.'), 'the expired handoff is left out');
  } finally {
    rm(repo);
  }
});

test('non-git folder uses .handoff/no-git.md', () => {
  const dir = tmpdir();
  try {
    writeAtomic(path.join(dir, '.handoff', 'no-git.md'), handoffDoc('no-git', new Date()));
    const res = runSessionStart({ cwd: dir, source: 'startup' });
    assert.equal(res.reason, 'injected');
    assert.match(JSON.parse(res.output).hookSpecificOutput.additionalContext, /for branch no-git,/);
  } finally {
    rm(dir);
  }
});

test('respects maxInjectChars', () => {
  const repo = makeRepo('main');
  try {
    const files = Array.from({ length: 400 }, (_, i) => `- \`src/f${i}.js\`: file ${i}`).join('\n');
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date(), `\n## Files touched\n${files}\n`));
    writeAtomic(path.join(repo, '.handoff.json'), JSON.stringify({ maxInjectChars: 3000 }));
    const res = runSessionStart({ cwd: repo, source: 'startup' });
    const ctx = JSON.parse(res.output).hookSpecificOutput.additionalContext;
    assert.ok(ctx.length <= 3000, `length ${ctx.length}`);
    assert.deepEqual(res.truncated, ['Files touched']);
    assert.ok(ctx.includes('1. Run the tests'));
  } finally {
    rm(repo);
  }
});

test('hook process: valid JSON on stdout, exit 0, under 1 second', () => {
  const repo = makeRepo('main');
  try {
    writeAtomic(branchFile(repo, 'main'), handoffDoc('main', new Date()));
    const r = runHookProcess('sessionstart', { session_id: 'abc123', transcript_path: '/nope.jsonl', cwd: repo, hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.ok(r.ms < 1000, `took ${r.ms}ms`);
  } finally {
    rm(repo);
  }
});

test('hook process: nothing to inject prints nothing', () => {
  const dir = tmpdir();
  try {
    const r = runHookProcess('sessionstart', { cwd: dir, source: 'startup' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
  } finally {
    rm(dir);
  }
});

test('hook process: bad input exits 0 with one stderr line', () => {
  for (const input of ['not json', '{"cwd": 42, "source": {}}', '']) {
    const r = runHookProcess('sessionstart', input);
    assert.equal(r.code, 0, input);
    assert.ok(r.stderr.split('\n').filter(Boolean).length <= 1, r.stderr);
  }
});
