# Contributing

Thanks for helping. A few rules keep handoff small and safe to run inside other people's sessions.

## Ground rules

- **Zero runtime dependencies.** Node's standard library only. Dev tooling is fine if it stays out of `dependencies`.
- **Node 20+, ESM, plain JavaScript.** No build step.
- **Cross-platform.** Code must work on Windows, macOS and Linux. No bash scripts; hooks run as `node <path>`. Handle CRLF and Windows paths (`path.win32` in tests).
- **Hooks never break a session.** Any error ends as one stderr line and exit 0. Each hook must finish in under a second. The PreCompact hook must print nothing on stdout, because Claude Code turns that stdout into compaction instructions.
- **Check the docs, not memory.** If you change a hook, plugin or skill file, read the current page first and update [docs/REFERENCES.md](docs/REFERENCES.md).

## Workflow

```
npm test                      # node:test, no install needed
node scripts/make-fixtures.mjs  # regenerate test/fixtures after changing the generator
```

To try the hooks by hand, pipe the sample input in:

```
node hooks/sessionstart.mjs < test/fixtures/sessionstart-input.json
node hooks/precompact.mjs < test/fixtures/precompact-input.json
```

To try the plugin in Claude Code without installing it, start Claude Code with `--plugin-dir /path/to/handoff`.

## Artwork

The README images in `docs/assets/` are rendered from the HTML in `docs/assets/src/`. After editing them, run `python3 scripts/render_assets.py` (needs Python Playwright with Chromium, and the Archivo Black, DM Sans and Anonymous Pro fonts). `docs/assets/social.png` is the image to upload under the repository's Settings, Social preview.

## Redaction changes

Every new pattern needs at least one positive and one negative case in `test/redact.test.js`. Build provider-format test values from pieces at runtime (see the `j()` helper) so the repo never contains a literal that looks like a real token.

## Pull requests

Keep them focused, describe what you verified, and add a line to `CHANGELOG.md` under an `Unreleased` heading.
