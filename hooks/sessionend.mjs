#!/usr/bin/env node
// SessionEnd: save a mechanical snapshot when the session closes or /clear runs. Prints nothing.
// Any failure, including a failed import, ends as one stderr line and exit 0.
try {
  const { runHook } = await import('../src/hooks.js');
  await runHook('sessionend');
} catch (err) {
  process.stderr.write(`handoff: sessionend hook skipped (${err && err.message ? err.message : err})\n`);
  process.exitCode = 0;
}
