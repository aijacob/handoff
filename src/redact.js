/**
 * Secret redaction. Every match is replaced with [REDACTED:<type>].
 * Order matters: specific token formats run before the generic assignment rule,
 * and the generic rule skips values that are already redacted.
 */

const KEY_WORDS = 'password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth[_-]?key|private[_-]?key|client[_-]?secret';

export const PATTERNS = [
  {
    type: 'private-key',
    re: /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END \1PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { type: 'aws-access-key', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  {
    type: 'aws-secret-key',
    re: /\b(aws_secret_access_key|aws_secret_key|AWS_SECRET_ACCESS_KEY|AWS_SECRET_KEY)(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}\b/g,
    replace: (m, key, sep) => `${key}${sep}[REDACTED:aws-secret-key]`,
  },
  { type: 'github-token', re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { type: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { type: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  {
    // OpenAI style: sk-..., sk-proj-..., sk-svcacct-... Requires a digit so words like "sk-learn-..." survive.
    type: 'openai-key',
    re: /\bsk-(?!ant-)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/g,
  },
  { type: 'stripe-key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g },
  { type: 'stripe-webhook-secret', re: /\bwhsec_[A-Za-z0-9]{16,}\b/g },
  { type: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { type: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    // scheme://user:password@host  ->  scheme://[REDACTED:connection-string]@host
    type: 'connection-string',
    re: /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s:@/'"`]+):([^\s@/'"`]+)@/gi,
    replace: (m, scheme) => `${scheme}://[REDACTED:connection-string]@`,
  },
  {
    type: 'assignment',
    re: new RegExp(
      `(\\b[A-Za-z0-9_.-]*?(?:${KEY_WORDS})["']?\\s*(?::|=)\\s*)(["']?)(?!\\[REDACTED)([^\\s"'\`,;]{4,})`,
      'gi',
    ),
    replace: (m, lead, quote, value) => {
      const key = lead.toLowerCase();
      const type = /pass|pwd/.test(key) ? 'password' : /token/.test(key) ? 'token' : /key/.test(key) ? 'api-key' : 'secret';
      return `${lead}${quote}[REDACTED:${type}]`;
    },
  },
];

const ENV_PATH = /(^|[\\/])\.env(\.[^\\/]*)?$/i;
const ENV_EXAMPLE = /\.(example|sample|template|dist)$/i;

/** True for .env, .env.local, .env.production and similar (not .env.example). */
export function isEnvPath(p) {
  if (typeof p !== 'string') return false;
  return ENV_PATH.test(p) && !ENV_EXAMPLE.test(p);
}

/**
 * Anything read from a .env file is replaced entirely.
 * Other files go through the normal redaction rules.
 */
export function redactFileContent(filePath, content, opts) {
  if (isEnvPath(filePath)) return '[REDACTED:env-file]';
  return redact(content, opts);
}

/**
 * Pasted dotenv blocks: two or more consecutive KEY=value lines keep the key and lose the value.
 */
export function redactEnvBlocks(text) {
  const lines = text.split('\n');
  const isEnvLine = (l) => /^\s*(?:export\s+)?[A-Z][A-Z0-9_]{1,63}=\S/.test(l);
  for (let i = 0; i < lines.length; i++) {
    if (!isEnvLine(lines[i])) continue;
    let j = i;
    while (j < lines.length && (isEnvLine(lines[j]) || /^\s*#/.test(lines[j]))) j++;
    const envCount = lines.slice(i, j).filter(isEnvLine).length;
    if (envCount >= 2) {
      for (let k = i; k < j; k++) {
        if (isEnvLine(lines[k]) && !lines[k].includes('[REDACTED')) {
          lines[k] = lines[k].replace(/^(\s*(?:export\s+)?[A-Z][A-Z0-9_]{1,63}=).*$/, '$1[REDACTED:env-value]');
        }
      }
    }
    i = j;
  }
  return lines.join('\n');
}

/**
 * Redact secrets from text. opts.extra is a list of {name, re} from config.
 * Safe to run twice: redacted output stays the same.
 */
export function redact(text, { extra = [] } = {}) {
  if (typeof text !== 'string' || text.length === 0) return text;
  let out = text;
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    out = p.replace ? out.replace(p.re, p.replace) : out.replace(p.re, `[REDACTED:${p.type}]`);
  }
  for (const p of extra) {
    if (!p || !(p.re instanceof RegExp)) continue;
    const re = p.re.global ? p.re : new RegExp(p.re.source, p.re.flags + 'g');
    re.lastIndex = 0;
    out = out.replace(re, (m) => (m.startsWith('[REDACTED') ? m : `[REDACTED:${p.name || 'custom'}]`));
  }
  out = redactEnvBlocks(out);
  return out;
}
