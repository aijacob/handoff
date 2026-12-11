<!-- handoff:start -->
## Session handoff (handoff)

This project keeps a handoff file per git branch in `.handoff/`, so work survives a cleared or new session.

- **At the start of a session**: if `.handoff/<branch-slug>.md` exists (or, failing that, the newest `.handoff/auto/<branch-slug>-*.md`), read it. Verify it before acting: compare its `Commit:` with `git rev-parse HEAD`, check `git diff --stat <commit>`, and say clearly if it is older than 14 days or names a different branch. Then summarise it in 5 lines and propose the first next step.
- **Before the session ends, or when asked for a handoff**: overwrite `.handoff/<branch-slug>.md` with these sections, under 150 lines: a header (Date, Branch exactly as git prints it, Commit, Dirty yes/no), then `## Goal`, `## Status`, `## Done` (with how each item was verified), `## In progress`, `## Next steps` (ordered, concrete), `## Decisions`, `## Dead ends`, `## Files touched`, `## Commands`, `## Open questions`. Facts only, no secrets, mark anything you did not check as `(unverified)`.
- **Branch slug**: lowercase the branch name, replace every run of characters other than a-z and 0-9 with `-`, trim `-` from the ends, max 60 characters. Use `no-git` outside a git repo.
<!-- handoff:end -->
