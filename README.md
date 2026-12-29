# create-prisma

Create a Prisma 8 app with Prisma Composer built in.

## Supported versions

create-prisma supports exactly what Prisma ORM supports: Node.js 22.18 or newer on the 22 line, 24.11 or newer on the 24 line, or 26 and newer (`^22.18.0 || ^24.11.0 || >=26.0.0`). create-prisma refuses unsupported Node.js versions before it writes any files, and the generated minimal, hono, elysia, nest and turborepo projects declare the same range in `engines.node`. The next, svelte, astro and tanstack-start templates declare no `engines` field.

Each supported Node.js release works with the npm it ships, including npm 10 on Node.js 22. pnpm, Yarn 4.10 or newer and Bun are also supported. Yarn 1 is not supported. When create-prisma runs on Bun instead of Node.js, it skips the Node.js check. `bunx create-prisma` runs it on Bun, even though `bunx` would otherwise start it with the installed Node.js.

The one exception is the `nuxt` template. Nuxt itself requires Node.js `^22.22.3 || ^24.15.0 || >=26.0.0`, so Nuxt projects declare that narrower range.

Running the app locally with `dev:composer` needs Bun 1.3.14 or newer on your PATH, because Prisma Composer runs the app with that Bun, as Prisma Compute does. Older Bun fails on React 19.3 server rendering, so every page of the `tanstack-start` template returns HTTP 500. create-prisma warns when Bun is missing or older.

## Quick start

Use your package manager:

```bash
npx create-prisma@latest my-app
pnpm dlx create-prisma@latest my-app
yarn dlx create-prisma@latest my-app
bunx create-prisma@latest my-app
```

The CLI initializes Prisma 8 with the `prisma` version this create-prisma release pins, installs dependencies, emits the contract, and generates a deployable Composer app. PostgreSQL projects use Composer's native Prisma Postgres provider, including migrations and a typed runtime client.

Flags after the generated `dev:composer` and `deploy` scripts reach `prisma dev` and `prisma deploy`: `pnpm run dev:composer --detach`, or with npm `npm run dev:composer -- --detach`.

PostgreSQL apps with Composer include `@prisma/dev` as a project devDependency for local Postgres. In a monorepo it belongs at the root, where Composer runs. Prisma 8 does not include this runtime itself. MongoDB apps do not need it.

create-prisma checks the selected package manager before writing project files and never upgrades your package manager automatically.

The deployment prompt is:

```text
Deploy to Prisma now?
```

For a PostgreSQL app, deploying creates a Prisma Postgres database and deploys the app to Prisma
Compute. You need a Prisma account; the CLI asks you to sign in if you haven't.

Choose no to deploy later with the generated `deploy` script.

New apps set a region in the Composer section of `prisma.config.ts`: `prismaCloud({ region })`.
It is `us-east-1` unless you pass `--region <id>`, where `<id>` is one of `us-east-1`,
`us-west-1`, `eu-west-3`, `eu-central-1`, `ap-northeast-1` or `ap-southeast-1`. You can also
change the option before deploying. Composer requires a region when creating a new project; leaving
it unspecified only works when deploying into an existing project whose region can be inherited.

The deploy creates a Prisma project named after the app. Before it builds, it checks the workspace:

- If a project was made for this app (its `logicalId` is the app name) and has no services yet,
  the app deploys into that project. The region in `prisma.config.ts` must match the project's
  region; if it does not, the deploy stops and names the `--region` to pass.
- If that project already has services, or another project has the app name as its display name,
  the deploy stops, so it never replaces an existing app. Choose a different name or delete the
  project in Prisma Console.

When multiple Prisma workspace sessions are available, the CLI asks which workspace should receive
the deployment. For unattended usage, pass `--workspace <id-or-name>` or omit it to use the active
workspace. Choosing another workspace also updates the Prisma CLI's active workspace session.

### Without a Prisma account

Only the deploy needs an account. For a PostgreSQL app, `--no-deploy` creates it and stops there, and
`dev:composer` runs it on a local Postgres database:

```bash
npx create-prisma@latest my-app --provider postgres --no-deploy
cd my-app
npm run dev:composer
```

