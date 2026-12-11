import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderAutoSnapshot } from '../src/render.js';
import { cleanUserText, parseTranscript } from '../src/transcript.js';
import { runSessionStart, runSnapshot } from '../src/hooks.js';
import { gitInfo } from '../src/git.js';
import { findHandoff, writeAtomic } from '../src/store.js';
import { main } from '../src/cli.js';
import { makeRepo, tmpdir, rm, runHookProcess, FIXTURES } from './_helpers.js';

const j = (...p) => p.join('');
const empty = { userMessages: [], files: [], commands: [], tasks: [] };

test('a secret that straddles the trim limit is redacted, not half kept', () => {
  const key = j('sk', '-proj-', 'Zx9', 'q'.repeat(30), '77');
  const msg = 'y'.repeat(285) + ' ' + key;
  const md = renderAutoSnapshot({ parsed: { ...empty, userMessages: [msg] }, git: null });
  assert.ok(!md.includes('Zx9q'), 'no fragment of the key survives');
  const cmd = 'echo ' + 'z'.repeat(185) + ' ' + key;
  const md2 = renderAutoSnapshot({ parsed: { ...empty, commands: [{ command: cmd, status: 'ok', exitCode: 0 }] }, git: null });
  assert.ok(!md2.includes('Zx9q'));
});

test('a pasted .env block is redacted before it is collapsed to one line', () => {
  const msg = 'here is my env\nDATABASE_HOST=db.internal\nSERVICE_SECRET_VALUE=abc\nPORT=3000';
  const md = renderAutoSnapshot({ parsed: { ...empty, userMessages: [msg] }, git: null });
  assert.ok(!md.includes('db.internal'));
  assert.ok(!md.includes('3000'));
  assert.match(md, /DATABASE_HOST=\[REDACTED:env-value\]/);
});

test('user text cleanup keeps slash command arguments and drops harness noise', () => {
  assert.equal(cleanUserText('<command-message>review is running</command-message>\n<command-name>/review</command-name>\n<command-args>src/api.ts</command-args>'), '/review src/api.ts');
  assert.equal(cleanUserText('<ide_opened_file>The user opened a.ts</ide_opened_file>fix this'), 'fix this');
  assert.equal(cleanUserText('[Request interrupted by user for tool use]'), '');
  assert.equal(cleanUserText('<local-command-caveat>Caveat</local-command-caveat>'), '');
});

test('compaction summaries are not counted as user messages', () => {
  const text = [
    JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation...' } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'real message' } }),
  ].join('\n');
  assert.deepEqual(parseTranscript(text, { isText: true }).userMessages, ['real message']);
});

test('SessionStart skips git status; snapshots still record dirty', () => {
  const repo = makeRepo('main');
  try {
    fs.writeFileSync(path.join(repo, 'README.md'), 'dirty\n');
    assert.equal(gitInfo(repo).dirty, null);
    assert.equal(gitInfo(repo, { withStatus: true }).dirty, true);
    const res = runSnapshot({ cwd: repo, transcript_path: path.join(FIXTURES, 'session.jsonl') });
    assert.match(fs.readFileSync(res.written, 'utf8'), /- Dirty: yes/);
  } finally {
    rm(repo);
  }
});

test('a misnamed agent file is found by its Branch: line', () => {
  const repo = makeRepo('feat/Ünïcode-login');
  try {
    const doc = `# Handoff\n\n- Date: ${new Date().toISOString()}\n- Branch: feat/Ünïcode-login\n\n## Next steps\n1. found me\n`;
    writeAtomic(path.join(repo, '.handoff', 'feat-unicode-login.md'), doc); // the "wrong" slug an agent might pick
    writeAtomic(path.join(repo, '.handoff', 'other.md'), `# x\n\n- Branch: main\n`);
    const found = findHandoff(repo, 'feat-n-code-login', 'feat/Ünïcode-login');
    assert.equal(path.basename(found.path), 'feat-unicode-login.md');
    const ctx = JSON.parse(runSessionStart({ cwd: repo, source: 'startup' }).output).hookSpecificOutput.additionalContext;
    assert.ok(ctx.includes('1. found me'));
    assert.ok(!ctx.includes('Warning'));
  } finally {
    rm(repo);
  }
});

test('secrets in an agent-written handoff are redacted before injection', () => {
  const repo = makeRepo('main');
  try {
    const token = j('gh', 'p_', 'A1b2'.repeat(9));
    writeAtomic(
      path.join(repo, '.handoff', 'main.md'),
      `# Handoff: main\n\n- Date: ${new Date().toISOString()}\n\n## Next steps\n1. use ${token} and DB_PASSWORD=hunter2horse\n`,
    );
    const ctx = JSON.parse(runSessionStart({ cwd: repo, source: 'startup' }).output).hookSpecificOutput.additionalContext;
    assert.ok(!ctx.includes(token));
    assert.ok(!ctx.includes('hunter2horse'));
    assert.match(ctx, /\[REDACTED:github-token\]/);
  } finally {
    rm(repo);
  }
});

test('a cwd that does not exist creates nothing and exits 0', () => {
  const dir = tmpdir();
  try {
    const ghost = path.join(dir, 'does', 'not', 'exist');
    for (const name of ['precompact', 'sessionend', 'sessionstart']) {
      const r = runHookProcess(name, { cwd: ghost, transcript_path: path.join(FIXTURES, 'session.jsonl'), source: 'startup' });
      assert.equal(r.code, 0);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^handoff: \w+ hook skipped \(cwd is not a directory/);
    }
    assert.equal(fs.existsSync(path.join(dir, 'does')), false);
  } finally {
    rm(dir);
  }
});

const doctor = (cwd, home) => {
  const out = [];
  const code = main(['doctor'], { cwd, out: (m) => out.push(m), err: () => {}, home: home || cwd });
  return { code, out: out.join('\n') };
};

test('doctor: a plugin user who never ran init is still covered by the self-ignore', () => {
  const repo = makeRepo('main');
  const home = tmpdir();
  try {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'handoff@handoff': true } }));
    runSnapshot({ cwd: repo, transcript_path: path.join(FIXTURES, 'session.jsonl') });
    const r = doctor(repo, home);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /ok\s+\.handoff\/ is ignored by git/);
  } finally {
    rm(repo);
    rm(home);
  }
});

test('doctor and init flag commit mode that git still ignores', () => {
  const repo = makeRepo('main');
  try {
    main(['init'], { cwd: repo, out: () => {}, err: () => {} });
    const out = [];
    main(['init', '--commit'], { cwd: repo, out: (m) => out.push(m), err: () => {} });
    assert.match(out.join('\n'), /still ignores \.handoff\//);
    const r = doctor(repo);
    assert.equal(r.code, 1);
    assert.match(r.out, /FAIL\s+commit mode is on, but git still ignores \.handoff\//);
  } finally {
    rm(repo);
  }
});
