# OpenTUI public-data snapshot

Source: https://github.com/anomalyco/opentui (Anomaly and the original contributors).
Captured exclusively from unauthenticated HTTPS GETs to api.github.com; see manifest.json for exact URLs, timestamps, Accept headers, pinned SHAs and pagination limits.

- github.json: API pathname → parsed GitHub JSON response. Query strings are omitted from keys; only the fixed query in the manifest is supported. No invented list responses.
- LICENSE: unmodified decoded upstream repository license at the pinned default-branch SHA. Upstream code and documentation retain their MIT notice; see LICENSE.
- manifest.json: provenance, selection, limits, truncation, upstream patch omissions, and the one-file subset shown for each selected commit (commitDiffs).

Original author identities, commit messages, issue/PR text, comments and reviews are preserved. User contributions remain attributed to their original authors; public availability is not a claim that all discussion is independently MIT-licensed. No endorsement by Anomaly or contributors is implied. Avatar and other remote URLs are metadata only; no external assets were downloaded.

This is a selected offline snapshot, not a complete repository mirror. Empty collections are real successful responses. No local demo or test fixture input is used. No upstream hunk lines or source text were shortened.

## Actions

Exactly one real workflow run is shown, selected from the captured first runs page (latest completed). The run, its jobs and steps are displayed exactly as captured, with their real statuses, conclusions and timestamps. The runs list exposes only the selected record and reports selection size, not upstream total_count; first-page omission is documented in manifest.sources.

Manual refresh from the repository root: `bun site/demo/capture.ts --refresh`. Requires network access and an available unauthenticated GitHub rate limit; no token is read. For an additive Actions-only refresh preserving existing PR/issue/commit/document records and provenance: `bun site/demo/capture.ts --refresh-actions`. Both modes regenerate documented commit subsets and capture run details and attempt jobs within the same 40-request bound. It is not imported by the site or run by builds/tests. Requests are bounded, GET-only, redirect-rejecting and never retried automatically. Failures before output validation leave the prior fixtures untouched. Review changes and public text before publishing; do not substitute synthetic data on failure.
