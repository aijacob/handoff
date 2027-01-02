import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, validateConfig, CONFIG_FILE, stripBom } from './config.js';
import { gitInfo, git } from './git.js';
import { parseTranscript } from './transcript.js';
import { renderAutoSnapshot } from './render.js';
import { selfIgnoreContent } from './hooks.js';
import {
  slugify,
  resolveHandoff,
  snapshotFile,
  writeAtomic,
  pruneSnapshots,
  pruneAll,
  handoffDir,
  autoDir,
  NO_GIT_SLUG,
} from './store.js';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_NAMES = { SessionStart: 'sessionstart', PreCompact: 'precompact', SessionEnd: 'sessionend' };
const HOOK_MATCHERS = { SessionStart: 'startup|resume|clear|compact', PreCompact: 'manual|auto', SessionEnd: null };
const MARK_START = '<!-- handoff:start -->';
const MARK_END = '<!-- handoff:end -->';

const HELP = `handoff: save where your agent was, restore it next session.

Usage:
  handoff init [--claude|--codex|--cursor|--opencode|--all] [--commit]
                                  Set up this project (idempotent). Default: --claude
  handoff show [--branch <name>]  Print the handoff for the current (or given) branch
  handoff snapshot --transcript <file>
                                  Build an auto snapshot from a transcript .jsonl
  handoff prune                   Keep only the newest snapshots per branch
  handoff doctor                  Check the setup and print fixes

Options:
  -h, --help                      Show this help
  -v, --version                   Show the version

Claude Code users: the plugin is the easiest install.
  /plugin marketplace add aijacob/handoff
  /plugin install handoff@handoff
`;

const COMMAND_FLAGS = {
  init: { bool: ['claude', 'codex', 'cursor', 'opencode', 'all', 'commit'], value: [] },
  show: { bool: [], value: ['branch'] },
  snapshot: { bool: [], value: ['transcript'] },
  prune: { bool: [], value: [] },
  doctor: { bool: [], value: [] },
};

export function version() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

/** Parse argv. Returns { command, flags } or { error }. */
export function parseArgs(argv) {
  const args = [...argv];
  if (args.some((a) => a === '-h' || a === '--help')) return { command: 'help', flags: {} };
  if (args.some((a) => a === '-v' || a === '--version')) return { command: 'version', flags: {} };
  const command = args.shift();
  if (!command) return { command: 'help', flags: {} };
  const spec = COMMAND_FLAGS[command];
  if (!spec) return { error: `unknown command "${command}"` };
  const flags = {};
  while (args.length) {
    const a = args.shift();
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) return { error: `unexpected argument "${a}"` };
    const [, name, inline] = m;
    if (spec.bool.includes(name)) {
      if (inline !== undefined) return { error: `--${name} takes no value` };
      flags[name] = true;
    } else if (spec.value.includes(name)) {
      const v = inline !== undefined ? inline : args.shift();
      if (v === undefined || v === '' || v.startsWith('--')) return { error: `--${name} needs a value` };
      flags[name] = v;
    } else return { error: `unknown flag "--${name}" for ${command}` };
  }
  return { command, flags };
}

function projectRoot(cwd) {
  const info = gitInfo(cwd);
  return { root: info.isRepo ? info.root : cwd, info };
}

/** Write only when content differs. Returns created | updated | unchanged. */
export function writeIfChanged(file, content) {
  let existing = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    /* missing */
  }
  if (existing === content) return 'unchanged';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return existing === null ? 'created' : 'updated';
}

/** Ensure lines exist in a .gitignore-style file without duplicating them. */
export function ensureLines(file, lines, comment) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    /* missing */
  }
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const variants = (l) => [l, l.replace(/\/$/, ''), '/' + l, '/' + l.replace(/\/$/, '')];
  const missing = lines.filter((l) => !variants(l).some((v) => have.has(v)));
  if (!missing.length) return 'unchanged';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const prefix = text && !text.endsWith('\n') ? eol : '';
  const block = [comment ? `# ${comment}` : null, ...missing].filter(Boolean).join(eol) + eol;
  fs.writeFileSync(file, text + prefix + (text ? eol : '') + block);
  return text ? 'updated' : 'created';
}

