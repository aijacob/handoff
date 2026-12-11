// Regenerates test/fixtures/*. Run from the repo root: node scripts/make-fixtures.mjs
import fs from 'node:fs';
const cwd = '/work/app';
const base = { cwd, gitBranch: 'feat/login', sessionId: 's1', isSidechain: false, userType: 'external', version: '2.1.300' };
let n = 0;
const ts = () => `2026-12-11T10:${String(n++).padStart(2,'0')}:00.000Z`;
const user = (content, extra={}) => ({ ...base, type: 'user', uuid: 'u'+n, timestamp: ts(), message: { role: 'user', content }, ...extra });
const asst = (blocks) => ({ ...base, type: 'assistant', uuid: 'a'+n, timestamp: ts(), message: { role: 'assistant', content: blocks } });
const tu = (id, name, input) => ({ type: 'tool_use', id, name, input });
const tr = (id, content, is_error) => ({ type: 'tool_result', tool_use_id: id, content, ...(is_error === undefined ? {} : { is_error }) });
const recs = [
  { type: 'queue-operation', operation: 'enqueue', sessionId: 's1', timestamp: ts() },
  user('Add a login form with email and password validation'),
  asst([{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'Starting.' }, tu('t1', 'TaskCreate', { subject: 'Build login form', description: 'd', activeForm: 'Building' })]),
  user([tr('t1', [{ type: 'text', text: 'Task #1 created successfully: Build login form' }])]),
  asst([tu('t2', 'TaskCreate', { subject: 'Write tests', description: 'd' })]),
  user([tr('t2', 'Task #2 created successfully: Write tests')]),
  asst([tu('t3', 'TaskUpdate', { taskId: '1', status: 'in_progress' })]),
  user([tr('t3', 'Updated task #1 status')]),
  asst([tu('w1', 'Write', { file_path: '/work/app/src/Login.tsx', content: 'export const Login = () => null' })]),
  user([tr('w1', 'File created')], { toolUseResult: { type: 'create' } }),
  asst([tu('e1', 'Edit', { file_path: '/work/app/src/Login.tsx', old_string: 'a', new_string: 'b' })]),
  user([tr('e1', 'ok')]),
  asst([tu('e2', 'Edit', { file_path: '/work/app/src/api.ts', old_string: 'a', new_string: 'b' })]),
  user([tr('e2', 'ok')]),
  asst([tu('b1', 'Bash', { command: 'npm test', description: 'Run tests' })]),
  user([tr('b1', 'Exit code 1\nFAIL src/Login.test.tsx', true)], { toolUseResult: 'Error: Exit code 1' }),
  user('<system-reminder>ignore me</system-reminder>The test fails on empty email, fix that first'),
  asst([tu('b2', 'Bash', { command: 'export DB_PASSWORD=hunter2horse && npm run build', description: 'Build' })]),
  user([tr('b2', [{ type: 'text', text: 'built' }], false)], { toolUseResult: { stdout: 'built', stderr: '', interrupted: false, isImage: false } }),
  { ...asst([tu('sub1', 'Bash', { command: 'echo from-subagent' })]), isSidechain: true },
  user('meta message', { isMeta: true }),
  asst([tu('b3', 'Bash', { command: 'git status' })]),
  asst([tu('t4', 'TaskUpdate', { taskId: '1', status: 'completed' })]),
  user([tr('t4', 'Updated task #1 status')]),
  user('Use api_key=abcd1234efgh5678 for the API'),
];
const lines = recs.map((r) => JSON.stringify(r));
fs.writeFileSync('test/fixtures/session.jsonl', lines.join('\n') + '\n');
// corrupted: same + a broken line in the middle and a non-object line
const corrupt = [...lines.slice(0, 5), '{"type":"user","message":{"role":', 'null', '42', ...lines.slice(5)];
fs.writeFileSync('test/fixtures/corrupted.jsonl', corrupt.join('\n') + '\n');
// windows paths + CRLF
const winBase = { ...base, cwd: 'C:\\Users\\athul\\proj' };
const win = [
  { ...winBase, type: 'user', message: { role: 'user', content: 'Fix the header on Windows' } },
  { ...winBase, type: 'assistant', message: { role: 'assistant', content: [tu('w', 'Edit', { file_path: 'C:\\Users\\athul\\proj\\src\\Header.tsx' })] } },
  { ...winBase, type: 'assistant', message: { role: 'assistant', content: [tu('w2', 'Write', { file_path: 'D:\\other\\notes.md' })] } },
  { ...winBase, type: 'assistant', message: { role: 'assistant', content: [tu('w3', 'TodoWrite', { todos: [{ content: 'Fix header', status: 'in_progress' }, { content: 'Ship', status: 'pending' }] })] } },
];
fs.writeFileSync('test/fixtures/windows.jsonl', win.map((r) => JSON.stringify(r)).join('\r\n') + '\r\n');
fs.writeFileSync('test/fixtures/empty.jsonl', '');
fs.writeFileSync('test/fixtures/sessionstart-input.json', JSON.stringify({ session_id: 'abc123', transcript_path: 'test/fixtures/session.jsonl', cwd: '.', hook_event_name: 'SessionStart', source: 'clear', model: 'claude-opus-5-5' }, null, 2) + '\n');
fs.writeFileSync('test/fixtures/precompact-input.json', JSON.stringify({ session_id: 'abc123', transcript_path: 'test/fixtures/session.jsonl', cwd: '.', hook_event_name: 'PreCompact', trigger: 'manual', custom_instructions: null }, null, 2) + '\n');
console.log('ok', lines.length);
