import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, ensureLines, upsertMarkedBlock } from '../src/cli.js';
import { makeRepo, rm, snapshotTree, tmpdir } from './_helpers.js';

const run = (args, cwd) => {
  const out = [];
  const err = [];
  const code = main(args, { cwd, out: (m) => out.push(m), err: (m) => err.push(m), home: cwd });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

test('init --all twice: the second run changes nothing', () => {
  const repo = makeRepo('main');
  try {
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Project rules\n\nBe nice.\n');
    const first = run(['init', '--all'], repo);
    assert.equal(first.code, 0, first.err);
    const tree1 = snapshotTree(repo);

    const second = run(['init', '--all'], repo);
    assert.equal(second.code, 0);
    assert.match(second.out, /Already set up, nothing changed\./);
    assert.ok(!/\b(created|updated)\b/.test(second.out.split('\n').slice(1, -3).join('\n')), second.out);
    assert.deepEqual(snapshotTree(repo), tree1, 'no file content or mtime changed');

    const gi = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8');
    assert.equal(gi.match(/^\.handoff\/$/gm).length, 1);
    assert.ok(gi.startsWith('node_modules/\n'));
    const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith('# Project rules\n\nBe nice.\n'));
    assert.equal(agents.match(/<!-- handoff:start -->/g).length, 1);
    for (const f of [
      '.handoff/.gitignore',
      '.handoff/runtime/hooks/sessionstart.mjs',
      '.handoff/runtime/src/hooks.js',
      '.handoff/runtime/package.json',
      '.claude/settings.local.json',
      '.claude/skills/handoff/SKILL.md',
      '.claude/skills/handoff-resume/SKILL.md',
      '.agents/skills/handoff/SKILL.md',
      '.agents/skills/handoff-resume/SKILL.md',
      '.cursor/rules/handoff.mdc',
    ]) {
      assert.ok(fs.existsSync(path.join(repo, f)), `missing ${f}`);
    }
    assert.match(fs.readFileSync(path.join(repo, '.claude/skills/handoff-resume/SKILL.md'), 'utf8'), /^name: handoff-resume$/m);
  } finally {
    rm(repo);
  }
});

test('init --claude merges into existing settings without touching other hooks', () => {
  const repo = makeRepo('main');
  try {
    const settingsFile = path.join(repo, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    const mine = { permissions: { allow: ['Bash(npm test)'] }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
    fs.writeFileSync(settingsFile, JSON.stringify(mine, null, 2));
    run(['init', '--claude'], repo);
    run(['init', '--claude'], repo);
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(s.permissions, mine.permissions);
    assert.equal(s.hooks.SessionStart.length, 2);
    assert.equal(s.hooks.SessionStart[0].hooks[0].command, 'echo mine');
    assert.equal(s.hooks.SessionStart[1].matcher, 'startup|resume|clear|compact');
    assert.equal(s.hooks.PreCompact.length, 1);
    assert.equal(s.hooks.SessionEnd.length, 1);
    assert.match(s.hooks.PreCompact[0].hooks[0].command, /^node "\$\{CLAUDE_PROJECT_DIR\}\/\.handoff\/runtime\/hooks\/precompact\.mjs"$/);
  } finally {
    rm(repo);
  }
});

test('vendored runtime hooks run on their own', () => {
  const repo = makeRepo('main');
  try {
    run(['init', '--claude'], repo);
    fs.writeFileSync(path.join(repo, '.handoff', 'main.md'), `# Handoff: main\n\n- Date: ${new Date().toISOString()}\n\n## Next steps\n1. go\n`);
    const script = path.join(repo, '.handoff', 'runtime', 'hooks', 'sessionstart.mjs');
    const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ cwd: repo, source: 'startup' }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /1\. go/);
  } finally {
    rm(repo);
  }
});

