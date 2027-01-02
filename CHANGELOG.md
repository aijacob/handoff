# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2027-01-02

### Fixed

- A handoff that was written, then followed by more work, no longer hides that work from the next session. The newest snapshot is now loaded first, followed by the handoff marked as possibly out of date.
- A written handoff older than `maxAgeDays` no longer stops a recent snapshot from being loaded.
- `handoff show` and `handoff doctor` follow the same rules as the session start hook.

### Changed

- The license is now Apache 2.0 instead of MIT, with a NOTICE file that credits Athul Iyju Jacob. Versions already released stay under MIT.

## [0.1.0] - 2026-12-11

### Added

- Claude Code plugin with PreCompact, SessionEnd and SessionStart hooks.
- `/handoff:handoff` skill that writes `.handoff/<branch>.md` in a fixed 11-part format.
- `/handoff:resume` skill that verifies a handoff against the code before continuing.
- Mechanical auto snapshots from the session transcript: recent user messages, files edited and written, last 10 shell commands with exit status, task list, git status and diff stat. Newest 5 kept per branch.
- SessionStart injection with an age limit (14 days), an 8,000 character cap and priority truncation that never cuts Next steps.
- Secret redaction for common provider tokens, private keys, JWTs, credential assignments, connection strings and dotenv blocks, plus custom patterns. Snapshots are redacted item by item before trimming, and handoffs are redacted again before injection.
- An agent-written handoff with an unexpected file name is still found through its `Branch:` line.
- `.handoff.json` config with validation.
- CLI: `init` (Claude Code, Codex, Cursor, OpenCode), `show`, `snapshot`, `prune`, `doctor`.
