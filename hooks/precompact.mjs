#!/usr/bin/env node
// PreCompact: save a mechanical snapshot before the context is compacted. Prints nothing.
// Any failure, including a failed import, ends as one stderr line and exit 0.
try {
  const { runHook } = await import('../src/hooks.js');
  await runHook('precompact');
} catch (err) {
  process.stderr.write(`handoff: precompact hook skipped (${err && err.message ? err.message : err})\n`);
  process.exitCode = 0;
}