test('init --commit keeps .handoff/ out of .gitignore and records commit mode', () => {
  const repo = makeRepo('main');
  try {
    run(['init', '--commit'], repo);
    const gi = fs.existsSync(path.join(repo, '.gitignore')) ? fs.readFileSync(path.join(repo, '.gitignore'), 'utf8') : '';
    assert.ok(!/^\.handoff\/?$/m.test(gi));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo, '.handoff.json'), 'utf8')), { commit: true });
    assert.equal(fs.readFileSync(path.join(repo, '.handoff', '.gitignore'), 'utf8'), 'auto/\nruntime/\n');
    // Running plain init afterwards keeps commit mode from the config.
    const again = run(['init'], repo);
    assert.match(again.out, /commit/);
    assert.ok(!/^\.handoff\/?$/m.test(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8')));
  } finally {
    rm(repo);
  }
});

test('init works outside git', () => {
  const dir = tmpdir();
  try {
    const r = run(['init', '--cursor'], dir);
    assert.equal(r.code, 0);
    assert.ok(fs.existsSync(path.join(dir, '.cursor', 'rules', 'handoff.mdc')));
    assert.ok(fs.existsSync(path.join(dir, '.handoff', 'auto')));
  } finally {
    rm(dir);
  }
});

test('ensureLines recognises existing variants and keeps CRLF files CRLF', () => {
  const dir = tmpdir();
  try {
    const f = path.join(dir, '.gitignore');
    fs.writeFileSync(f, 'dist\r\n/.handoff\r\n');
    assert.equal(ensureLines(f, ['.handoff/'], 'handoff'), 'unchanged');
    assert.equal(ensureLines(f, ['.claude/settings.local.json'], 'handoff'), 'updated');
    assert.equal(fs.readFileSync(f, 'utf8'), 'dist\r\n/.handoff\r\n\r\n# handoff\r\n.claude/settings.local.json\r\n');
  } finally {
    rm(dir);
  }
});

test('upsertMarkedBlock replaces an outdated block in place', () => {
  const dir = tmpdir();
  try {
    const f = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(f, 'top\n\n<!-- handoff:start -->\nold\n<!-- handoff:end -->\n\nbottom\n');
    assert.equal(upsertMarkedBlock(f, '<!-- handoff:start -->\nnew\n<!-- handoff:end -->\n'), 'updated');
    assert.equal(fs.readFileSync(f, 'utf8'), 'top\n\n<!-- handoff:start -->\nnew\n<!-- handoff:end -->\n\nbottom\n');
    assert.equal(upsertMarkedBlock(f, '<!-- handoff:start -->\nnew\n<!-- handoff:end -->\n'), 'unchanged');
  } finally {
    rm(dir);
  }
});

test('init refuses to overwrite invalid settings JSON', () => {
  const repo = makeRepo('main');
  try {
    const settingsFile = path.join(repo, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, '{ broken');
    const r = run(['init', '--claude'], repo);
    assert.equal(r.code, 1);
    assert.match(r.err, /not valid JSON/);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{ broken');
  } finally {
    rm(repo);
  }
});

test('doctor passes after init and fails before it', () => {
  const repo = makeRepo('main');
  try {
    let r = run(['doctor'], repo);
    assert.equal(r.code, 1);
    assert.match(r.out, /FAIL\s+no handoff hooks found/);
    run(['init', '--claude'], repo);
    r = run(['doctor'], repo);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /ok\s+\.handoff\/ is ignored by git/);
    assert.match(r.out, /ok\s+SessionStart hook registered/);
    assert.match(r.out, /All checks passed\./);
  } finally {
    rm(repo);
  }
});

test('doctor recognises the plugin and warns about duplicate hooks', () => {
  const repo = makeRepo('main');
  try {
    const home = tmpdir();
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'handoff@handoff': true } }));
    const out = [];
    main(['init'], { cwd: repo, out: () => {}, err: () => {} });
    const code = main(['doctor'], { cwd: repo, out: (m) => out.push(m), err: () => {}, home });
    assert.equal(code, 0, out.join('\n'));
    assert.match(out.join('\n'), /handoff plugin is enabled/);
    assert.match(out.join('\n'), /warn\s+both the plugin and project hooks are active/);
    rm(home);
  } finally {
    rm(repo);
  }
});
