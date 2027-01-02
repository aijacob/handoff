---
name: resume
description: Pick up from the last handoff for the current branch. Reads .handoff/<branch>.md (or the newest auto snapshot), verifies it against the code (commit, changed files, tests), then gives a 5-line summary and proposes the first next step. Use when the user says resume, continue, pick up where we left off, or what was I doing.
---

# Resume from a handoff

Do not trust the handoff until you have checked it against the code.

## 1. Find the handoff

1. Get the branch: `git symbolic-ref --short HEAD` (detached HEAD: `detached-` + `git rev-parse --short HEAD`; not a git repo: `no-git`).
2. Slug it: lowercase, every run of characters other than a-z and 0-9 becomes `-`, trim `-` from both ends, max 60 characters.
3. Read `.handoff/<slug>.md` at the project root. If it does not exist, look for another `.handoff/*.md` whose `Branch:` line names the current branch exactly. Failing that, read the newest file in `.handoff/auto/` whose name is `<slug>-<timestamp>.md`.
4. If you found a written handoff, also check `.handoff/auto/` for a `<slug>-<timestamp>.md` more than 15 minutes newer. If there is one, work continued after the handoff: read it too, trust it for what happened last, and treat the handoff's next steps as possibly already done.
5. If nothing exists, say there is no handoff for this branch, list any other files in `.handoff/` (they belong to other branches), and stop.

## 2. Verify before acting

- **Age**: compare the `Date:` line to now. If it is older than 14 days (or the `maxAgeDays` set in `.handoff.json`), say so clearly before anything else.
- **Branch**: if the `Branch:` line does not match the current branch, say so clearly.
- **Commit**: compare the `Commit:` line to `git rev-parse HEAD`. If they differ, run `git log --oneline <sha>..HEAD` and `git diff --stat <sha>` and note what changed since the handoff.
- **Working tree**: run `git status --porcelain` and compare with the `Dirty:` line.
- **Tests**: if the Commands section lists a test command that is quick (unit tests, a type check, a lint, roughly under a minute), run it and report pass or fail. Skip slow suites, builds and anything that deploys, migrates or touches external services, and say you skipped it.
- Treat lines marked `(unverified)` as claims, not facts.

## 3. Report

Give the user exactly 5 lines:

1. Goal: from the handoff.
2. Status: from the handoff, plus what your checks found (on track, drifted, tests failing).
3. Changed since: commits or files changed since the handoff, or "nothing".
4. Watch out: the most important dead end or decision.
5. Next: the first next step, adjusted for anything your checks found.

Then propose doing that first step and wait for the user to agree unless they already asked you to continue.
