#!/usr/bin/env node
// SessionStart: inject this branch's handoff as additional context.
// Any failure, including a failed import, ends as one stderr line and exit 0.
try {
  const { runHook } = await import('../src/hooks.js');
  await runHook('sessionstart');
} catch (err) {
  process.stderr.write(`handoff: sessionstart hook skipped (${err && err.message ? err.message : err})\n`);
  process.exitCode = 0;
}
