import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { toRelative, parseTranscript } from '../src/transcript.js';
import { isEnvPath } from '../src/redact.js';
import { slugify } from '../src/store.js';

test('Windows paths relative to a Windows root (path.win32)', () => {
  const root = 'C:\\Users\\athul\\proj';
  assert.equal(toRelative('C:\\Users\\athul\\proj\\src\\x.js', root), 'src/x.js');
  assert.equal(toRelative('c:\\users\\athul\\proj\\src\\x.js', root), 'src/x.js', 'drive letter and case insensitive like Windows');
  assert.equal(toRelative('C:/Users/athul/proj/src/y.js', root), 'src/y.js', 'forward slashes');
  assert.equal(toRelative('D:\\elsewhere\\z.js', root), 'D:/elsewhere/z.js');
  assert.equal(toRelative('C:\\Users\\athul\\proj-other\\a.js', root), 'C:/Users/athul/proj-other/a.js', 'sibling prefix is not inside');
  assert.equal(toRelative('\\\\server\\share\\a.js', root), '//server/share/a.js', 'UNC');
  assert.equal(path.win32.relative(root, 'C:\\Users\\athul\\proj\\a\\b.js'), 'a\\b.js');
});

test('POSIX paths are unaffected', () => {
  assert.equal(toRelative('/home/a/proj/src/x.js', '/home/a/proj'), 'src/x.js');
  assert.equal(toRelative('/home/a/proj-other/x.js', '/home/a/proj'), '/home/a/proj-other/x.js');
});

test('Windows transcript records use the session cwd as root', () => {
  const text = JSON.stringify({
    type: 'assistant',
    cwd: 'C:\\work\\app',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'C:\\work\\app\\lib\\a.ts' } }] },
  });
  const r = parseTranscript(text + '\r\n', { isText: true });
  assert.deepEqual(r.files, [{ path: 'lib/a.ts', edits: 1, writes: 0 }]);
});

test('.env detection with backslashes', () => {
  assert.equal(isEnvPath('C:\\app\\.env'), true);
  assert.equal(isEnvPath('C:\\app\\config\\.env.local'), true);
  assert.equal(isEnvPath('C:\\app\\.envrc'), false);
});

test('branch slugs never contain path separators', () => {
  for (const b of ['feat\\windows\\branch', 'a/b/c', 'x:y', 'con', 'aux.txt']) {
    assert.match(slugify(b), /^[a-z0-9-]+$/);
  }
});
