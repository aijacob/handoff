# Security

## What handoff touches

- It reads the Claude Code session transcript path that Claude Code passes to its hooks, and runs read-only git commands (`rev-parse`, `symbolic-ref`, `status`, `diff --stat`) in your project.
- It writes only inside `.handoff/` in your project. `handoff init` also writes the agent config files it names in its output (`.claude/`, `.agents/`, `.cursor/`, `AGENTS.md`, `.gitignore`, `.handoff.json`).
- It makes no network requests and collects no telemetry.

## Secrets

Snapshots are redacted before they are written, and they never include tool output or file contents. Redaction is pattern based, so it can miss secrets in unusual formats. Add your own with `extraRedactPatterns` in `.handoff.json`. Keep `.handoff/` gitignored (the default) unless you have reviewed what is in it.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"), or email aijacob@oldport.ae. Include steps to reproduce and the version (`handoff --version`). You should get a reply within 7 days.
