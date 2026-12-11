import fs from 'node:fs';
import path from 'node:path';

/** Transcripts can grow to hundreds of MB. Hooks only need the recent past. */
export const DEFAULT_TAIL_BYTES = 8 * 1024 * 1024;

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit']);
const WRITE_TOOLS = new Set(['Write']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/**
 * Read the last `maxBytes` of a file and drop the partial first line.
 * Missing or unreadable files give an empty string.
 */
export function readTail(file, maxBytes = DEFAULT_TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl === -1 ? '' : text.slice(nl + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
};

/**
 * Strip harness noise from user text: system reminders, IDE context, command wrappers.
 * A slash command keeps its name and arguments ("/review src/api.ts"), since that is what the user typed.
 */
export function cleanUserText(text) {
  if (typeof text !== 'string') return '';
  const t = text
    .replace(/\r\n/g, '\n')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(ide_[a-z_]+)>[\s\S]*?<\/\1>/g, '')
    .replace(/<(local-command-stdout|local-command-stderr|local-command-caveat|command-message)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-args>([\s\S]*?)<\/command-args>)?/g, (m, name, args) =>
      [name.trim(), (args || '').trim()].filter(Boolean).join(' '),
    )
    .replace(/<command-args>[\s\S]*?<\/command-args>/g, '')
    .trim();
  if (/^<[a-z_-]+>[\s\S]*<\/[a-z_-]+>$/.test(t)) return '';
  if (/^\[Request interrupted by user[^\]]*\]$/.test(t)) return '';
  return t;
}

export function trimTo(text, max) {
  const one = String(text).replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/**
 * Make a path relative to the project root, with forward slashes, on any OS.
 * Handles Windows paths even when running on Linux (and the reverse).
 */
export function toRelative(filePath, root) {
  if (typeof filePath !== 'string' || !filePath) return filePath;
  const win = /^[A-Za-z]:[\\/]/.test(filePath) || /^\\\\/.test(filePath) || (root && /^[A-Za-z]:[\\/]/.test(root));
  const p = win ? path.win32 : path.posix;
  if (root && p.isAbsolute(filePath)) {
    const rel = p.relative(root, filePath);
    const outside = rel.startsWith('..') || p.isAbsolute(rel);
    if (rel && !outside) return rel.split(p.sep).join('/');
  }
  return win ? filePath.replace(/\\/g, '/') : filePath;
}

/**
 * Parse a transcript (path or raw JSONL text). Never throws.
 * Returns user messages, touched files, shell commands, task state and parse stats.
 */
export function parseTranscript(input, { root = null, isText = false, maxBytes = DEFAULT_TAIL_BYTES } = {}) {
  const text = isText ? String(input ?? '') : readTail(input, maxBytes);
  const result = {
    userMessages: [],
    files: [],
    commands: [],
    tasks: [],
    cwd: null,
    gitBranch: null,
    stats: { lines: 0, records: 0, corrupted: 0 },
  };
  if (!text) return result;

  const files = new Map();
  const commands = [];
  const commandById = new Map();
  let todoList = null;
  const tasks = new Map();
  const pendingTaskCreates = new Map();
  let taskOrder = 0;

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    result.stats.lines++;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      result.stats.corrupted++;
      continue;
    }
    if (!rec || typeof rec !== 'object') {
      result.stats.corrupted++;
      continue;
    }
    result.stats.records++;
    if (typeof rec.cwd === 'string') result.cwd = rec.cwd;
    if (typeof rec.gitBranch === 'string' && rec.gitBranch) result.gitBranch = rec.gitBranch;
    if (rec.isSidechain) continue; // subagent traffic is not the main thread
    const msg = rec.message;
    if (!msg || typeof msg !== 'object') continue;
    const content = msg.content;
    const base = root || result.cwd;

    if (rec.type === 'user' && msg.role === 'user') {
      // Compaction summaries are written by the model, not typed by the user.
      if (!rec.isMeta && !rec.isCompactSummary) {
        const t = cleanUserText(textOf(content));
        if (t) result.userMessages.push(t);
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || b.type !== 'tool_result') continue;
          const id = b.tool_use_id;
          const resultText = textOf(b.content);
          const cmd = commandById.get(id);
          if (cmd) {
            const m = /^\s*Exit code:?\s*(-?\d+)/i.exec(resultText);
            if (b.is_error === true) {
              cmd.exitCode = m ? Number(m[1]) : null;
              cmd.status = 'failed';
            } else {
              cmd.exitCode = m ? Number(m[1]) : 0;
              cmd.status = cmd.exitCode === 0 ? 'ok' : 'failed';
            }
          }
          const create = pendingTaskCreates.get(id);
          if (create) {
            const m = /Task #?(\w+)/.exec(resultText);
            if (m && b.is_error !== true) {
              create.id = m[1];
              tasks.set(m[1], create);
            }
            pendingTaskCreates.delete(id);
          }
        }
      }
      continue;
    }

    if (rec.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (!b || b.type !== 'tool_use' || typeof b.name !== 'string') continue;
        const inp = b.input && typeof b.input === 'object' ? b.input : {};
        if (EDIT_TOOLS.has(b.name) || WRITE_TOOLS.has(b.name)) {
          const fp = inp.file_path || inp.notebook_path || inp.path;
          if (typeof fp === 'string' && fp) {
            const key = toRelative(fp, base);
            const entry = files.get(key) || { path: key, edits: 0, writes: 0 };
            if (WRITE_TOOLS.has(b.name)) entry.writes++;
            else entry.edits++;
            files.delete(key); // re-insert so iteration order is "most recent last"
            files.set(key, entry);
          }
        } else if (SHELL_TOOLS.has(b.name) && typeof inp.command === 'string') {
          const cmd = { command: inp.command, status: 'pending', exitCode: null };
          commands.push(cmd);
          if (b.id) commandById.set(b.id, cmd);
        } else if (b.name === 'TodoWrite' && Array.isArray(inp.todos)) {
          todoList = inp.todos
            .filter((t) => t && (t.content || t.subject))
            .map((t) => ({ text: String(t.content || t.subject), status: String(t.status || 'pending') }));
        } else if (b.name === 'TaskCreate' && (inp.subject || inp.description)) {
          const task = { id: null, text: String(inp.subject || inp.description), status: 'pending', order: taskOrder++ };
          if (b.id) pendingTaskCreates.set(b.id, task);
        } else if (b.name === 'TaskUpdate' && inp.taskId !== undefined) {
          const t = tasks.get(String(inp.taskId));
          if (t) {
            if (inp.status === 'deleted') tasks.delete(String(inp.taskId));
            else {
              if (typeof inp.status === 'string') t.status = inp.status;
              if (typeof inp.subject === 'string') t.text = inp.subject;
            }
          }
        }
      }
    }
  }

  result.files = [...files.values()];
  result.commands = commands;
  const taskList = [...tasks.values()].sort((a, b) => a.order - b.order).map(({ text, status }) => ({ text, status }));
  result.tasks = taskList.length ? taskList : todoList || [];
  return result;
}
