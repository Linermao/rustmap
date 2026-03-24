# Experiments Log

This file records each conversation round as a compact engineering log.

## Recording Template

```md
## Epoch N - YYYY-MM-DD HH:MM TZ
Question:
- ...

Answer Summary:
- ...

Operations:
- ...
```

## Epoch 1 - 2026-03-24 14:57 CST
Question:
- Should RustMap keep a backend GraphQL server, and how should the workflow and collaboration model be structured before implementation starts?

Answer Summary:
- No backend server in the current phase.
- Use `cargo-rustmap` to generate a JSON artifact, then upload it locally in the web frontend for visualization.
- Adopt phase gates: discuss and confirm scope/contract/acceptance before coding each phase.
- Keep reusable subagent templates as standalone files.

Operations:
- Rewrote `AGENTS.md` to remove backend GraphQL as the active path and define the JSON-artifact architecture.
- Added phase-gate collaboration rules and technical baseline (Rust 2024, rust-analyzer crates, React Flow + d3-force, `nix develop`).
- Added five subagent templates under `agents/`.
- Replaced `experiments.md` with Epoch-based recording format and initialized Epoch 1.

## Epoch 2 - 2026-03-24 15:21 CST
Question:
- What preparation decisions should be finalized before parser and frontend implementation starts?

Answer Summary:
- Lock parser boundary to workspace members only, with fail-fast behavior.
- Do not parse dependency source code, but include dependency metadata (`name + version`).
- Keep CLI minimal (`cargo rustmap [path] [--output]`) with default output at `./output/rustmap.json`.
- Keep frontend scope to local upload, strict validation, and basic interactions (selection, highlight, filtering).
- Use hand-drawn sketches and reference screenshots as primary design input.

Operations:
- Updated `AGENTS.md` with Phase 0 locked decisions, CLI/output contract, and command baseline.
- Added `output/` ignore rule to root `.gitignore`.
- Added parser preparation contract document at `artifacts/parser/PHASE0_PREP.md`.
- Added web preparation contract document at `artifacts/web/PHASE0_PREP.md`.
- Added fixture workspace at `examples/workspace_demo` for parser/frontend regression usage.

## Epoch 3 - 2026-03-24 15:26 CST
Question:
- How should milestone commits be managed across phases?

Answer Summary:
- Use one commit per milestone phase with concise standardized message format.
- Ask for explicit user approval every time before running `git commit`.
- Keep commit message compact and structured for consistent history.

Operations:
- Updated `AGENTS.md` with a milestone commit policy and commit-message template.
- Added explicit gate that commit action requires per-commit user confirmation.
- Recorded this workflow decision in `experiments.md`.
