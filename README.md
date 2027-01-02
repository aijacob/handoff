<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/header-dark.png">
    <img src="docs/assets/header-light.png" alt="handoff: never lose context again" width="560">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/aijacob/handoff/actions/workflows/ci.yml"><img src="https://github.com/aijacob/handoff/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-5664E8" alt="Apache 2.0 license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-5664E8" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-5664E8" alt="Zero runtime dependencies">
</p>

<p align="center">
  <b>Your agent picks up where it left off.</b><br>
  handoff saves exactly where your coding agent was before <code>/clear</code>, compaction or closing the session,<br>
  and puts it back in front of the agent when the next session starts.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo-dark.png">
    <img src="docs/assets/demo-light.png" alt="Session 1 writes .handoff/feat-login.md and clears. Session 2 starts with the handoff already in context and continues from the next step." width="860">
  </picture>
</p>

## The problem

Long agent sessions end in one of three ways: you run `/clear`, the context fills up and gets compacted, or you close the terminal. Each one throws away the working state: what you were doing, what you already tried, which test was failing, what comes next. The next session starts cold and you spend the first ten minutes re-explaining.

handoff keeps that state in a small Markdown file per git branch and hands it to the next session automatically.

## Install

### Claude Code

```
/plugin marketplace add aijacob/handoff
/plugin install handoff@handoff
```

That's it. You get the hooks plus two commands:

| Command | What it does |
| --- | --- |
| `/handoff:handoff` | The agent writes a full handoff for the current branch. |
| `/handoff:resume` | The agent reads the handoff, checks it against the code, and proposes the next step. |

The hooks run as `node <script>`, so Node 20 or newer needs to be on your PATH.

### Codex, Cursor, OpenCode

```
npx @aijacob/handoff init --codex      # skills in .agents/skills + a block in AGENTS.md
npx @aijacob/handoff init --cursor     # .cursor/rules/handoff.mdc
npx @aijacob/handoff init --opencode   # a block in AGENTS.md
npx @aijacob/handoff init --all        # everything above, plus Claude Code project hooks
```

These agents have no hooks for handoff to use, so their rules tell the agent to read the handoff at the start and write one before finishing. Automatic snapshots and injection are Claude Code only.

<details>
<summary>Claude Code without the plugin</summary>

```
npx @aijacob/handoff init --claude
```

Copies the hook scripts into `.handoff/runtime/`, registers them in `.claude/settings.local.json`, and adds the skills as `/handoff` and `/handoff-resume`. The resume skill gets a different name here so it never replaces Claude Code's built-in `/resume`. Use the plugin or this, not both; `handoff doctor` warns if both are active.

</details>

`init` is safe to run again: the second run changes nothing. Add `--commit` if you want branch handoffs in git so teammates, or you on another machine, get them too.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flow-dark.png">
    <img src="docs/assets/flow-light.png" alt="During a session, /handoff:handoff, PreCompact and SessionEnd write to .handoff/. At the next session start, SessionStart injects this branch's handoff." width="860">
  </picture>
</p>

- **You run `/handoff:handoff`.** The agent writes `.handoff/<branch>.md` in a fixed format: Goal, Status, Done (with how each item was verified), In progress, Next steps, Decisions, Dead ends, Files touched, Commands, Open questions. At most 150 lines, facts only.
- **Before compaction and when a session ends**, two hooks write a mechanical snapshot from the transcript: your last 5 messages, files edited and written, the last 10 shell commands with exit codes, the task list, git status and diff stat. No LLM, well under a second. The newest 5 per branch are kept.
- **When a session starts, resumes, clears or compacts**, a hook injects this branch's handoff: the agent-written file if there is one, otherwise the newest snapshot. If you kept working after writing the handoff, you get both: the latest activity first, then the handoff marked as possibly out of date. Anything older than 14 days is skipped, and the text is capped at 8,000 characters. When it has to cut, it drops Files touched first, then Commands, and never Next steps.
- **`/handoff:resume`** compares the handoff's commit with `HEAD`, lists what changed since, runs the test command if it is quick, then gives you a 5-line summary and proposes the first step.

Branch names map to file names by lowercasing and turning every run of other characters into `-`, so `feat/Auth-v2` becomes `.handoff/feat-auth-v2.md`. Outside a git repo the file is `.handoff/no-git.md` and git details are left out.

