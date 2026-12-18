# Quizlord API

Graphql api for sharing newspaper quizzes between friends, including results and statistics

Follows the [GraphQL Cursor Connections Specification](https://relay.dev/graphql/connections.htm).

[![codecov](https://codecov.io/gh/danielemery/quizlord-api/graph/badge.svg?token=5N2X0OK5OX)](https://codecov.io/gh/danielemery/quizlord-api)

# Deployment

The api is packaged in docker and deployed with github actions to the [github registry](https://github.com/danielemery/quizlord-api/pkgs/container/quizlord-api).
A helm template is also deployed with a github action to https://helm.demery.net.

Releases are **semver, label-driven** (via [`danielemery/github-release-actions`](https://github.com/danielemery/github-release-actions)).
There is no manual tag-pushing — the version is derived from PR labels:

1. **Label the PR.** Every PR must carry exactly one `semver:major`, `semver:minor`, or `semver:patch`
   label (enforced by the `Validate PR` check; Renovate/Dependabot PRs self-label `semver:patch`).
   The label decides the bump.
2. **Merge to `main` → staging.** Merging cuts the next release candidate (e.g. `v1.2.3-rc.0`) and
   builds and pushes the docker image, helm chart and Sentry release. Every merge produces a new
   `-rc.N`; the newest is deployed to **staging** nightly.
3. **Promote to stable (manual).** Run the **Release Stable** workflow (`workflow_dispatch`) with the
   `-rc.N` tag to promote. This **retags the already-built image** (no rebuild) to the stable version
   plus `:latest`, republishes helm at the stable version, adds a `prod` Sentry deploy, publishes
   the GitHub release (cleaning up the intermediate `-rc.N` releases), and deploys it to **prod**.

> Hosted/pinned infrastructure must deploy an exact `vX.Y.Z` and **not** rely on `:latest` — see
> [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the operator rules.

See [quizlord-infrastructure](https://github.com/danielemery/quizlord-infrastructure) for the
environments, the nightly staging deploy and the prod deploy credentials.

# Local Development

Doppler is used to provide access to secrets, in order to run the app you first need to run

- `doppler login`
- `doppler setup`

## Using Nix

If using nixos a flake file is provided to load a shell with all the required dependencies.

```sh
nix develop
```

### Upgrade Flake

The following can be run to upgrade the flake.lock file

```sh
nix flake update
```

Afterwards rerun `nix develop` and check the new versions installed by the flake match.

```sh
node --version
prisma --version
```

The node and prisma versions **may** need to be updated to match.

- Prisma: Just the `package.json` version
- Node: The `package.json` engine entry, the `Dockerfile` `FROM` and the `.nvmrc` file

## Bootstrap project

```sh
docker compose up -d
npm ci
npm run db:dev:migrate
```

## Run project

```sh
npm start
```

## Create Migrations

Prisma migrations can be created with the following command:

```sh
npm run db:dev:migrate
```

### Migrations must be backwards compatible

On deploy, migrations run as a helm `pre-upgrade` hook, before the new pods roll out. The old pods
keep serving against the migrated schema until the new ones are ready, and rolling back a release
does not roll back the schema. Every migration must therefore work with the previous release's code:

- Add columns as nullable or with a default; add tables freely.
- Rename or drop in two releases: first stop the code using the old column or table, then remove it
  in a later release.
- Don't change a column's type in place; add a new column, migrate the data, and switch over.

## Test Docker Image Locally

```sh
# Perform a local production build
npm run build
# Build a local image tagged with local
docker build -t quizlord-api:local .
# Run local build using the env file (connect to the docker-compose postgres network)
# Note: network name depends on the docker-compose project name (directory name by default).
# Verify with `docker network ls` and adjust if your directory is not named "api".
docker run -p 4000:80 --rm \
  --env-file <(doppler secrets download --no-file --format docker) \
  -e QUIZLORD_VERSION=local \
  -e DB_CONNECTION_STRING="postgresql://postgres:local@quizlord-postgres:5432/quizlord?schema=public" \
  --network api_default \
  --name=quizlord-api quizlord-api:local
# Cleanup
docker image rm quizlord-api:local
```

## Test Helm Locally

1. You first to have a local k8s cluster running.
2. Ensure doppler is setup with `doppler setup`
3. Install the doppler operator as described https://docs.doppler.com/docs/kubernetes-operator
4. Create the doppler token secret
   ```sh
   kubectl create secret generic doppler-token-quizlord-api-secret \
   --namespace doppler-operator-system \
   --from-literal=serviceToken=$(doppler configs tokens create doppler-kubernetes-operator --plain)
   ```
5. Create the destination namespace with `kubectl create namespace quizlord`
6. Create the doppler secret with `kubectl apply -f .k8s/doppler-secret.yaml`
7. Create the registry pull secret `kubectl create secret docker-registry registry-github-quizlord --docker-server=ghcr.io --docker-username=danielemery --docker-password=REPLACE_ME --docker-email="danielremery@gmail.com" -n quizlord`
8. Install using local chart
   ```sh
   helm install -n quizlord quizlord-api ./helm
   ```
9. Cleanup
   ```sh
   helm uninstall -n quizlord quizlord-api
   ```
