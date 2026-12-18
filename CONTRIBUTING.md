# Contributing

## Releasing

Releases are **semver, label-driven** — the version comes from PR labels, not from manually pushed
tags. The flow is implemented with [`danielemery/github-release-actions`](https://github.com/danielemery/github-release-actions).

### Labelling a PR

Every PR must carry **exactly one** semver label:

| Label | Bump | Use for |
| --- | --- | --- |
| `semver:major` | `X`.0.0 | Breaking API changes. |
| `semver:minor` | x.`Y`.0 | Backwards-compatible features. |
| `semver:patch` | x.y.`Z` | Fixes, chores, dependency bumps. |

The `Validate PR` check fails until exactly one is present. Renovate and Dependabot PRs auto-label
`semver:patch`; relabel the rare dependency bump that actually changes the app's API.

### Auto-merging dependency updates

Renovate **patch** and **minor** PRs auto-merge themselves once all required checks pass, using
GitHub's native auto-merge (`platformAutomerge` in `renovate.json`). To avoid shipping a hastily
yanked release, a PR is held until the dependency is at least **7 days old** (`minimumReleaseAge`)
before it becomes eligible. **Major** updates never auto-merge — they wait for a human.

Only Renovate's own PRs auto-merge: the `automerge` rule lives in `renovate.json`, and GitHub's
repo-level "Allow auto-merge" toggle only enables the feature without merging anything on its own.
Branch protection on `main` requires the `test`, `helm-lint`, `docker-build`, and
`validate-semver-label` checks, which gate every merge (auto or manual). An auto-merged PR fires
`release-candidate.yml` exactly like a manual merge, so routine dependency bumps cut an `-rc.N` that
reaches staging with the next nightly deploy; promotion to stable (and prod) stays manual.

#### When an auto-merge regresses staging

Because rc's only reach **staging** automatically, a bad bump is caught before prod. Two ways out:

- **Fix forward** (preferred when a fix is quick): open a normal PR that adapts the code to the new
  dependency, or bumps to a patched release. Label it `semver:patch` like any PR; merging it cuts a
  fresh rc that supersedes the bad one.
- **Revert**: revert the merge commit via a PR (also `semver:patch`-labelled — the revert merge cuts
  its own recovery rc to staging). **A bare revert is not durable on its own:** the dependency is now
  "outdated" again and past its 7-day soak, so Renovate will re-raise and re-auto-merge the exact same
  version. To make the revert stick, also block the bad version in `renovate.json` until upstream ships
  a fix — e.g. an `allowedVersions` constraint, or `"enabled": false` for that package — then remove
  the block once resolved. See the [Renovate package rules docs](https://docs.renovatebot.com/configuration-options/#packagerules).

### Cutting a release candidate

Merging a labelled PR to `main` automatically:

- calculates the next version from the label (e.g. a `semver:minor` merge after `v1.2.4` → `v1.3.0-rc.0`);
- builds & pushes the docker image, helm chart and Sentry release (sourcemaps under the **full rc**
  version, e.g. `1.3.0-rc.0`);
- makes the candidate available to the nightly **staging** deploy (run by quizlord-infrastructure);
- tags the prerelease (only after every artifact published — "tag last").

Each subsequent merge produces the next `-rc.N`.

### Promoting to stable

Run the **Release Stable** workflow from the Actions tab (`workflow_dispatch`), passing the
`prerelease_version` to promote (e.g. `v1.3.0-rc.2`). It does **not** rebuild — it:

- retags the already-built rc image to `:<stable>` and `:latest`;
- republishes the helm chart at the stable version from the exact rc commit;
- re-uploads the rc's sourcemaps under the stable Sentry release and adds a `prod` deploy;
- publishes the stable GitHub release and cleans up the intermediate `-rc.N` releases;
- deploys the stable version to **prod** (`deploy-prod`), then smoke tests it. If only this job
  fails, the release itself is complete: fix the cause and re-run the failed job.

### Operator rules

These are **not** enforced by the workflows — follow them when promoting:

1. **Always promote the _latest_ rc of a base version.** Promoting an older rc would regress the
   `:latest` docker tag (it would point back at older bits). Sourcemaps are unaffected (each promote
   re-uploads that specific rc's maps under the stable release), but `:latest` is not.
2. **Hosted/pinned infrastructure must deploy an exact `vX.Y.Z`, never `:latest`.** `:latest` is a
   convenience tag for self-hosters and can move backwards if rule 1 is broken; controlled
   environments must pin the exact version they intend to run.
