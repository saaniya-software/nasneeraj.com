# Agent Instructions — Saaniya AI Work Routing

Follow the Saaniya AI work-routing protocol in `.cursor/rules/ai-work-routing.mdc` for every task in this repository.

Key rules:
- **Hard rules:** No fintech and no HIPAA services on any system (including AWS). One owner per task. GitHub PRs are the only code handoff. Never print or commit secrets.
- **Levels:** L0 (chat), L1 (1-file fix), L2 (2–5 file feature), L3 (multi-file/schema), L4 (new product scaffold). L2+ requires a 1-page spec in `docs/specs/<task-id>-<topic>.md` first.
- **Coding fallback order:** 1. Cursor Pro+ → 2. Muse (L1–L3) → 3. `bedrock-ask` (Qwen3 Coder / Devstral, L0–L2) → 4. Claude on Bedrock (L2–L3, Activate credit, toggle ON then OFF) → 5. Kiro seat (on demand).
- **PR body:** Always link the spec, state the task level, owner system, and any fallback used and why.