/** Insert or replace the marked handoff block in AGENTS.md-style files. */
export function upsertMarkedBlock(file, block) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    /* missing */
  }
  const body = block.trim();
  const start = text.indexOf(MARK_START);
  const end = text.indexOf(MARK_END);
  let next;
  if (start !== -1 && end > start) {
    next = text.slice(0, start) + body + text.slice(end + MARK_END.length);
  } else {
    next = text ? text.replace(/\s*$/, '') + '\n\n' + body + '\n' : body + '\n';
  }
  if (next === text) return 'unchanged';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return text ? 'updated' : 'created';
}

function readPackageFile(rel) {
  return fs.readFileSync(path.join(PACKAGE_ROOT, rel), 'utf8');
}

/** The resume skill is renamed outside the plugin so it never replaces the built-in /resume. */
function resumeSkillAs(name) {
  return readPackageFile('skills/resume/SKILL.md').replace(/^name:\s*resume\s*$/m, `name: ${name}`);
}

function readJson(file) {
  try {
    return JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`${file} is not valid JSON (${err.message}); fix it and run init again`);
  }
}

/** Merge handoff hooks into a Claude Code settings file. Existing hooks are left alone. */
export function mergeClaudeSettings(file, commandFor) {
  const settings = readJson(file);
  const before = JSON.stringify(settings, null, 2) + '\n';
  settings.hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
  for (const [event, name] of Object.entries(HOOK_NAMES)) {
    const groups = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    const present = groups.some(
      (g) => Array.isArray(g?.hooks) && g.hooks.some((h) => typeof h?.command === 'string' && h.command.includes(`/hooks/${name}.mjs`) && h.command.includes('handoff')),
    );
    if (!present) {
      const group = { hooks: [{ type: 'command', command: commandFor(name), timeout: 10 }] };
      if (HOOK_MATCHERS[event]) group.matcher = HOOK_MATCHERS[event];
      groups.push(group);
    }
    settings.hooks[event] = groups;
  }
  const after = JSON.stringify(settings, null, 2) + '\n';
  if (after === before && fs.existsSync(file)) return 'unchanged';
  return writeIfChanged(file, after);
}

