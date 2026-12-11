# Source resolutions replace Agent workspace Rules

## Context

Agent workspace Rules and Rule checks offered a separate guidance path beside imported Source resolutions. Issue #10 settled which source the workspace uses to identify an issue.

## Decision

The Agent workspace identifies issues from active, imported Source resolutions only. It ranks them with the finder's hybrid text scoring, then asks the local model whether each candidate fits. It never sends permit or customer records to this check. (ADR 0007 later adds a separate data check that does, minimized.) Workspace Rules, Rule checks, and their API are removed. Customer chat's built-in demo knowledge rules and triage remain.

This supersedes ADR 0005 and the workspace rule and permit-data model portions of ADR 0002.

## Consequences

Existing `rules.sqlite` data is left on disk but is no longer opened. Source resolution embeddings are cached lazily. Without Ollama, matching uses key terms and the AI fit check is unavailable. Pasted issues and verdicts are not stored.
