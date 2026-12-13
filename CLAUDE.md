<!-- myagent:begin -->
Before working, read the project-root `.agents/AGENTS.md` once per session and follow its instructions. Read it again if it changes.
Resolve relative paths in that configuration against the project-root `.agents/` directory. Other harness entry points reference this same configuration; do not load it repeatedly.
<!-- myagent:end -->

## Agent skills

### Issue tracker

GitHub Issues on `ZynzTehr/torque-line` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical five triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), plus priority and area labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`CONTEXT.md` and `docs/adr/` at the repo root, created lazily as needed). See `docs/agents/domain.md`.
