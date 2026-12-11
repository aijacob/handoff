import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactFileContent, isEnvPath, redactEnvBlocks } from '../src/redact.js';
import { validateConfig } from '../src/config.js';

// Provider-format test values are assembled at runtime so the repo never contains a
// literal that looks like a real token (and secret scanners stay quiet).
const j = (...parts) => parts.join('');
const A = 'abcdefghijklmnopqrstuvwxyz';
const N = '0123456789';

const POSITIVE = [
  ['aws access key', j('AKIA', 'IOSFODNN7EXAMPLE'), 'aws-access-key'],
  ['aws temp key', j('ASIA', 'ZZZZ1234ZZZZ5678'), 'aws-access-key'],
  ['aws secret', j('aws_secret_access_key = ', 'wJalrXUtnFEMI/K7MDENG', '/bPxRfiCYEXAMPLEKEY'), 'aws-secret-key'],
  ['github classic token', j('gh', 'p_', A.slice(0, 26), N), 'github-token'],
  ['github oauth token', j('gh', 'o_', N, A.slice(0, 26)), 'github-token'],
  ['github fine-grained pat', j('github', '_pat_', '11ABCDEFG0', A, '_', N, A), 'github-token'],
  ['openai key', j('sk', '-', 'abc123', A, N), 'openai-key'],
  ['openai project key', j('sk', '-proj-', 'Ab3', A, N, A), 'openai-key'],
  ['anthropic key', j('sk', '-ant-', 'api03-', A, N, '-', A), 'anthropic-key'],
  ['stripe secret', j('sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'), 'stripe-key'],
  ['stripe restricted', j('rk', '_test_', '51H', A.slice(0, 20)), 'stripe-key'],
  ['stripe webhook', j('wh', 'sec_', A, N), 'stripe-webhook-secret'],
  ['slack bot token', j('xo', 'xb-', '1234567890-', '0987654321', '-', A.slice(0, 24)), 'slack-token'],
  ['slack webhook', j('https://hooks.slack.com', '/services/', 'T00000000/B00000000/', 'XXXXXXXXXXXXXXXXXXXXXXXX'), 'slack-webhook'],
  ['jwt', j('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'), 'jwt'],
  ['rsa private key', j('-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA ', 'PRIVATE KEY-----'), 'private-key'],
  ['openssh private key', j('-----BEGIN OPENSSH ', 'PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH ', 'PRIVATE KEY-----'), 'private-key'],
  ['plain private key', j('-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQ\n-----END ', 'PRIVATE KEY-----'), 'private-key'],
  ['postgres url', 'postgres://admin:S3cretPass@db.example.com:5432/app', 'connection-string'],
  ['mongodb srv url', 'mongodb+srv://user:p%40ss@cluster0.example.net/db', 'connection-string'],
  ['redis url', 'redis://default:hunter22@localhost:6379', 'connection-string'],
  ['password assignment', 'password=hunter2horse', 'password'],
  ['env-style password', 'DB_PASSWORD="correct horse"', 'password'],
  ['json password', '{"password": "hunter2horse"}', 'password'],
  ['yaml secret', 'client_secret: abcdef123456', 'secret'],
  ['token assignment', 'GITHUB_TOKEN=abcd1234efgh', 'token'],
  ['api key assignment', 'api_key=abcd1234efgh5678', 'api-key'],
  ['apiKey camelCase', 'apiKey: "abcd1234efgh"', 'api-key'],
  ['url query token', 'https://x.test/cb?token=abcd1234efgh&x=1', 'token'],
  ['export secret', 'export MY_SECRET=topsecretvalue', 'secret'],
];

