import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { renderAutoSnapshot, truncateSections, buildInjection, relativeTime, splitSections } from '../src/render.js';
import { parseTranscript } from '../src/transcript.js';
import { FIXTURES } from './_helpers.js';

const agentDoc = ({ files = 5, commands = 5, next = 3, done = 3 } = {}) =>
  [
    '# Handoff: feat/login',
    '',
    '- Date: 2026-12-11T10:00:00Z',
    '- Branch: feat/login',
    '- Commit: 3f9a2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a',
    '- Dirty: yes',
    '',
    '## Goal',
    'Ship the login form.',
    '',
    '## Status',
    'on track',
    '',
    '## Done',
    ...Array.from({ length: done }, (_, i) => `- done item ${i} (verified: npm test)`),
    '',
    '## In progress',
    '- validation in src/Login.tsx validateEmail()',
    '',
    '## Next steps',
    ...Array.from({ length: next }, (_, i) => `${i + 1}. next step number ${i} with enough words to matter`),
    '',
    '## Decisions',
    '- zod for validation because it is already a dependency',
    '',
    '## Dead ends',
    '- regex-only validation: missed unicode domains. Do not retry.',
    '',
    '## Files touched',
    ...Array.from({ length: files }, (_, i) => `- \`src/components/deeply/nested/file-${i}.tsx\`: purpose of file ${i}`),
    '',
    '## Commands',
    ...Array.from({ length: commands }, (_, i) => `- \`npm run task-${i} -- --flag value\`: what task ${i} does`),
    '',
    '## Open questions',
    '- Should we support SSO?',
    '',
  ].join('\n');

test('auto snapshot has the expected sections and redacts secrets', () => {
  const parsed = parseTranscript(path.join(FIXTURES, 'session.jsonl'), { root: '/work/app' });
  const git = { isRepo: true, branch: 'feat/login', sha: 'a'.repeat(40), dirty: true, status: ' M src/api.ts', diffStat: ' src/api.ts | 2 +-' };
  const md = renderAutoSnapshot({ parsed, git, now: new Date('2026-12-11T12:00:00Z') });
  for (const h of ['## Recent user messages', '## Tasks', '## Files touched', '## Commands', '## Git status', '## Diff stat']) {
    assert.ok(md.includes(h), `missing ${h}`);
  }
  assert.match(md, /- Date: 2026-12-11T12:00:00.000Z/);
  assert.match(md, /- Branch: feat\/login/);
  assert.match(md, /- Dirty: yes/);
  assert.match(md, /`src\/Login.tsx` \(1 edit, 1 write\)/);
  assert.match(md, /`npm test` \(exit 1\)/);
  assert.match(md, /`git status` \(no result\)/);
  assert.match(md, /\[x\] Build login form/);
  assert.ok(!md.includes('hunter2horse'), 'password redacted');
  assert.ok(!md.includes('abcd1234efgh5678'), 'api key redacted');
  assert.ok(md.includes('[REDACTED:password]'));
});

test('auto snapshot outside git omits git sections and fields', () => {
  const parsed = parseTranscript(path.join(FIXTURES, 'session.jsonl'));
  const md = renderAutoSnapshot({ parsed, git: { isRepo: false }, now: new Date() });
  assert.ok(!md.includes('## Git status'));
  assert.ok(!md.includes('- Commit:'));
  assert.ok(!md.includes('- Dirty:'));
  assert.match(md, /- Branch: feat\/login/, 'falls back to the transcript branch');
});

test('user messages are trimmed to 300 chars and only the last 5 are kept', () => {
  const parsed = { userMessages: Array.from({ length: 8 }, (_, i) => `msg${i} ` + 'y'.repeat(400)), files: [], commands: [], tasks: [] };
  const md = renderAutoSnapshot({ parsed, git: null });
  assert.ok(!md.includes('msg2 '));
  assert.ok(md.includes('msg3 '));
  const line = md.split('\n').find((l) => l.startsWith('1. '));
  assert.ok(line.length <= 303, `line length ${line.length}`);
});

test('no truncation when under budget', () => {
  const doc = agentDoc();
  const { text, truncated } = truncateSections(doc, 100000);
  assert.deepEqual(truncated, []);
  assert.equal(splitSections(text).sections.length, 10);
});

test('truncation cuts Files touched first, then Commands, never Next steps', () => {
  const doc = agentDoc({ files: 80, commands: 80, next: 10 });
  const full = truncateSections(doc, 1e9).text;

  // Budget that only needs part of Files touched removed.
  let r = truncateSections(doc, full.length - 500);
  assert.deepEqual(r.truncated, ['Files touched']);
  assert.ok(r.text.length <= full.length - 500);
  assert.match(r.text, /_\[truncated: \d+ of 80 lines omitted\]_/);

  // Budget that removes all of Files touched and part of Commands.
  const filesSize = splitSections(full).sections.find((s) => s.title === 'Files touched').body.join('\n').length;
  r = truncateSections(doc, full.length - filesSize - 800);
  assert.deepEqual(r.truncated, ['Files touched', 'Commands']);

  // Tiny budget: everything else goes, Next steps stays whole.
  r = truncateSections(doc, 800);
  for (let i = 0; i < 10; i++) assert.ok(r.text.includes(`next step number ${i} with`), `next step ${i} kept`);
  assert.ok(r.text.includes('- Date: 2026-12-11T10:00:00Z'), 'header kept');
  assert.equal(r.truncated[0], 'Files touched');
  assert.equal(r.truncated[1], 'Commands');
  assert.ok(!r.truncated.includes('Next steps'));
});

test('a huge Next steps section is never cut even past the budget', () => {
  const doc = agentDoc({ next: 400 });
  const r = truncateSections(doc, 2000);
  assert.ok(r.text.includes('next step number 399 with'));
  assert.ok(!r.truncated.includes('Next steps'));
});

test('code fences stay balanced after truncation', () => {
  const doc = ['# x', '', '## Git status', '```', ...Array.from({ length: 200 }, (_, i) => ` M file${i}.js`), '```', '', '## Next steps', '1. do it'].join('\n');
  const r = truncateSections(doc, 600);
  const fences = r.text.split('\n').filter((l) => l.trim().startsWith('```')).length;
  assert.equal(fences % 2, 0);
  assert.ok(r.text.includes('1. do it'));
});

test('injection header and cap', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const { text } = buildInjection({
    branch: 'feat/login',
    writtenAt: new Date('2026-12-11T09:00:00Z'),
    content: agentDoc({ files: 300, commands: 300 }),
    now,
    maxChars: 8000,
  });
  assert.ok(text.startsWith('Previous session handoff for branch feat/login, written 3 hours ago. Verify against the current code before acting on it.'));
  assert.ok(text.length <= 8000, `length ${text.length}`);
  assert.ok(text.includes('## Next steps'));
});

test('relative time', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  assert.equal(relativeTime(new Date('2026-12-11T11:59:50Z'), now), 'just now');
  assert.equal(relativeTime(new Date('2026-12-11T11:59:00Z'), now), '1 minute ago');
  assert.equal(relativeTime(new Date('2026-12-11T11:15:00Z'), now), '45 minutes ago');
  assert.equal(relativeTime(new Date('2026-12-10T12:00:00Z'), now), '24 hours ago');
  assert.equal(relativeTime(new Date('2026-12-01T12:00:00Z'), now), '10 days ago');
});
