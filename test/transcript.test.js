import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTranscript, readTail, cleanUserText, toRelative } from '../src/transcript.js';
import { FIXTURES, tmpdir, rm } from './_helpers.js';

test('normal transcript: messages, files, commands, tasks', () => {
  const r = parseTranscript(path.join(FIXTURES, 'session.jsonl'), { root: '/work/app' });
  assert.equal(r.stats.corrupted, 0);
  assert.deepEqual(r.userMessages, [
    'Add a login form with email and password validation',
    'The test fails on empty email, fix that first',
    'Use api_key=abcd1234efgh5678 for the API',
  ]);
  assert.deepEqual(r.files, [
    { path: 'src/Login.tsx', edits: 1, writes: 1 },
    { path: 'src/api.ts', edits: 1, writes: 0 },
  ]);
  assert.equal(r.commands.length, 3, 'sidechain command is excluded');
  assert.deepEqual(r.commands[0], { command: 'npm test', status: 'failed', exitCode: 1 });
  assert.equal(r.commands[1].status, 'ok');
  assert.equal(r.commands[1].exitCode, 0);
  assert.deepEqual(r.commands[2], { command: 'git status', status: 'pending', exitCode: null });
  assert.deepEqual(r.tasks, [
    { text: 'Build login form', status: 'completed' },
    { text: 'Write tests', status: 'pending' },
  ]);
  assert.equal(r.gitBranch, 'feat/login');
  assert.equal(r.cwd, '/work/app');
});

test('empty transcript gives an empty result', () => {
  const r = parseTranscript(path.join(FIXTURES, 'empty.jsonl'));
  assert.deepEqual(r.userMessages, []);
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.commands, []);
  assert.deepEqual(r.tasks, []);
  assert.equal(r.stats.lines, 0);
});

test('missing transcript does not throw', () => {
  const r = parseTranscript(path.join(FIXTURES, 'does-not-exist.jsonl'));
  assert.equal(r.stats.records, 0);
});

test('corrupted lines are skipped and counted', () => {
  const r = parseTranscript(path.join(FIXTURES, 'corrupted.jsonl'), { root: '/work/app' });
  assert.equal(r.stats.corrupted, 3);
  assert.equal(r.userMessages.length, 3);
  assert.equal(r.files.length, 2);
});

test('raw text input and odd shapes are tolerated', () => {
  const text = [
    '{"type":"user","message":{"role":"user","content":[{"type":"image","source":{}}]}}',
    '{"type":"assistant","message":{"role":"assistant","content":"plain string"}}',
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit"}]}}',
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"x","name":"Bash","input":{"command":42}}]}}',
    '{"type":"user","message":null}',
    '[]',
  ].join('\n');
  const r = parseTranscript(text, { isText: true });
  assert.equal(r.stats.corrupted, 0);
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.commands, []);
});

test('huge 5 MB transcript parses quickly and keeps the recent tail', () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, 'huge.jsonl');
    const filler = 'x'.repeat(2000);
    const lines = [];
    let i = 0;
    let size = 0;
    while (size < 5 * 1024 * 1024) {
      const rec = {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: filler }, { type: 'tool_use', id: `b${i}`, name: 'Bash', input: { command: `echo ${i}` } }] },
      };
      const line = JSON.stringify(rec);
      lines.push(line);
      size += line.length + 1;
      i++;
    }
    lines.push(JSON.stringify({ type: 'user', message: { role: 'user', content: 'last message' } }));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    assert.ok(fs.statSync(file).size >= 5 * 1024 * 1024);
    const t0 = Date.now();
    const r = parseTranscript(file);
    const ms = Date.now() - t0;
    assert.ok(ms < 1000, `parse took ${ms}ms`);
    assert.deepEqual(r.userMessages, ['last message']);
    assert.equal(r.commands.at(-1).command, `echo ${i - 1}`);

    // With a small tail window only the end is read and the partial first line is dropped.
    const tail = parseTranscript(file, { maxBytes: 50_000 });
    assert.equal(tail.stats.corrupted, 0);
    assert.ok(tail.commands.length < 30);
    assert.deepEqual(tail.userMessages, ['last message']);
  } finally {
    rm(dir);
  }
});

test('CRLF transcripts with Windows paths', () => {
  const r = parseTranscript(path.join(FIXTURES, 'windows.jsonl'));
  assert.equal(r.stats.corrupted, 0);
  assert.equal(r.cwd, 'C:\\Users\\athul\\proj');
  assert.deepEqual(
    r.files.map((f) => f.path),
    ['src/Header.tsx', 'D:/other/notes.md'],
  );
  assert.deepEqual(r.tasks, [
    { text: 'Fix header', status: 'in_progress' },
    { text: 'Ship', status: 'pending' },
  ]);
});

test('readTail drops the partial first line', () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, 't.jsonl');
    fs.writeFileSync(file, 'aaaaaaaaaa\nbbbb\ncccc\n');
    assert.equal(readTail(file, 8), 'cccc\n');
    assert.equal(readTail(file, 1000), 'aaaaaaaaaa\nbbbb\ncccc\n');
  } finally {
    rm(dir);
  }
});

test('cleanUserText strips harness wrappers', () => {
  assert.equal(cleanUserText('<system-reminder>x</system-reminder>hello'), 'hello');
  assert.equal(cleanUserText('<local-command-stdout>out</local-command-stdout>'), '');
  assert.equal(cleanUserText('<command-name>/clear</command-name>'), '/clear');
  assert.equal(cleanUserText(42), '');
});

test('toRelative keeps outside paths absolute with forward slashes', () => {
  assert.equal(toRelative('/work/app/src/a.js', '/work/app'), 'src/a.js');
  assert.equal(toRelative('/elsewhere/a.js', '/work/app'), '/elsewhere/a.js');
  assert.equal(toRelative('src/a.js', '/work/app'), 'src/a.js');
});
