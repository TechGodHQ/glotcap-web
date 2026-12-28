# GlotCap

GlotCap is a TanStack Start + Convex app for live speaking practice, transcript review, learning insights, and media translation/transcription tools.

## Stack

- TanStack Start with React 19
- Convex for backend functions, auth, and realtime state
- Tailwind CSS v4
- A bundled local `ts-common` workspace package containing the previously private shared modules this app depends on

## Getting Started

1. Install dependencies:

```bash
bun install
```

2. Copy env scaffolding:

```bash
cp .env.example .env
```

3. Start Convex and the web app:

```bash
bun run dev
```

## Environment Notes

- Client-side values live in `.env`.
- Convex server secrets should be set with `bunx convex env set`.
- `.env.example` lists every environment variable the code reads, grouped by
  feature, with required/optional markers and the defaults the code applies.
  Placeholder values only: never commit real credentials.

## Repo Layout

- `src/`: frontend routes, components, and browser-side logic
- `convex/`: backend queries, mutations, actions, HTTP actions, and schema
- `shared/`: app-specific domain contracts shared across frontend/backend
- `packages/ts-common/`: vendored subset of shared utilities required to open-source this app cleanly
- `cli/`: Go CLI (Go 1.23) that calls the Convex HTTP API for auth, speaking
  sessions, coach streams, corrections, vocabulary, translations, TTS and media
  tools; see `cli/` for the Cobra command tree
- `server/`: server-side utilities used by the app (currently shared error helpers)
- `Dockerfile`: multi-stage Bun build / Node 22 runtime image used for container deploys

## Scripts

- `bun run dev`: start Convex and Vite
- `bun run build`: production build
- `bun run test`: run Vitest
- `bun run check`: lint and typecheck
- `bun run quality:hooks`: format check, lint, and typecheck
- `bun run quality:ci`: format check, lint, typecheck, and tests
- `bun run secrets:check -- <files...>`: scan files for committed secrets

## Continuous Integration

GitHub Actions runs `bun run quality:ci`, the production web build, and a Docker build/health smoke test on pull requests and pushes to `main`. The separate `go-cli` job runs `go vet`, `go build`, and `go test` for `cli/` using the Go version pinned in `cli/go.mod`. CI uses Bun 1.2.7, Node 22, the committed lockfile, and the bundled workspaces. Dependency installation skips lifecycle scripts so CI does not install developer Git hooks. The only build-time value is the public `VITE_CONVEX_URL`; the smoke test checks the web container's HTTP health, not authenticated backend/provider integration.

On a push to `main` only, after `quality-build` and `go-cli` succeed, a third job deploys the Convex functions with `bunx convex deploy`. It runs inside the branch-restricted `production` GitHub Environment, with `CONVEX_DEPLOY_KEY` referenced only in the deploy step's environment; pull-request events never run it. The job was added by PR #38 (merged at `a2e360c`) and has completed successfully on the pushes to `main` since, including the merge commit `7c84470`. The web image is separate: an external poller deploys it only after every check-run on the exact `main` commit succeeds, as the "Production topology" section describes.

## Deploying (Docker / Coolify)

The `Dockerfile` builds the web app with Bun in the builder stage and serves the Nitro `node-server` output from a Node 22 runtime on port 3000, with an HTTP health check on `/`. The only build-time value is the public Convex URL:

```bash
docker build --build-arg VITE_CONVEX_URL=https://your-deployment.convex.cloud -t glotcap-web .
docker run --rm -p 3000:3000 glotcap-web
```

Coolify runs that same image for production. Configure `VITE_CONVEX_URL` as the application's build argument, and keep Convex server secrets on the Convex deployment with `bunx convex env set`. The image carries no backend provider credentials, and deploying it does not deploy Convex functions.

### Production topology

Production is one Coolify application. Its display name still reads "staging", but it is the production application and serves the public site.

Merging to `main` deploys the web app automatically, but not through a push webhook: an external poller checks the `main` HEAD every few minutes and deploys a commit only after every check-run on that exact commit has completed successfully. A merge therefore goes live after roughly five minutes of polling plus build time, and a failed check holds the deploy instead of shipping that commit.

Convex functions ship separately from the web image; deploying the image never deploys them. Since 2026-12-26 the functions deploy automatically from the same push-to-`main` workflow: the `convex-deploy` job added by PR #38 (merged at `a2e360c`) in `.github/workflows/web-ci.yml` runs only on a push to `refs/heads/main`, after the `quality-build` and `go-cli` jobs, inside the branch-restricted `production` GitHub Environment, with the `CONVEX_DEPLOY_KEY` environment secret referenced only in the deploy step's environment. The key is provisioned, and the first push-to-main run (`52016974238` on `a2e360c`) completed all three jobs successfully, logging "Deployed Convex functions to https://proficient-kudu-295.convex.cloud". Ordering is unchanged: because the production web deploy requires every check-run on the `main` commit to succeed, the Convex job is now part of that gate and a failed Convex deploy blocks the web deploy rather than letting the image and functions drift apart.

## CLI

`cli/` is a Go command-line client for the Convex backend. Build it with Go 1.23 or newer from the `cli/` directory:

```bash
cd cli
go build -o glotcap .
./glotcap auth login --convex-url https://proficient-kudu-295.convex.cloud
./glotcap speaking list
```

`CONVEX_URL` and `CONVEX_TOKEN` environment variables override the configuration saved by `glotcap auth login`. The root `--json` flag switches commands to machine-readable output. `go test ./...` also checks that every Convex `module:function` path and HTTP stream route the CLI references still exists in `convex/`.

## Git Hooks

- Hooks are managed with `lefthook`.
- `pre-commit` runs staged diff checks, large-file blocking, staged secret scanning, staged Prettier/ESLint checks, and a full typecheck.
- `pre-push` runs the test suite.
- `bun install` will install hooks automatically when this project lives inside a real Git repo.

## License

Apache-2.0
