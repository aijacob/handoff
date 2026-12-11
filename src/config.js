import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_FILE = '.handoff.json';

export const DEFAULTS = Object.freeze({
  maxAgeDays: 14,
  maxInjectChars: 8000,
  autoSnapshots: true,
  keepSnapshots: 5,
  commit: false,
  extraRedactPatterns: [],
});

const isPosInt = (v) => Number.isInteger(v) && v > 0;

const VALIDATORS = {
  maxAgeDays: (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0) || 'must be a positive number',
  maxInjectChars: (v) => (isPosInt(v) && v >= 500 && v <= 10000) || 'must be an integer between 500 and 10000',
  autoSnapshots: (v) => typeof v === 'boolean' || 'must be true or false',
  keepSnapshots: (v) => (isPosInt(v) && v <= 100) || 'must be an integer between 1 and 100',
  commit: (v) => typeof v === 'boolean' || 'must be true or false',
  extraRedactPatterns: (v) => Array.isArray(v) || 'must be an array of regex strings',
};

/**
 * Validate a raw config object. Returns { config, warnings } and never throws.
 * Invalid keys fall back to their defaults with a warning.
 */
export function validateConfig(raw) {
  const warnings = [];
  const config = { ...DEFAULTS, extraRedactPatterns: [] };
  if (raw === undefined || raw === null) return { config, warnings };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(`${CONFIG_FILE} must be a JSON object, using defaults`);
    return { config, warnings };
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key === '$schema') continue;
    const check = VALIDATORS[key];
    if (!check) {
      warnings.push(`${CONFIG_FILE}: unknown key "${key}" ignored`);
      continue;
    }
    const ok = check(value);
    if (ok !== true) {
      warnings.push(`${CONFIG_FILE}: "${key}" ${ok}, using default ${JSON.stringify(DEFAULTS[key])}`);
      continue;
    }
    config[key] = value;
  }
  // Compile extra patterns individually so one bad regex does not drop the rest.
  const compiled = [];
  for (const [i, p] of (config.extraRedactPatterns || []).entries()) {
    const source = typeof p === 'string' ? p : p && typeof p.pattern === 'string' ? p.pattern : null;
    const name = p && typeof p === 'object' && typeof p.name === 'string' ? p.name : 'custom';
    if (!source) {
      warnings.push(`${CONFIG_FILE}: extraRedactPatterns[${i}] must be a string or {name, pattern}, skipped`);
      continue;
    }
    try {
      compiled.push({ name: name.replace(/[^a-z0-9-]/gi, '-').toLowerCase() || 'custom', re: new RegExp(source, 'g') });
    } catch (err) {
      warnings.push(`${CONFIG_FILE}: extraRedactPatterns[${i}] is not a valid regex (${err.message}), skipped`);
    }
  }
  config.extraRedactPatterns = compiled;
  return { config, warnings };
}

/** Load and validate .handoff.json from the project root. Bad config warns and uses defaults. */
export function loadConfig(root, { warn = () => {} } = {}) {
  const file = path.join(root, CONFIG_FILE);
  let raw;
  try {
    raw = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code !== 'ENOENT') warn(`${CONFIG_FILE} could not be read (${err.message}), using defaults`);
    raw = undefined;
  }
  const { config, warnings } = validateConfig(raw);
  for (const w of warnings) warn(w);
  return config;
}

export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