To run the app with its framework's own `dev` script instead, give it a `DATABASE_URL`.
[`create-db`](https://www.prisma.io/docs/postgres/npx-create-db) creates a hosted Prisma Postgres
database without an account. A `DATABASE_URL` that your shell already exports wins over the one in
`.env`, so run `unset DATABASE_URL` first if you have one. In the project folder, write the new
connection string to `.env`, apply the app's migrations and start the app:

```bash
npx create-db@latest --env .env
npm run migrate
npm run dev
```

The database is deleted after 72 hours unless you claim it. To keep it, open the `CLAIM_URL` that
`create-db` wrote to `.env` and claim it for free with a Prisma account.

## Templates

- `minimal`
- `hono`
- `elysia`
- `nest`
- `next`
- `turborepo` (Hello World Node.js server in `apps/server`, shared Prisma package in `packages/database`)
- `svelte` (SvelteKit)
- `astro`
- `nuxt`
- `tanstack-start`

PostgreSQL and MongoDB are supported with PSL or TypeScript contract authoring. MongoDB support is in [Early Access](https://www.prisma.io/docs/versioning-and-support#maturity-levels): it is not finished, and a new release may change it. Every template uses Prisma Composer, which is [not Generally Available yet](https://www.prisma.io/docs/versioning-and-support#prisma-composer): any Composer release may break your app, and the commands it adds, such as `prisma deploy` and `prisma dev`, are in Preview. For supported package managers, see [Supported versions](#supported-versions).

## Options

- positional project name or `--name`
- `--template`
- `--provider postgres|postgresql|mongo|mongodb`
- `--authoring psl|typescript`
- `--package-manager npm|pnpm|yarn|bun`
- `--deploy` / `--no-deploy`
- `--workspace <id-or-name>`
- `--region <id>`: region of the Prisma project the deploy creates (default: `us-east-1`)
- `--skills <agents>|none`: agents to install skill files for, comma-separated from `claude`, `cursor`, `agents`, `devin` (default: all). `--skills none` writes no `.claude/`, `.cursor/`, `.agents/`, or `.devin/` directories, no `AGENTS.md`, no `CLAUDE.md`, no `postinstall` hook and no `skills:sync` script, and records `skills: { agents: [] }` in `prisma.config.ts`. Interactive runs ask instead. See [Files for coding agents](#files-for-coding-agents).
- `--yes`: accept the default for everything you do not pass, without asking. The default is not to deploy, except with `--json`.
- `--force`: overwrite generated starter and Prisma files in a non-empty directory. This replaces existing Prisma config, contract, and database-client files; back up edits first. A non-empty standard `migrations` path is protected: use a new directory for a fresh starter, or continue working in the existing project with the Prisma CLI. Custom migration paths are not detected.
- `--verbose`
- `--json`

When stdin is not a terminal, as under most agents and CI, nobody can answer a question. create-prisma then stops before it writes any files, unless `--yes`, `--json` or the options you pass leave nothing to ask. `--json` also deploys the app, unless you pass `--no-deploy`. npm keeps options for itself unless they come after `--`:

```bash
npm create prisma@latest -- my-app --yes
```

Without `--force`, non-empty directories are left unchanged. Interactive runs offer to create
an available name, choose another name, or cancel. An existing app without `prisma.config.ts`
also offers to add Prisma through the official `prisma orm init` command. This runs ORM setup
only, not starter generation or deployment; Prisma's own overwrite-consent prompts remain active.
The default project name skips occupied paths. `--yes`, `--json` and non-TTY collisions still fail
without modifying the existing directory.

### Files for coding agents

Besides the skills, a new app gets an `AGENTS.md`. It tells a coding agent to read the matching Prisma guide before it changes anything, and says where the guides are. They are in `.agents/skills`, or in the folder of the first agent you name if you leave out `agents`. When Claude is among the agents, a `CLAUDE.md` imports `AGENTS.md`. The `turborepo` template gets no `CLAUDE.md`, because Claude Code started in `apps/server` reads the root's `AGENTS.md` only without one. The next steps that create-prisma prints send agents to `AGENTS.md` too.

Both files are yours to edit, and create-prisma never changes one that is already there, not even with `--force`. If you have an `AGENTS.md`, it writes neither file, and a warning tells you where the Prisma guides are, so that you can point agents to them. If you have only a `CLAUDE.md` and Claude is among the agents, it writes `AGENTS.md` and warns you that Claude Code needs an import to read it. `--skills none` gives no warning. The comments around the text in `AGENTS.md` mark it as Prisma's, so that a later Prisma command can offer to update it.

### JSON output for agents and automation

Use `--json` when another program is driving `create-prisma`:

```bash
bunx create-prisma@latest my-app --template next --package-manager bun --no-deploy --json
```

JSON mode is non-interactive and deploys by default; pass `--no-deploy` to generate locally only. It
writes exactly one compact result object to stdout and suppresses all human UI and subprocess output.
Successful results include the generated project, deployment metadata, next steps, and warnings.
A next step's `command` is a shell command or an instruction for the reader, such as `Read my-app/AGENTS.md`.
Errors use the same envelope with `ok: false`, an actionable message, and the stage that failed.
`--verbose` is intentionally incompatible with `--json` so the machine-readable contract stays
deterministic.

This branch intentionally targets Prisma 8 only. It does not generate a Prisma 7 compatibility path.

## Development

```bash
bun install
bun run test:unit
bun run typecheck
bun run check
bun run build
```

## Telemetry

Published builds may send anonymous usage telemetry. It never includes project names, file paths, or database URLs. Failure events carry only stable identifiers such as exit codes and tool error codes, never messages or command output. A run rejected for a non-empty directory reports only whether that directory held an existing app, a Prisma project, or other files. Disable it with `DO_NOT_TRACK`, `CREATE_PRISMA_DISABLE_TELEMETRY`, or `CREATE_PRISMA_TELEMETRY_DISABLED`.
