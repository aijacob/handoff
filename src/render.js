import { trimTo } from './transcript.js';
import { redact } from './redact.js';

/**
 * Order in which sections are cut when the injected text is over budget.
 * "Next steps" and the header are never cut.
 */
export const TRUNCATION_ORDER = [
  'Files touched',
  'Commands',
  'Diff stat',
  'Git status',
  'Dead ends',
  'Decisions',
  'Done',
  'Recent user messages',
  'Tasks',
  'Open questions',
  'In progress',
  'Status',
  'Goal',
];

export const PROTECTED_SECTIONS = new Set(['next steps']);

const fence = (text) => '```\n' + text.replace(/```/g, "'''") + '\n```';

/** Build the mechanical snapshot written by the PreCompact and SessionEnd hooks. */
export function renderAutoSnapshot({ parsed, git, now = new Date(), reason = 'before compaction', redactOpts = {} }) {
  const branch = git?.branch || parsed.gitBranch || null;
  // Redact each item before trimming it: a key cut off at the length limit would no longer match its pattern.
  const safe = (text, max) => trimTo(redact(String(text), redactOpts), max);
  const lines = [];
  lines.push(`# Handoff (auto snapshot): ${branch || 'no git'}`);
  lines.push('');
  lines.push(`- Date: ${now.toISOString()}`);
  if (branch) lines.push(`- Branch: ${branch}`);
  if (git?.sha) lines.push(`- Commit: ${git.sha}`);
  if (git?.dirty !== null && git?.dirty !== undefined) lines.push(`- Dirty: ${git.dirty ? 'yes' : 'no'}`);
  lines.push(`- Source: auto snapshot, ${reason}. Built from the transcript without an LLM; ask the agent for a handoff for a fuller one.`);
  lines.push('');

  const users = parsed.userMessages.slice(-5);
  lines.push('## Recent user messages');
  if (users.length) users.forEach((m, i) => lines.push(`${i + 1}. ${safe(m, 300)}`));
  else lines.push('- none found');
  lines.push('');

  lines.push('## Tasks');
  if (parsed.tasks.length) {
    for (const t of parsed.tasks.slice(0, 40)) {
      const box = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]';
      lines.push(`- ${box} ${safe(t.text, 200)} (${t.status})`);
    }
  } else lines.push('- none recorded');
  lines.push('');

  lines.push('## Files touched');
  if (parsed.files.length) {
    for (const f of parsed.files.slice(-60)) {
      const parts = [];
      if (f.edits) parts.push(`${f.edits} edit${f.edits === 1 ? '' : 's'}`);
      if (f.writes) parts.push(`${f.writes} write${f.writes === 1 ? '' : 's'}`);
      lines.push(`- \`${safe(f.path, 240).replace(/`/g, "'")}\` (${parts.join(', ')})`);
    }
  } else lines.push('- none');
  lines.push('');

  lines.push('## Commands');
  const cmds = parsed.commands.slice(-10);
  if (cmds.length) {
    for (const c of cmds) {
      const status =
        c.status === 'ok' ? 'exit 0' : c.status === 'failed' ? (c.exitCode !== null ? `exit ${c.exitCode}` : 'failed') : 'no result';
      lines.push(`- \`${safe(c.command, 200).replace(/`/g, "'")}\` (${status})`);
    }
  } else lines.push('- none');
  lines.push('');

  if (git?.isRepo) {
    lines.push('## Git status');
    lines.push(git.status ? fence(capLines(git.status, 40)) : '- clean');
    lines.push('');
    lines.push('## Diff stat');
    lines.push(git.diffStat ? fence(capLines(git.diffStat, 40)) : '- no changes against HEAD');
    lines.push('');
  }

  return redact(lines.join('\n').trimEnd() + '\n', redactOpts);
}

function capLines(text, max) {
  const all = text.split('\n');
  if (all.length <= max) return text;
  return [...all.slice(0, max), `... ${all.length - max} more lines`].join('\n');
}

/** Split markdown into a preamble plus "## " sections. */
export function splitSections(markdown) {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const preamble = [];
  const sections = [];
  let current = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      current = { title: m[1].trim(), heading: line, body: [] };
      sections.push(current);
    } else if (current) current.body.push(line);
    else preamble.push(line);
  }
  return { preamble, sections };
}

