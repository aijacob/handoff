# References

Every config file in this repo was written against these pages, read on 2026-12-11. If Claude Code changes a schema, update the code and this file together.

## Claude Code

| Topic | URL | What we took from it |
| --- | --- | --- |
| Hooks reference | https://code.claude.com/docs/en/hooks.md | Common stdin fields (`session_id`, `transcript_path`, `cwd`, `hook_event_name`). SessionStart `source` values: `startup`, `resume`, `clear`, `compact`, `fork`. Plain stdout or `hookSpecificOutput.additionalContext` is added to context; each `additionalContext` is capped at 10,000 characters. PreCompact matchers `manual` and `auto`, input `trigger` and `custom_instructions`; exit 2 blocks compaction and stdout on exit 0 becomes instructions for the summary (so our PreCompact hook prints nothing). SessionEnd `reason` values `clear`, `resume`, `logout`, `prompt_input_exit`, `other`, with a 1.5 second default budget that plugin timeouts do not raise. `timeout` is in seconds. Exit codes other than 0 and 2 are non-blocking. |
| Plugin manifest reference | https://code.claude.com/docs/en/plugins/manifest-reference.md | `.claude-plugin/plugin.json` fields (`name` is the only required key; `author` is an object with required `name`). Default layout: `skills/<name>/SKILL.md`, `hooks/hooks.json` (wrapped in a top-level `"hooks"` key). `${CLAUDE_PLUGIN_ROOT}` resolves anywhere in a hook `command`; quote it in shell form. A top-level `bin/` directory is put on the Bash PATH, and claude.ai and Cowork do not install a plugin that has one, so our CLI lives in `cli/`. |
| Marketplace reference | https://code.claude.com/docs/en/plugins/marketplace-reference.md | `.claude-plugin/marketplace.json` requires `name`, `owner` (object with `name`) and `plugins`; each entry requires `name` and `source`. A relative source must start with `./`; `"./"` means the marketplace root. |
| Skills | https://code.claude.com/docs/en/skills.md | SKILL.md frontmatter. Plugin skills are invoked as `/<plugin>:<skill>`, so ours are `/handoff:handoff` and `/handoff:resume` and do not replace the built-in `/resume`. A project or personal skill named `resume` would replace the built-in, so the non-plugin installs name it `handoff-resume`. Outside Claude Code only `name`, `description`, `license`, `compatibility`, `metadata` and `allowed-tools` are accepted, so our frontmatter sticks to `name` and `description`. |
| Docs index | https://code.claude.com/docs/llms.txt | Page discovery. |

## Transcript format

There is no public schema for the session transcript. We inspected a real `~/.claude/projects/<project>/<session>.jsonl` on 2026-12-11 (structure only, no content) and found:

- One JSON object per line. Record `type` values include `user`, `assistant`, `attachment`, `system`, `queue-operation`, `last-prompt` and others we ignore.
- `user` and `assistant` records carry `message.role` and `message.content`, which is a string or an array of blocks. Block types seen: `text`, `thinking`, `tool_use` (`id`, `name`, `input`), `tool_result` (`tool_use_id`, `content` as a string or an array of `text` blocks, `is_error` true, false or absent).
- Records also carry `cwd`, `gitBranch`, `isSidechain`, `isMeta`, `timestamp`.
- `Bash` results have no exit code field. `toolUseResult` is `{stdout, stderr, interrupted, isImage, noOutputExpected}` on success and a plain string on failure, and the failing `tool_result` has `is_error: true`. We take the exit code from a leading `Exit code N` in the result text when present.
- `TaskCreate` input is `{subject, description, activeForm}` and its result text contains `Task #N`; `TaskUpdate` input is `{taskId, status}`. `TodoWrite` input `{todos: [{content, status}]}` is also handled.

The parser tolerates every other shape by skipping it.

## Other agents

| Agent | URL | What we took from it |
| --- | --- | --- |
| Codex | https://learn.chatgpt.com/docs/build-skills.md | Skills are discovered from `.agents/skills/` up to the repo root; `name` and `description` are required. |
| Codex | https://developers.openai.com/codex/concepts/customization | Codex reads `AGENTS.md` for project guidance. |
| Cursor | https://docs.grok.com/build/agents-window/rules (cursor.com/docs/rules redirects here) | Project rules are `.mdc` files under `.cursor/rules/` with `description`, `globs`, `alwaysApply` frontmatter. `AGENTS.md` is also read. |
| OpenCode | https://opencode.ai/docs/rules/ | Reads `AGENTS.md` from the workspace up toward home, falling back to `CLAUDE.md`. |

## npm

`npm view handoff` returned an existing, unrelated package (`handoff@1.3.2`). `@aijacob/handoff` returned 404 (free), so the package is `@aijacob/handoff` with the bin name `handoff`.