/** Copy the hook runtime into .handoff/runtime so project hooks do not depend on an npx cache path. */
function vendorRuntime(root, report) {
  const dest = path.join(handoffDir(root), 'runtime');
  const files = [
    ...['precompact.mjs', 'sessionstart.mjs', 'sessionend.mjs'].map((f) => `hooks/${f}`),
    ...fs.readdirSync(path.join(PACKAGE_ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`),
  ];
  for (const rel of files) report(path.join(dest, rel), writeIfChanged(path.join(dest, rel), readPackageFile(rel)));
  report(
    path.join(dest, 'package.json'),
    writeIfChanged(path.join(dest, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2) + '\n'),
  );
}

export function cmdInit(flags, { cwd, out }) {
  const { root, info } = projectRoot(cwd);
  const agents = flags.all
    ? ['claude', 'codex', 'cursor', 'opencode']
    : ['claude', 'codex', 'cursor', 'opencode'].filter((a) => flags[a]);
  if (!agents.length) agents.push('claude');
  const results = [];
  const report = (file, status) => results.push({ file: path.relative(root, file).split(path.sep).join('/'), status });

  const cfgFile = path.join(root, CONFIG_FILE);
  const existingCfg = fs.existsSync(cfgFile) ? readJson(cfgFile) : null;
  const commit = flags.commit ? true : existingCfg && existingCfg.commit === true;
  if (flags.commit) {
    const cfg = { ...(existingCfg || {}), commit: true };
    report(cfgFile, writeIfChanged(cfgFile, JSON.stringify(cfg, null, 2) + '\n'));
  }

  fs.mkdirSync(autoDir(root), { recursive: true });
  report(path.join(handoffDir(root), '.gitignore'), writeIfChanged(path.join(handoffDir(root), '.gitignore'), selfIgnoreContent(commit)));
  const ignoreLines = commit ? [] : ['.handoff/'];
  if (agents.includes('claude')) ignoreLines.push('.claude/settings.local.json');
  if (ignoreLines.length) report(path.join(root, '.gitignore'), ensureLines(path.join(root, '.gitignore'), ignoreLines, 'handoff'));

  if (agents.includes('claude')) {
    vendorRuntime(root, report);
    const settings = path.join(root, '.claude', 'settings.local.json');
    report(settings, mergeClaudeSettings(settings, (name) => `node "\${CLAUDE_PROJECT_DIR}/.handoff/runtime/hooks/${name}.mjs"`));
    report(
      path.join(root, '.claude/skills/handoff/SKILL.md'),
      writeIfChanged(path.join(root, '.claude/skills/handoff/SKILL.md'), readPackageFile('skills/handoff/SKILL.md')),
    );
    report(
      path.join(root, '.claude/skills/handoff-resume/SKILL.md'),
      writeIfChanged(path.join(root, '.claude/skills/handoff-resume/SKILL.md'), resumeSkillAs('handoff-resume')),
    );
  }
  if (agents.includes('codex')) {
    report(
      path.join(root, '.agents/skills/handoff/SKILL.md'),
      writeIfChanged(path.join(root, '.agents/skills/handoff/SKILL.md'), readPackageFile('skills/handoff/SKILL.md')),
    );
    report(
      path.join(root, '.agents/skills/handoff-resume/SKILL.md'),
      writeIfChanged(path.join(root, '.agents/skills/handoff-resume/SKILL.md'), resumeSkillAs('handoff-resume')),
    );
  }
  if (agents.includes('codex') || agents.includes('opencode')) {
    report(path.join(root, 'AGENTS.md'), upsertMarkedBlock(path.join(root, 'AGENTS.md'), readPackageFile('adapters/AGENTS.md')));
  }
  if (agents.includes('cursor')) {
    report(
      path.join(root, '.cursor/rules/handoff.mdc'),
      writeIfChanged(path.join(root, '.cursor/rules/handoff.mdc'), readPackageFile('adapters/.cursor/rules/handoff.mdc')),
    );
  }

  out(`handoff init (${agents.join(', ')}${commit ? ', commit' : ''}) in ${root}`);
  for (const r of results) out(`  ${r.status.padEnd(9)} ${r.file}`);
  if (commit && info.isRepo && git(root, ['check-ignore', '-q', '.handoff/probe.md']) !== null) {
    out('');
    out('Note: commit mode is on, but your .gitignore still ignores .handoff/. Remove that line to commit handoffs.');
  }
  if (agents.includes('claude')) {
    out('');
    out('Claude Code: project hooks and skills are installed (/handoff, /handoff-resume).');
    out('If you installed the handoff plugin instead, you do not need --claude; doctor warns about duplicate hooks.');
  }
  const changed = results.filter((r) => r.status !== 'unchanged').length;
  out(changed ? `${changed} file(s) written.` : 'Already set up, nothing changed.');
  return 0;
}

export function cmdShow(flags, { cwd, out, err }) {
  const { root, info } = projectRoot(cwd);
  const branch = flags.branch || (info.isRepo ? info.branch : null);
  const slug = flags.branch ? slugify(flags.branch) : info.isRepo ? slugify(info.branch) : NO_GIT_SLUG;
  const { handoff: found, newer } = resolveHandoff(root, slug, branch);
  if (!found) {
    err(`No handoff for branch ${branch || 'no-git'} (looked for .handoff/${slug}.md and .handoff/auto/${slug}-*.md).`);
    err('Write one with /handoff:handoff (plugin) or /handoff, or build one with: handoff snapshot --transcript <file>');
    return 1;
  }
  // Same order as the session start hook: work done after the handoff comes first.
  for (const h of newer ? [newer, found] : [found]) {
    const label = h === newer ? 'auto, newer than the handoff' : h.kind;
    out(`<!-- ${path.relative(root, h.path).split(path.sep).join('/')} (${label}) -->`);
    out(h.content.replace(/\r\n/g, '\n').trimEnd());
  }
  return 0;
}

export function cmdSnapshot(flags, { cwd, out, err }) {
  if (!flags.transcript) {
    err('snapshot needs --transcript <file>');
    return 2;
  }
  const file = path.resolve(cwd, flags.transcript);
  if (!fs.existsSync(file)) {
    err(`Transcript not found: ${file}`);
    return 1;
  }
  const { root } = projectRoot(cwd);
  const config = loadConfig(root, { warn: (m) => err(`warning: ${m}`) });
  const parsed = parseTranscript(file, { root });
  if (!parsed.userMessages.length && !parsed.files.length && !parsed.commands.length) {
    err(`Nothing to save: no user messages, edits or commands found in ${file}.`);
    return 1;
  }
  const g = gitInfo(root, { withStatus: true });
  const slug = g.isRepo ? slugify(g.branch) : NO_GIT_SLUG;
  const now = new Date();
  const target = snapshotFile(root, slug, now);
  const content = renderAutoSnapshot({ parsed, git: g, now, reason: 'built with handoff snapshot', redactOpts: { extra: config.extraRedactPatterns } });
  fs.mkdirSync(handoffDir(root), { recursive: true });
  if (!fs.existsSync(path.join(handoffDir(root), '.gitignore'))) {
    fs.writeFileSync(path.join(handoffDir(root), '.gitignore'), selfIgnoreContent(config.commit));
  }
  writeAtomic(target, content);
  pruneSnapshots(root, slug, config.keepSnapshots);
  // Relative to the project root, not the cwd: on Windows the cwd can use an 8.3 short name
  // (C:\Users\RUNNER~1) for the same folder git reports by its long name.
  out(path.relative(root, target).split(path.sep).join('/'));
  if (parsed.stats.corrupted) err(`warning: skipped ${parsed.stats.corrupted} unreadable line(s) in the transcript`);
  return 0;
}

export function cmdPrune(flags, { cwd, out, err }) {
  const { root } = projectRoot(cwd);
  const config = loadConfig(root, { warn: (m) => err(`warning: ${m}`) });
  const removed = pruneAll(root, config.keepSnapshots);
  out(`Removed ${removed.length} snapshot(s), keeping the newest ${config.keepSnapshots} per branch.`);
  return 0;
}

function settingsCandidates(root, home) {
  return [
    path.join(root, '.claude', 'settings.local.json'),
    path.join(root, '.claude', 'settings.json'),
    path.join(home, '.claude', 'settings.json'),
  ];
}

export function cmdDoctor(flags, { cwd, out, env = process.env, home = os.homedir() }) {
  const { root, info } = projectRoot(cwd);
  let failures = 0;
  const ok = (m) => out(`  ok    ${m}`);
  const warn = (m, fix) => out(`  warn  ${m}${fix ? `\n        fix: ${fix}` : ''}`);
  const fail = (m, fix) => {
    failures++;
    out(`  FAIL  ${m}${fix ? `\n        fix: ${fix}` : ''}`);
  };
  out(`handoff doctor (${version()}) in ${root}`);

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) ok(`Node ${process.versions.node}`);
  else fail(`Node ${process.versions.node} is too old`, 'install Node 20 or newer');

  if (info.isRepo) ok(`git repo, branch ${info.branch} (handoff file .handoff/${slugify(info.branch)}.md)`);
  else if (git(cwd, ['--version'])) warn('not a git repo: handoffs use .handoff/no-git.md and git fields are omitted');
  else warn('git not found: handoffs use .handoff/no-git.md and git fields are omitted');

  const cfgWarnings = [];
  let rawCfg;
  try {
    rawCfg = fs.existsSync(path.join(root, CONFIG_FILE)) ? JSON.parse(stripBom(fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8'))) : undefined;
  } catch (e) {
    cfgWarnings.push(`${CONFIG_FILE} is not valid JSON (${e.message})`);
  }
  const { config, warnings } = validateConfig(rawCfg);
  cfgWarnings.push(...warnings);
  if (cfgWarnings.length) cfgWarnings.forEach((w) => warn(w, `edit ${CONFIG_FILE}; invalid keys fall back to defaults`));
  else ok(rawCfg ? `${CONFIG_FILE} is valid` : `no ${CONFIG_FILE}, using defaults`);

  try {
    fs.mkdirSync(handoffDir(root), { recursive: true });
    const probe = path.join(handoffDir(root), `.doctor-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    ok('.handoff/ is writable');
  } catch (e) {
    fail(`.handoff/ is not writable (${e.code || e.message})`, `check permissions on ${handoffDir(root)}`);
  }

  if (!config.commit) {
    let ignored;
    if (info.isRepo) {
      ignored = git(root, ['check-ignore', '-q', '.handoff/doctor-probe.md']) !== null;
    } else {
      const rootIgnore = fs.existsSync(path.join(root, '.gitignore')) ? fs.readFileSync(path.join(root, '.gitignore'), 'utf8') : '';
      ignored = /^\/?\.handoff\/?\s*$/m.test(rootIgnore) || fs.existsSync(path.join(handoffDir(root), '.gitignore'));
    }
    if (ignored) ok('.handoff/ is ignored by git');
    else fail('.handoff/ is not ignored by git, so handoffs could be committed', 'run handoff init, or add ".handoff/" to .gitignore');
  } else if (info.isRepo && git(root, ['check-ignore', '-q', '.handoff/doctor-probe.md']) !== null) {
    fail('commit mode is on, but git still ignores .handoff/', 'remove the ".handoff/" line from .gitignore');
  } else ok('commit mode: branch handoffs can be committed, auto snapshots stay ignored');

  // Hooks: plugin, or project/user settings.
  const registered = { SessionStart: [], PreCompact: [], SessionEnd: [] };
  let pluginEnabled = false;
  const missingRuntime = [];
  for (const file of settingsCandidates(root, home)) {
    let s;
    try {
      s = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    } catch {
      continue;
    }
    if (s && s.enabledPlugins && typeof s.enabledPlugins === 'object') {
      if (Object.entries(s.enabledPlugins).some(([k, v]) => /^handoff@/.test(k) && v)) pluginEnabled = true;
    }
    for (const event of Object.keys(registered)) {
      for (const g of Array.isArray(s?.hooks?.[event]) ? s.hooks[event] : []) {
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
          if (typeof h?.command !== 'string' || !h.command.includes('handoff')) continue;
          registered[event].push(file);
          const m = /\$\{CLAUDE_PROJECT_DIR\}\/([^"]+\.mjs)/.exec(h.command);
          if (m && !fs.existsSync(path.join(root, m[1]))) missingRuntime.push(m[1]);
        }
      }
    }
  }
  const local = Object.values(registered).some((l) => l.length);
  if (pluginEnabled) ok('handoff plugin is enabled in Claude Code settings');
  if (local) {
    for (const [event, files] of Object.entries(registered)) {
      const shown = files.map((f) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f.replace(home, '~')));
      if (files.length) ok(`${event} hook registered (${[...new Set(shown)].join(', ')})`);
      else fail(`${event} hook missing from settings`, 'run handoff init --claude');
    }
  }
  if (!pluginEnabled && !local) {
    fail(
      'no handoff hooks found for Claude Code',
      'in Claude Code run "/plugin marketplace add aijacob/handoff" then "/plugin install handoff@handoff", or run handoff init --claude',
    );
  }
  if (pluginEnabled && local) warn('both the plugin and project hooks are active, so every hook runs twice', 'remove one: uninstall the plugin or the hooks in .claude/settings.local.json');
  for (const m of [...new Set(missingRuntime)]) fail(`hook script ${m} is missing`, 'run handoff init --claude');

  const slug = info.isRepo ? slugify(info.branch) : NO_GIT_SLUG;
  const { handoff, newer, expired } = resolveHandoff(root, slug, info.isRepo ? info.branch : null, { maxAgeDays: config.maxAgeDays });
  const found = handoff || expired;
  if (found) {
    const days = Math.floor((Date.now() - found.writtenAt) / 86400000);
    const msg = `current handoff: ${path.relative(root, found.path).split(path.sep).join('/')} (${found.kind}, ${days} day(s) old)`;
    if (expired) warn(`${msg}, older than maxAgeDays so it will not be injected`);
    else ok(newer ? `${msg}, injected together with the newer snapshot ${newer.path.split(/[\\/]/).pop()}` : msg);
  } else ok('no handoff for this branch yet');

  out(failures ? `\n${failures} problem(s) found.` : '\nAll checks passed.');
  return failures ? 1 : 0;
}

/** Run the CLI. Returns the exit code. */
export function main(argv, io = {}) {
  const cwd = io.cwd || process.cwd();
  const out = io.out || ((m) => process.stdout.write(m + '\n'));
  const err = io.err || ((m) => process.stderr.write(m + '\n'));
  const parsed = parseArgs(argv);
  if (parsed.error) {
    err(`handoff: ${parsed.error}\n`);
    err(HELP);
    return 2;
  }
  const ctx = { cwd, out, err, env: io.env, home: io.home };
  try {
    switch (parsed.command) {
      case 'help':
        out(HELP);
        return 0;
      case 'version':
        out(version());
        return 0;
      case 'init':
        return cmdInit(parsed.flags, ctx);
      case 'show':
        return cmdShow(parsed.flags, ctx);
      case 'snapshot':
        return cmdSnapshot(parsed.flags, ctx);
      case 'prune':
        return cmdPrune(parsed.flags, ctx);
      case 'doctor':
        return cmdDoctor(parsed.flags, { ...ctx, home: io.home || os.homedir() });
      default:
        err(HELP);
        return 2;
    }
  } catch (e) {
    err(`handoff: ${e.message}`);
    return 1;
  }
}
