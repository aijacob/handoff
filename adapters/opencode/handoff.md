# Session handoff (handoff)

OpenCode reads `AGENTS.md` from the project root, so `handoff init --opencode` adds the handoff block there (between `<!-- handoff:start -->` and `<!-- handoff:end -->`). If you keep instructions elsewhere instead, point OpenCode at this file in `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "instructions": ["node_modules/@aijacob/handoff/adapters/AGENTS.md"]
}
```

The rules are the same as in `adapters/AGENTS.md`: read `.handoff/<branch-slug>.md` at the start of a session and verify it against the code, write it before the session ends.
