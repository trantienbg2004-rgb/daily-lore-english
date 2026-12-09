# SAGA AI Exchange — protocol v1

Purpose: exchange tasks, approved public source references, candidate content and sanitized final handovers between ChatGPT and Antigravity without manual file transfers.

## Safety boundary
- This branch is a mailbox, not a release branch. Never merge it into main or any product PR.
- Only exchange documents under ai-exchange/. Do not edit product code, catalog, workflows, root context documents or deployment settings here.
- Repository is PUBLIC, including this branch and Git history. No secrets, credentials, user data, personal paths, private logs, staging reports, or unlicensed/raw scraped source articles. Use public source URLs, revision IDs, factual summaries and license metadata; only redistribute content with appropriate rights and attribution.
- Antigravity alone executes product code changes, imports candidates through existing gates, and performs releases after explicit owner approval. ChatGPT coordinates, reviews and prepares candidate content.
- Neither exchange commits nor a task status authorize merge, deploy, catalog publication, or enabling a scheduled workflow. Budget remains 0 VND.
- Preserve current task in progress; do not interrupt or rerun it because this mailbox exists.

## Handoff conventions
- ai-exchange/tasks/<task-id>.md — immutable task version or dated revision, written by ChatGPT.
- ai-exchange/source-packs/<batch-id>.json — public-source reference/fact pack prepared by Antigravity, with exact source IDs, revision URLs, image rights and schema reference.
- ai-exchange/content-inbox/<batch-id>.json — ChatGPT candidate content only; never copy directly to production catalog.
- ai-exchange/review-reports/<task-id>.md — sanitized final status, exact PR/head/base/build references, CI run IDs, measured coverage, unresolved blockers, and public evidence. Link to existing PR diffs and CI, do not duplicate them or publish private staging reports.
- For each handoff include task/batch ID, author role, source revision, status (READY, RUNNING, NEEDS_REVIEW, BLOCKED, DONE), and exact input references. Use new files for separate batches; do not overwrite another role's work. Fetch latest mailbox ref before writing, stop on unexpected concurrent changes. No force pushes.
- Large approved public data may be split into uniquely named batch files with an index. No duplicate batch ingestion; record batch IDs and content hashes.
- A task written here is not a background trigger. The owner starts the receiving agent's session; the agent reads the specified task and acknowledges its exact revision. Do not repeatedly poll while idle.

## First handoff: FINAL CI RECOVERY & INDEPENDENT RELEASE REVIEW
The current Antigravity task is already running. Complete its existing instructions unchanged. After completion, provide the sanitized final review evidence here at ai-exchange/review-reports/final-ci-recovery.md and identify exact HEADs of PRs #61/#62/#63 and CI run URLs. Reuse existing artifacts; no repeated testing solely for mailbox migration. Keep any private staging reports local. Existing full PR diffs and available Actions evidence can be retrieved directly by ChatGPT. Identify missing non-public evidence explicitly rather than copying sensitive files.
No merges, no deployment, no catalog publication, no cron resume in this task.
Owner goal: SAGA V1 target 2026-12-12; keep the approved UI and quality/security gates. 
