---
name: handoff
description: Write a handoff file that records exactly where this session is (goal, status, done, in progress, next steps, decisions, dead ends, files, commands, open questions) so the next session can pick up without rereading history. Use when the user says handoff, save progress, wrap up, before /clear or /compact, or before ending a long session.
---

# Write a handoff

Write `.handoff/<branch-slug>.md` at the project root. The next session reads this file instead of the conversation, so it must stand on its own.

## 1. Collect the facts

Run these from the project root. If the folder is not a git repo, skip them, use `no-git` as the branch and leave Commit and Dirty out of the header.

```
git rev-parse --show-toplevel      project root
git symbolic-ref --short HEAD      branch (detached HEAD: "detached-" + git rev-parse --short HEAD)
git rev-parse HEAD                 commit
git status --porcelain             any output means the working tree is dirty
git diff --stat HEAD               what changed
```

Branch slug: lowercase the branch name, replace every run of characters other than a-z and 0-9 with `-`, trim `-` from both ends, cut to 60 characters. `feat/Auth-v2` becomes `feat-auth-v2`, `main` stays `main`. If the handoff CLI is installed, `handoff show` prints the exact path it looks for. The hooks also recognise the file by its `Branch:` line, so write that line exactly as git prints the branch name.

## 2. Write the file

Use exactly this structure. Keep every section, write `- none` when a section is empty, and stay under 150 lines in total.

```
# Handoff: <branch>

- Date: <ISO 8601 UTC, e.g. 2026-12-11T17:12:00Z>
- Branch: <branch, exactly as git prints it>
- Commit: <full SHA>
- Dirty: <yes|no>

## Goal
<1 to 3 lines: the user's actual objective, in their words>

## Status
<one line: on track | blocked | done, plus a few words why>

## Done
- <item> (verified: <how, e.g. "npm test passes", "opened /login in the browser">)

## In progress
- <what is half finished> (<file>, <function or area>)

## Next steps
1. <concrete action someone can take without rereading history>
2. ...

## Decisions
- <what was chosen> because <why>, so the next session does not relitigate it

## Dead ends
- <what was tried>: <why it failed>. Do not retry.

## Files touched
- `<path>`: <one-line purpose>

## Commands
- `<exact command>`: <what it does: build, test, run>

## Open questions
- <question for the user>
```

## 3. Rules

- Facts only. No padding, no praise, no summary of the conversation itself.
- Never write secrets: no keys, tokens, passwords, connection strings or `.env` values. Refer to them by name ("the Stripe key in .env").
- Anything you did not check yourself gets `(unverified)` at the end of the line.
- Next steps are ordered and specific: file, function, command. "Continue the refactor" is not a next step.
- Overwrite the previous handoff for this branch. It is a snapshot of now, not a log.
- If git would not ignore the file (no `.handoff/` line in `.gitignore`, no `.handoff/.gitignore`) and `.handoff.json` does not set `"commit": true`, create `.handoff/.gitignore` containing `*`.

## 4. Finish

Tell the user the file path and the first next step in two lines. Do not paste the whole file back.
