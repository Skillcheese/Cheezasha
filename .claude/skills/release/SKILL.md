---
name: release
description: Commit and push all pending changes, merge any open PRs, then start the Release workflow, which does the whole release in one run. Use when the user types /release or asks to "cut a release" / "ship a release".
---

# Release

Land pending work on `main`, then start the `Release` workflow. That one run does the checks, version
bump, changelog, merge, build and publish.

Rules: `git pull --rebase` (never merge), never force-push/skip hooks/`--no-verify`, no time
estimates. Never `git add -A`/`.` — stage files by name.

## Steps

1. `git status`, then `git pull --rebase origin main`.
2. If the tree is dirty: review the diff, stage relevant files by name, commit (why, not what).
   Skip if clean.
3. `git push origin main`.
4. `gh pr list` — merge any PRs with green checks via `gh pr merge <n> --squash`. Skip/ask about
   anything red or unrelated-looking. Leave any `chore(main): release X.Y.Z` PR alone; the workflow
   merges it.
5. `gh workflow run release.yml --ref main`, then get the run id with
   `gh run list --workflow release.yml --limit 1 --json databaseId,status,createdAt`.
6. Run `gh run watch <id> --exit-status` as one background command. It notifies you when the run
   ends, so don't poll or schedule wakeups.
7. When it succeeds: `git pull --rebase origin main`, check that `gh release view` shows the new
   version, not a draft, with its files attached, then report the version and link.

## If the run fails

- Read `gh run view <id> --log-failed` and fix the root cause.
- Start a **new** run. Never use "Re-run jobs": it uses the old commit. A new run continues from a
  merged release PR or a draft release.
- "Nothing to publish" means there are no releasable commits since the last release.

## Guardrails

Ambiguous state (unexpected PRs, unclear failing checks, unrelated uncommitted files) → stop and
ask, don't push through.
