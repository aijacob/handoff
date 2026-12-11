import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, validateConfig, DEFAULTS } from '../src/config.js';
import { tmpdir, rm } from './_helpers.js';

test('missing config gives defaults with no warnings', () => {
  const dir = tmpdir();
  try {
    const warnings = [];
    const c = loadConfig(dir, { warn: (m) => warnings.push(m) });
    assert.deepEqual({ ...c, extraRedactPatterns: [] }, { ...DEFAULTS, extraRedactPatterns: [] });
    assert.deepEqual(warnings, []);
  } finally {
    rm(dir);
  }
});

test('valid values are applied', () => {
  const { config, warnings } = validateConfig({ maxAgeDays: 3, maxInjectChars: 4000, autoSnapshots: false, keepSnapshots: 9, commit: true });
  assert.deepEqual(warnings, []);
  assert.equal(config.maxAgeDays, 3);
  assert.equal(config.maxInjectChars, 4000);
  assert.equal(config.autoSnapshots, false);
  assert.equal(config.keepSnapshots, 9);
  assert.equal(config.commit, true);
});

test('each bad value warns and falls back to its default', () => {
  const { config, warnings } = validateConfig({
    maxAgeDays: -1,
    maxInjectChars: 50000,
    autoSnapshots: 'yes',
    keepSnapshots: 0,
    commit: 1,
    extraRedactPatterns: 'nope',
    typo: true,
  });
  assert.equal(warnings.length, 7);
  assert.equal(config.maxAgeDays, DEFAULTS.maxAgeDays);
  assert.equal(config.maxInjectChars, DEFAULTS.maxInjectChars);
  assert.equal(config.autoSnapshots, true);
  assert.equal(config.keepSnapshots, 5);
  assert.equal(config.commit, false);
  assert.deepEqual(config.extraRedactPatterns, []);
});

test('invalid JSON and non-object config warn and use defaults', () => {
  const dir = tmpdir();
  try {
    for (const text of ['{ nope', '[1,2]', '"str"']) {
      fs.writeFileSync(path.join(dir, '.handoff.json'), text);
      const warnings = [];
      const c = loadConfig(dir, { warn: (m) => warnings.push(m) });
      assert.equal(warnings.length, 1, text);
      assert.equal(c.maxAgeDays, 14);
    }
    fs.writeFileSync(path.join(dir, '.handoff.json'), '﻿{"maxAgeDays": 2}');
    assert.equal(loadConfig(dir).maxAgeDays, 2, 'BOM is tolerated');
  } finally {
    rm(dir);
  }
});