The hooks never get in your way. If anything goes wrong inside one, it prints a single line to stderr and exits 0, and your session carries on.

<details>
<summary>What a handoff looks like</summary>

```markdown
# Handoff: feat/login

- Date: 2026-12-11T17:08:00Z
- Branch: feat/login
- Commit: 3f9a2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a
- Dirty: yes

## Goal
Add a login form with email and password validation.

## Status
on track, one failing test

## Done
- Form renders and submits (verified: npm test, 11 of 12 pass)

## In progress
- Empty-email validation (src/Login.tsx, validateEmail)

## Next steps
1. Make validateEmail() return an error for an empty string.
2. Run npm test, then npm run build.

## Decisions
- zod for validation because it is already a dependency

## Dead ends
- Regex-only validation: rejected unicode domains. Do not retry.

## Files touched
- `src/Login.tsx`: form and validation
- `src/api.ts`: login request

## Commands
- `npm test`: unit tests

## Open questions
- Should SSO be in scope?
```

</details>

## CLI

```
handoff init [--claude|--codex|--cursor|--opencode|--all] [--commit]
handoff show [--branch <name>]          print the handoff for this branch
handoff snapshot --transcript <file>    build a snapshot from a transcript .jsonl
handoff prune                           keep only the newest snapshots per branch
handoff doctor                          check hooks, .gitignore and permissions, print fixes
```

Install it with `npm i -g @aijacob/handoff`, or run any command through `npx @aijacob/handoff`.

## Configuration

Optional. Put a `.handoff.json` at the project root. A bad value prints a warning and falls back to its default.

| Key | Default | What it does |
| --- | --- | --- |
| `maxAgeDays` | `14` | Handoffs older than this are not injected. |
| `maxInjectChars` | `8000` | Cap on injected text, from 500 to 10000. Claude Code caps hook context at 10,000. |
| `autoSnapshots` | `true` | Set to `false` to turn off the PreCompact and SessionEnd snapshots. |
| `keepSnapshots` | `5` | Snapshots kept per branch. |
| `commit` | `false` | Lets branch handoffs be committed. `init --commit` sets it. |
| `extraRedactPatterns` | `[]` | More patterns to mask, as regex strings or `{ "name": "...", "pattern": "..." }`. |

```json
{
  "maxAgeDays": 7,
  "extraRedactPatterns": [{ "name": "internal-id", "pattern": "ACME-[0-9]{8}" }]
}
```

## Privacy

- **Nothing leaves your machine.** handoff makes no network requests and has no telemetry. It writes only inside `.handoff/` in your project.
- **Ignored by git by default.** `init` adds `.handoff/` to `.gitignore`, and the hooks drop a `.handoff/.gitignore` the first time they write, so plugin users who never ran `init` are covered too.
- **Secrets are masked** before anything is written, and again before a handoff is injected: AWS keys, GitHub tokens, OpenAI and Anthropic keys, Stripe and Slack tokens, JWTs, private keys, `password=`, `secret=` and `token=` style values, credentials in connection strings, and pasted `.env` blocks. Snapshots never copy tool output or file contents.

Masking works by pattern, so an unusual secret format can get through. Add your own patterns, and read a handoff before you commit it.

## Questions

**Does it replace Claude Code's compaction summary?** No. Compaction still happens as usual. handoff adds a branch-specific note on top, and it survives `/clear` and new sessions, which the summary does not.

**What if I switch branches?** Each branch has its own file. A new session on `main` never sees the handoff from `feat/login`.

**Does it work without git?** Yes. Everything goes into `.handoff/no-git.md`, without commit or diff details.

**Can I see what will be injected?** Run `handoff show`.

## Development

```
npm test
```

No build step and no dependencies. CI runs the suite on Linux, macOS and Windows with Node 20 and 22. See [CONTRIBUTING.md](CONTRIBUTING.md), and [docs/REFERENCES.md](docs/REFERENCES.md) for the Claude Code documentation each config file was checked against.

## License

[Apache 2.0](LICENSE) © Athul Iyju Jacob

**Using handoff in your own project?** If you share it or something built on it, keep the [NOTICE](https://github.com/aijacob/handoff/blob/main/NOTICE) file with it, as the license asks. A visible credit is optional and always welcome:

```md
[![Made with handoff](https://img.shields.io/badge/made_with-handoff-5664E8)](https://github.com/aijacob/handoff)
```
