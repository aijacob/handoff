import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './_helpers.js';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const pkg = json('package.json');
const plugin = json('.claude-plugin/plugin.json');
const market = json('.claude-plugin/marketplace.json');
const hooks = json('hooks/hooks.json');

// Field rules below follow docs/REFERENCES.md (plugin manifest and marketplace references).

test('plugin.json', () => {
  assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, 'kebab-case name');
  assert.ok(!/^(claude|anthropic|cc-plugin)-/.test(plugin.name), 'not a reserved name');
  assert.equal(plugin.version, pkg.version, 'plugin and npm versions match');
  assert.equal(typeof plugin.author?.name, 'string');
  assert.equal(plugin.license, 'Apache-2.0');
  assert.doesNotThrow(() => new URL(plugin.homepage));
});

test('marketplace.json', () => {
  assert.match(market.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.equal(typeof market.owner?.name, 'string');
  assert.equal(market.plugins.length, 1);
  const [entry] = market.plugins;
  assert.equal(entry.name, plugin.name);
  assert.equal(entry.source, './');
  assert.ok(!('version' in entry), 'version lives in plugin.json only');
});

test('hooks.json uses the documented wrapper, events and commands', () => {
  assert.deepEqual(Object.keys(hooks.hooks).sort(), ['PreCompact', 'SessionEnd', 'SessionStart']);
  for (const [event, groups] of Object.entries(hooks.hooks)) {
    for (const g of groups) {
      for (const h of g.hooks) {
        assert.equal(h.type, 'command');
        assert.equal(typeof h.timeout, 'number');
        const m = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/[a-z]+\.mjs)"$/.exec(h.command);
        assert.ok(m, `${event} command is node + quoted plugin path: ${h.command}`);
        assert.ok(fs.existsSync(path.join(ROOT, m[1])), `${m[1]} exists`);
      }
    }
  }
  assert.equal(hooks.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact');
});

test('no top-level bin/ directory (claude.ai and Cowork refuse those plugins)', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'bin')), false);
});

test('package.json bin, files and engines', () => {
  assert.equal(pkg.name, '@aijacob/handoff');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.engines.node, '>=20');
  assert.deepEqual(pkg.dependencies, undefined, 'zero runtime dependencies');
  const bin = read(pkg.bin.handoff);
  assert.ok(bin.startsWith('#!/usr/bin/env node\n'));
  for (const f of pkg.files) assert.ok(fs.existsSync(path.join(ROOT, f)), `files entry ${f} exists`);
});

test('skills use portable frontmatter only', () => {
  for (const dir of fs.readdirSync(path.join(ROOT, 'skills'))) {
    const text = read(`skills/${dir}/SKILL.md`);
    const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(m, `${dir} has frontmatter on line 1`);
    const keys = m[1].split('\n').map((l) => l.split(':')[0]);
    assert.deepEqual(keys, ['name', 'description']);
    assert.match(m[1], new RegExp(`^name: ${dir}$`, 'm'));
    const desc = /^description: (.+)$/m.exec(m[1])[1];
    assert.ok(desc.length < 1024, `${dir} description length ${desc.length}`);
  }
});

test('CHANGELOG has an entry for the current version', () => {
  assert.match(read('CHANGELOG.md'), new RegExp(`## \\[${pkg.version.replace(/\./g, '\\.')}\\]`));
});

test('no em dashes anywhere in the repo text', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'node_modules'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(md|mdc|js|mjs|json|yml|svg|txt|html|css|py)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes(String.fromCharCode(0x2014))) {
        offenders.push(path.relative(ROOT, p));
      }
    }
  };
  walk(ROOT);
  assert.deepEqual(offenders, []);
});