export function joinSections({ preamble, sections }) {
  const parts = [preamble.join('\n')];
  for (const s of sections) parts.push([s.heading, ...s.body].join('\n'));
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const norm = (t) => t.toLowerCase().replace(/[^a-z ]/g, '').trim();

/**
 * Fit markdown into maxChars by cutting low-priority sections first.
 * Lines are removed from the end of a section, leaving a marker, before moving on to the next.
 * Next steps and the header are never cut, even if the result is still over budget.
 */
export function truncateSections(markdown, maxChars) {
  const doc = splitSections(markdown);
  let text = joinSections(doc);
  if (text.length <= maxChars) return { text, truncated: [] };
  const truncated = [];
  const known = TRUNCATION_ORDER.map(norm);
  const byName = (name) => doc.sections.filter((s) => norm(s.title) === name);
  // Files touched, then Commands, then sections we do not recognise, then the rest in priority order.
  const unknown = doc.sections.filter((s) => !known.includes(norm(s.title)) && !PROTECTED_SECTIONS.has(norm(s.title)));
  const cutOrder = [...known.slice(0, 2).flatMap(byName), ...unknown, ...known.slice(2).flatMap(byName)];

  for (const section of cutOrder) {
    if (text.length <= maxChars) break;
    const content = section.body.filter((l) => l.trim() !== '');
    const original = content.length;
    let removed = 0;
    while (content.length > 0 && text.length > maxChars) {
      // Drop enough lines to cover the overage plus the marker, then re-measure once.
      const over = text.length - maxChars;
      let freed = 0;
      while (content.length > 0 && freed < over + 60) {
        freed += content.pop().length + 1;
        removed++;
      }
      section.body = [...balanceFence(content), `_[truncated: ${removed} of ${original} lines omitted]_`, ''];
      text = joinSections(doc);
    }
    if (removed > 0) truncated.push(section.title);
  }
  return { text, truncated };
}

/** If cutting lines left an unclosed code fence, close it. */
function balanceFence(lines) {
  const opens = lines.filter((l) => /^\s*```/.test(l)).length;
  return opens % 2 === 1 ? [...lines, '```'] : [...lines];
}

export function relativeTime(then, now = new Date()) {
  const ms = Math.max(0, now - then);
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function injectionHeader(branch, writtenAt, now = new Date()) {
  return `Previous session handoff for branch ${branch}, written ${relativeTime(writtenAt, now)}. Verify against the current code before acting on it.`;
}

/** Header + body, cut to maxChars overall (the header counts toward the cap). */
export function buildInjection({ branch, writtenAt, content, now = new Date(), maxChars = 8000, notes = [] }) {
  const head = [injectionHeader(branch, writtenAt, now), ...notes].join('\n');
  const budget = Math.max(200, maxChars - head.length - 2);
  const { text, truncated } = truncateSections(content, budget);
  return { text: `${head}\n\n${text}`.trimEnd(), truncated };
}

/** Snapshot text without the lines that only make sense when it stands alone. */
function snapshotBody(content) {
  const doc = splitSections(content);
  doc.preamble = doc.preamble.filter((l) => !/^#\s/.test(l) && !/^- (Date|Branch|Source):/.test(l));
  return joinSections(doc);
}

/**
 * Work continued after the handoff was written: show the latest activity first, then the handoff
 * marked as possibly out of date, so finished steps are not repeated and its decisions are not lost.
 * The two parts are cut separately, because they share section names.
 */
export function buildCombinedInjection({ branch, handoff, snapshot, now = new Date(), maxChars = 8000, notes = [] }) {
  const head = injectionHeader(branch, snapshot.writtenAt, now);
  const latestTitle = [
    `# Latest activity (auto snapshot, ${relativeTime(snapshot.writtenAt, now)})`,
    'Work continued after the last written handoff. This is what happened most recently.',
  ].join('\n');
  const earlierTitle = [
    `# Earlier handoff (written ${relativeTime(handoff.writtenAt, now)}, may be out of date)`,
    'Some of these next steps may already be done. Check them against the latest activity and the code first. Decisions and dead ends are still useful.',
    ...notes,
  ].join('\n');
  const assemble = (a, b) => `${head}\n\n${latestTitle}\n\n${a.text.trim()}\n\n${earlierTitle}\n\n${b.text.trim()}`;

  const body = snapshotBody(snapshot.content);
  const budget = Math.max(400, maxChars - assemble({ text: '' }, { text: '' }).length);
  const full = truncateSections(handoff.content, Infinity).text.length;
  // The snapshot gets at least half the room, or whatever the handoff leaves free.
  let latest = truncateSections(body, Math.max(Math.floor(budget / 2), budget - full));
  const earlier = truncateSections(handoff.content, budget - latest.text.length);
  let text = assemble(latest, earlier);
  if (text.length > maxChars) {
    // Next steps are never cut, so a long list takes its room from the snapshot.
    latest = truncateSections(body, Math.max(200, budget - earlier.text.length));
    text = assemble(latest, earlier);
  }
  return { text, truncated: [...latest.truncated, ...earlier.truncated] };
}
