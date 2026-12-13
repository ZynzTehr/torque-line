# Domain docs

How the engineering skills consume this repo's domain documentation when exploring the codebase.

## Layout

Single-context repo (`CONTEXT.md` and `docs/adr/` at the repo root).

## Before exploring, read these

- **`CONTEXT.md`** at the repo root, if present.
- **`docs/adr/`**: read ADRs that touch the area you are about to work in.

If either does not exist yet, proceed silently. Do not flag their absence or suggest creating them upfront. The `/domain-modeling` skill creates them lazily when domain terms or architectural decisions are settled.

## Use the glossary's vocabulary

When writing an issue title, refactor proposal, hypothesis, or test name, use the term defined in `CONTEXT.md` instead of drifting to synonyms.

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding it:

> _Contradicts ADR-0007 (...), but worth reopening because..._