const NEGATIVE = [
  ['ordinary prose', 'Add a login form with email and password validation'],
  ['tokenizer assignment', 'const tokenizer = createTokenizer()'],
  ['max tokens', 'max_tokens = 4096'],
  ['short value', 'password=abc'],
  ['empty password', 'password='],
  ['equality check', 'if (token == null) return'],
  ['sk-learn words', 'pip install sk-learn-is-not-a-real-package-name'],
  ['desk-lamp', 'buy a desk-lamp-with-a-very-long-product-name'],
  ['stripe publishable key', j('pk', '_live_', 'abcdefghijklmnop')],
  ['url without credentials', 'https://example.com/path@section'],
  ['url with user only', 'ssh://git@github.com/aijacob/handoff.git'],
  ['aws-like but short', 'AKIA1234'],
  ['git sha', 'commit 3f9a2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a'],
  ['uuid', 'session 550e8400-e29b-41d4-a716-446655440000'],
  ['already redacted', 'password=[REDACTED:password]'],
  ['begin certificate', '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----'],
  ['eyJ not a jwt', 'eyJhbGciOi is a base64 prefix'],
  ['markdown about passwords', 'The password field must be at least 8 characters.'],
];

for (const [name, input, type] of POSITIVE) {
  test(`redacts ${name}`, () => {
    const out = redact(`before ${input} after`);
    assert.match(out, new RegExp(`\\[REDACTED:${type}\\]`), out);
    assert.ok(out.startsWith('before '), 'surrounding text is kept');
    assert.ok(out.endsWith(' after') || type === 'private-key', 'surrounding text is kept');
    assert.equal(redact(out), out, 'redaction is idempotent');
  });
}

for (const [name, input] of NEGATIVE) {
  test(`leaves ${name} alone`, () => {
    assert.equal(redact(input), input);
  });
}

test('connection strings keep scheme and host', () => {
  assert.equal(
    redact('postgres://admin:S3cretPass@db.example.com:5432/app'),
    'postgres://[REDACTED:connection-string]@db.example.com:5432/app',
  );
});

test('assignments keep the key name', () => {
  assert.equal(redact('DB_PASSWORD=hunter2horse npm start'), 'DB_PASSWORD=[REDACTED:password] npm start');
});

test('.env files are replaced entirely', () => {
  assert.equal(isEnvPath('.env'), true);
  assert.equal(isEnvPath('/app/.env.local'), true);
  assert.equal(isEnvPath('C:\\app\\.env.production'), true);
  assert.equal(isEnvPath('.env.example'), false);
  assert.equal(isEnvPath('environment.ts'), false);
  assert.equal(isEnvPath(undefined), false);
  assert.equal(redactFileContent('.env', 'A=1\nB=2'), '[REDACTED:env-file]');
  assert.equal(redactFileContent('notes.md', 'hello'), 'hello');
});

test('pasted dotenv blocks lose their values', () => {
  const text = 'here is my env:\nDATABASE_URL=postgres://localhost/db\n# comment\nAPI_BASE=https://api.test\nPORT=3000\ndone';
  const out = redactEnvBlocks(text);
  assert.match(out, /DATABASE_URL=\[REDACTED:env-value\]/);
  assert.match(out, /PORT=\[REDACTED:env-value\]/);
  assert.match(out, /^here is my env:$/m);
  assert.match(out, /^# comment$/m);
  assert.equal(redactEnvBlocks('NODE_ENV=production npm start'), 'NODE_ENV=production npm start', 'a single line is not a block');
});

test('extra patterns from config', () => {
  const { config, warnings } = validateConfig({ extraRedactPatterns: ['INTERNAL-[0-9]{6}', { name: 'Ticket Key', pattern: 'TK_[A-Z]{4}' }, '('] });
  assert.equal(config.extraRedactPatterns.length, 2);
  assert.equal(warnings.length, 1, 'the bad regex is reported');
  const out = redact('id INTERNAL-123456 and TK_ABCD', { extra: config.extraRedactPatterns });
  assert.equal(out, 'id [REDACTED:custom] and [REDACTED:ticket-key]');
});

test('non-strings pass through', () => {
  assert.equal(redact(''), '');
  assert.equal(redact(undefined), undefined);
});

test('suite size', () => {
  assert.ok(POSITIVE.length + NEGATIVE.length >= 30);
});
