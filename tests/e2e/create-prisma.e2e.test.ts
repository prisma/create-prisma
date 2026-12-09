import { afterEach, describe, expect, test } from "bun:test";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MongoMemoryReplSet } from "mongodb-memory-server";

import { runCreateCommand } from "../../src/commands/create";
import { dependencyVersionMap } from "../../src/constants/dependencies";
import type { CreateCommandResult } from "../../src/result";
import { scaffoldCreateTemplate } from "../../src/templates/render-create-template";
import { writeCreateTemplateDependencies, writePrismaDependencies } from "../../src/tasks/install";

// `bun test` sets NODE_ENV=test; a Vite build under it emits development JSX
// that React's production runtime cannot run.
const { NODE_ENV: _testNodeEnv, ...appEnv } = Bun.env;
const TEST_TIMEOUT = Number(process.env.CREATE_PRISMA_E2E_TIMEOUT_MS ?? 300_000);
const tempRoots: string[] = [];
const TEST_PSL_CONTRACT = `// use prisma-8

model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  name  String?
}
`;

async function pathExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function runCommand(projectDir: string, args: string[]) {
  const process = Bun.spawn({
    cmd: args,
    cwd: projectDir,
    env: { ...appEnv, CI: "1", CREATE_PRISMA_DISABLE_TELEMETRY: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error([`Command failed: ${args.join(" ")}`, stdout, stderr].join("\n"));
  }
  return `${stdout}\n${stderr}`;
}

async function runCreatePrismaJson(rootDir: string, args: string[]) {
  const child = Bun.spawn({
    cmd: [process.execPath, path.join(import.meta.dir, "../../src/cli.ts"), ...args],
    cwd: rootDir,
    env: { ...appEnv, CI: "1", CREATE_PRISMA_DISABLE_TELEMETRY: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  let result: CreateCommandResult;
  try {
    result = JSON.parse(stdout) as CreateCommandResult;
  } catch (error) {
    throw new Error(
      [
        `Could not parse create-prisma JSON output (exit ${exitCode}).`,
        `stdout:\n${stdout}`,
        `stderr:\n${stderr}`,
      ].join("\n"),
      { cause: error },
    );
  }
  return {
    result,
    stderr,
    stdout,
    exitCode,
  };
}

function findAppEndpoint(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    try {
      const frame = JSON.parse(line) as { kind?: unknown; name?: unknown; url?: unknown };
      if (
        frame.kind === "endpoint" &&
        typeof frame.name === "string" &&
        frame.name.endsWith(".app") &&
        typeof frame.url === "string"
      ) {
        return frame.url;
      }
    } catch {
      // Build output and package-manager prefixes are not JSON protocol frames.
    }
  }
}

async function fetchUntilReady(url: string, deadline: number): Promise<Response> {
  while (true) {
    try {
      const response = await fetch(url);
      if (response.status === 200 || Date.now() >= deadline) return response;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await Bun.sleep(1_000);
  }
}

async function fetchUntilResponding(url: string, deadline: number): Promise<Response> {
  while (true) {
    try {
      return await fetch(url);
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await Bun.sleep(100);
  }
}

async function verifyBuiltServer(
  projectDir: string,
  port: number,
  expectedStatus: number,
  env: Record<string, string> = {},
) {
  const process = Bun.spawn({
    cmd: ["node", "dist/server.mjs"],
    cwd: projectDir,
    env: { ...appEnv, ...env, PORT: String(port) },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  let failure: unknown;
  let body = "";

  try {
    const response = await fetchUntilResponding(`http://127.0.0.1:${port}`, Date.now() + 10_000);
    expect(response.status).toBe(expectedStatus);
    body = await response.text();
  } catch (error) {
    failure = error;
  } finally {
    process.kill();
    await process.exited;
  }

  const [stdout, stderr] = await output;
  if (failure) {
    throw new Error(`Built server did not start correctly.\n${stdout}\n${stderr}`, {
      cause: failure,
    });
  }
  return body;
}

async function expectSeededUsersJson(response: Response) {
  const body = (await response.json()) as { users: Array<{ name: string }> };
  expect(body.users.map((user) => user.name)).toEqual(["Alice", "Bob", "Carol"]);
}

async function verifyComposerDev(
  projectDir: string,
  usersPath = "",
  expectUsers: (response: Response) => Promise<void> = expectSeededUsersJson,
) {
  const process = Bun.spawn({
    // A piped prisma command prints plain text; --json asks for the endpoint frames read below.
    cmd: ["bun", "run", "dev:composer", "--", "--json"],
    cwd: projectDir,
    env: { ...appEnv, CI: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const readers = [process.stdout.getReader(), process.stderr.getReader()];
  const pending = readers.map((reader, index) =>
    reader.read().then((result) => ({ index, result })),
  );
  const decoder = new TextDecoder();
  let output = "";
  let activeReaders = readers.length;
  const deadline = Date.now() + 120_000;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("Timed out waiting for Composer dev.")), 120_000);
  });

  try {
    while (Date.now() < deadline) {
      const { index, result } = await Promise.race([...pending, timeout]);
      if (result.done) {
        activeReaders -= 1;
        pending[index] = new Promise(() => {});
        if (activeReaders === 0) break;
        continue;
      } else {
        output += decoder.decode(result.value, { stream: true });
        pending[index] = readers[index]!.read().then((nextResult) => ({
          index,
          result: nextResult,
        }));
      }
      const appUrl = findAppEndpoint(output);
      if (!appUrl) continue;

      // The endpoint frame can precede the app process binding its port, so
      // retry connection refusals until the deadline.
      const response = await fetchUntilReady(`${appUrl}${usersPath}`, deadline);
      expect(response.status).toBe(200);
      await expectUsers(response);
      return;
    }
  } finally {
    clearTimeout(timeoutId);
    process.kill();
    await process.exited;
  }

  throw new Error(`Composer dev exited before becoming ready.\n${output}`);
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("create-prisma e2e", () => {
  test(
    "resumes a partially scaffolded app only with explicit --force",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-force-e2e-"));
      tempRoots.push(rootDir);
      const args = [
        "retry app",
        "--template",
        "minimal",
        "--authoring",
        "psl",
        "--package-manager",
        "bun",
        "--no-deploy",
        "--json",
      ];
      const projectDir = path.join(rootDir, "retry app");
      await scaffoldCreateTemplate({
        projectDir,
        projectName: "retry-app",
        template: "minimal",
        provider: "postgres",
        authoring: "psl",
        packageManager: "bun",
      });
      const contractPath = path.join(projectDir, "src/prisma/contract.prisma");
      await writeFile(contractPath, `${TEST_PSL_CONTRACT}\n// User modification\n`);
      await writeFile(path.join(projectDir, "keep.txt"), "Unrelated user file\n");

      const refused = await runCreatePrismaJson(rootDir, args);
      expect(refused.exitCode).toBe(1);
      expect(refused.result).toMatchObject({ ok: false, error: { stage: "collect_context" } });
      expect(await readFile(contractPath, "utf8")).toContain("// User modification");

      const retried = await runCreatePrismaJson(rootDir, [...args, "--force"]);
      expect(retried.result).toMatchObject({ ok: true });
      expect(retried.exitCode).toBe(0);
      expect(await readFile(contractPath, "utf8")).not.toContain("// User modification");
      expect(await readFile(path.join(projectDir, "keep.txt"), "utf8")).toBe(
        "Unrelated user file\n",
      );
      await runCommand(projectDir, ["bun", "run", "build"]);

      await writeFile(contractPath, `${TEST_PSL_CONTRACT}\n// Keep this existing project edit\n`);
      const preservedPaths = ["package.json", "prisma.config.ts", "src/prisma/contract.prisma"];
      const migrationPaths = await readdir(path.join(projectDir, "migrations"), {
        recursive: true,
      });
      for (const relativePath of migrationPaths) {
        const filePath = path.join("migrations", relativePath);
        if ((await stat(path.join(projectDir, filePath))).isFile()) {
          preservedPaths.push(filePath);
        }
      }
      const before = await Promise.all(
        preservedPaths.map((filePath) => readFile(path.join(projectDir, filePath), "utf8")),
      );
      const completeRetry = await runCreatePrismaJson(rootDir, [...args, "--force"]);
      expect(completeRetry.exitCode).toBe(1);
      expect(completeRetry.result).toMatchObject({
        ok: false,
        error: { stage: "collect_context", message: expect.stringContaining("migration history") },
      });
      expect(
        (await readdir(path.join(projectDir, "migrations"), { recursive: true })).sort(),
      ).toEqual(migrationPaths.toSorted());
      expect(
        await Promise.all(
          preservedPaths.map((filePath) => readFile(path.join(projectDir, filePath), "utf8")),
        ),
      ).toEqual(before);
    },
    TEST_TIMEOUT,
  );

  test("returns a non-zero exit code before scaffolding when npm is unavailable", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-exit-code-e2e-"));
    tempRoots.push(rootDir);
    const emptyBinDir = path.join(rootDir, "empty-bin");
    await mkdir(emptyBinDir);

    const child = Bun.spawn({
      cmd: [
        process.execPath,
        path.join(import.meta.dir, "../../src/cli.ts"),
        "create",
        "failed-app",
        "--template",
        "minimal",
        "--provider",
        "postgres",
        "--authoring",
        "psl",
        "--package-manager",
        "npm",
        "--no-deploy",
        "--yes",
        "--json",
      ],
      cwd: rootDir,
      env: {
        ...appEnv,
        PATH: emptyBinDir,
        CI: "1",
        CREATE_PRISMA_DISABLE_TELEMETRY: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(1);
    expect(stdout.trim().split(/\r?\n/)).toHaveLength(1);
    expect(JSON.parse(stdout)).toMatchObject({
      schemaVersion: 1,
      ok: false,
      error: {
        stage: "validate_input",
        message: expect.stringContaining("npm is not installed or is not on your PATH."),
      },
    });
    expect(stderr).toBe("");
    expect(await pathExists(path.join(rootDir, "failed-app"))).toBe(false);
  });

  test("rejects unsupported Deno combinations with a non-zero exit code", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-deno-reject-e2e-"));
    tempRoots.push(rootDir);

    const child = Bun.spawn({
      cmd: [
        process.execPath,
        path.join(import.meta.dir, "../../src/cli.ts"),
        "create",
        "unsupported-deno-app",
        "--template",
        "next",
        "--provider",
        "postgres",
        "--authoring",
        "psl",
        "--package-manager",
        "deno",
        "--no-deploy",
        "--json",
      ],
      cwd: rootDir,
      env: { ...appEnv, CI: "1", CREATE_PRISMA_DISABLE_TELEMETRY: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      schemaVersion: 1,
      ok: false,
      error: {
        stage: "collect_context",
        message: "Deno support currently requires the minimal template.",
      },
    });
    expect(stderr).toBe("");
    expect(await pathExists(path.join(rootDir, "unsupported-deno-app"))).toBe(false);
  });

  test("returns structured JSON for invalid arguments", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-json-invalid-e2e-"));
    tempRoots.push(rootDir);

    const { result, stderr, stdout, exitCode } = await runCreatePrismaJson(rootDir, [
      "invalid-app",
      "--template",
      "not-a-template",
      "--json",
    ]);

    expect(exitCode).toBe(1);
    expect(stderr).toBe("");
    expect(stdout.trim().split(/\r?\n/)).toHaveLength(1);
    expect(result).toMatchObject({
      schemaVersion: 1,
      ok: false,
      error: { stage: "parse_arguments" },
    });
  });

  test("keeps JSON mode deterministic by rejecting verbose output", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-json-verbose-e2e-"));
    tempRoots.push(rootDir);

    const { result, stderr, stdout, exitCode } = await runCreatePrismaJson(rootDir, [
      "verbose-app",
      "--json",
      "--verbose",
    ]);

    expect(exitCode).toBe(1);
    expect(stderr).toBe("");
    expect(stdout.trim().split(/\r?\n/)).toHaveLength(1);
    expect(result).toEqual({
      schemaVersion: 1,
      ok: false,
      error: {
        stage: "validate_input",
        message: "--verbose cannot be used with --json because JSON mode is output-only.",
      },
    });
  });

  test(
    "generates, builds, and runs a Composer-backed Prisma Postgres app",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-next-e2e-"));
      tempRoots.push(rootDir);
      const appName = `composer-app-${path.basename(rootDir).toLowerCase()}`;
      const { result, stdout, exitCode } = await runCreatePrismaJson(rootDir, [
        appName,
        "--template",
        "minimal",
        "--provider",
        "postgres",
        "--authoring",
        "psl",
        "--package-manager",
        "bun",
        "--no-deploy",
        "--json",
      ]);

      const projectDir = path.join(rootDir, appName);
      expect(exitCode).toBe(0);
      expect(stdout.trim().split(/\r?\n/)).toHaveLength(1);
      expect(result).toMatchObject({
        schemaVersion: 1,
        ok: true,
        project: {
          name: appName,
          path: await realpath(projectDir),
          template: "minimal",
          databaseProvider: "postgres",
          authoring: "psl",
          packageManager: "bun",
        },
        deployment: null,
        nextSteps: [
          {
            command: `cd ${appName}`,
            description: "Enter your new project directory.",
          },
          {
            command: "bun run dev:composer",
            description: "Build and start the app with Prisma Composer locally.",
          },
          {
            command: "bun run deploy",
            description: "Build and deploy the app with Prisma Composer.",
          },
        ],
      });
      expect(result.ok && Array.isArray(result.warnings)).toBe(true);
      const packageJson = JSON.parse(
        await readFile(path.join(projectDir, "package.json"), "utf8"),
      ) as Record<string, any>;
      const moduleSource = await readFile(path.join(projectDir, "module.ts"), "utf8");
      const dbSource = await readFile(path.join(projectDir, "src/prisma/db.ts"), "utf8");

      expect(await pathExists(path.join(projectDir, "src/prisma/contract.json"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "prisma.config.ts"))).toBe(true);
      // The scaffold commits the baseline migration — replay-only deploys
      // need an authored path from empty to the contract.
      expect(await pathExists(path.join(projectDir, "migrations/app"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "migrations/app/refs/production.json"))).toBe(
        true,
      );
      expect(
        await pathExists(
          path.join(projectDir, ".agents/skills/prisma-composer-core-concepts/SKILL.md"),
        ),
      ).toBe(true);
      expect(
        await pathExists(
          path.join(projectDir, ".claude/skills/prisma-composer-core-concepts/SKILL.md"),
        ),
      ).toBe(true);
      expect(packageJson.devDependencies.prisma).toBe(dependencyVersionMap.prisma);
      expect(packageJson.scripts.postinstall).toBe("prisma skills sync || exit 0");
      expect(packageJson.scripts.deploy).toContain("bun run composer:deploy");
      expect(packageJson.overrides.effect).toBe(dependencyVersionMap.effect);
      expect(moduleSource).toContain("postgres({");
      expect(dbSource).toContain("service.load().database.client");

      await runCommand(projectDir, ["bun", "run", "build"]);
      await runCommand(projectDir, ["bunx", "tsc", "--noEmit"]);
      await verifyComposerDev(projectDir);
    },
    TEST_TIMEOUT,
  );

  test(
    "serves a TanStack Start app's seeded users under Composer dev",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-tanstack-e2e-"));
      tempRoots.push(rootDir);
      const { result, exitCode } = await runCreatePrismaJson(rootDir, [
        "tanstack-app",
        "--template",
        "tanstack-start",
        "--provider",
        "postgres",
        "--package-manager",
        "bun",
        "--skills",
        "none",
        "--no-deploy",
        "--json",
      ]);
      expect(result).toMatchObject({ ok: true });
      expect(exitCode).toBe(0);

      const projectDir = path.join(rootDir, "tanstack-app");
      await runCommand(projectDir, ["bun", "run", "build"]);
      await runCommand(projectDir, ["bunx", "tsc", "--noEmit"]);
      await verifyComposerDev(projectDir, "/", async (response) => {
        const html = await response.text();
        for (const name of ["Alice", "Bob", "Carol"]) expect(html).toContain(name);
      });
    },
    TEST_TIMEOUT,
  );

  test(
    "creates a project without agent skill files when --skills none is passed",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-no-skills-e2e-"));
      tempRoots.push(rootDir);
      const { result, exitCode } = await runCreatePrismaJson(rootDir, [
        "no-skills-app",
        "--template",
        "minimal",
        "--provider",
        "postgres",
        "--authoring",
        "psl",
        "--package-manager",
        "bun",
        "--no-deploy",
        "--yes",
        "--skills",
        "none",
        "--json",
      ]);

      expect(exitCode).toBe(0);
      expect(result.ok).toBe(true);
      const projectDir = path.join(rootDir, "no-skills-app");
      const packageJson = JSON.parse(
        await readFile(path.join(projectDir, "package.json"), "utf8"),
      ) as Record<string, any>;
      const configSource = await readFile(path.join(projectDir, "prisma.config.ts"), "utf8");

      for (const agentDir of [".claude", ".cursor", ".agents", ".devin"]) {
        expect(await pathExists(path.join(projectDir, agentDir))).toBe(false);
      }
      expect(packageJson.scripts.postinstall).toBeUndefined();
      expect(packageJson.scripts["skills:sync"]).toBeUndefined();
      expect(configSource).toContain("agents: [],");
      // prisma-8.md is the human quick reference `prisma orm init` writes; it is not an agent file.
      expect(await pathExists(path.join(projectDir, "prisma-8.md"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "src/prisma/contract.json"))).toBe(true);
    },
    TEST_TIMEOUT,
  );

  test.each([
    ["Next.js", "next"],
    ["Turborepo", "turborepo"],
  ] as const)(
    "builds a %s app with a TypeScript-authored contract",
    async (_label, template) => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-next-typescript-e2e-"));
      tempRoots.push(rootDir);
      const appName = `typescript-app-${path.basename(rootDir).slice(-6).toLowerCase()}`;
      const previousCwd = process.cwd();
      process.chdir(rootDir);
      try {
        await runCreateCommand({
          name: appName,
          template,
          provider: "postgres",
          authoring: "typescript",
          packageManager: "bun",
          deploy: false,
          yes: true,
        });
      } finally {
        process.chdir(previousCwd);
      }

      const projectDir = path.join(rootDir, appName);
      const prismaSourceDir = template === "turborepo" ? "packages/database/src" : "src/prisma";
      const composerSource = await readFile(
        path.join(projectDir, prismaSourceDir, "composer.ts"),
        "utf8",
      );
      const dbSource = await readFile(path.join(projectDir, prismaSourceDir, "db.ts"), "utf8");

      expect(composerSource).toContain(
        'import type { Contract } from "./generated/contract.d.ts";',
      );
      expect(dbSource).toContain('import type { Contract } from "./generated/contract.d.ts";');
      expect(
        await pathExists(path.join(projectDir, prismaSourceDir, "generated/contract.json")),
      ).toBe(true);
      expect(
        await pathExists(path.join(projectDir, prismaSourceDir, "generated/contract.d.ts")),
      ).toBe(true);
      expect(await pathExists(path.join(projectDir, "prisma.config.ts"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "migrations/app"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "migrations/app/refs/production.json"))).toBe(
        true,
      );
      expect(
        await pathExists(
          path.join(projectDir, ".agents/skills/prisma-composer-core-concepts/SKILL.md"),
        ),
      ).toBe(true);
      expect(
        await pathExists(
          path.join(projectDir, ".claude/skills/prisma-composer-core-concepts/SKILL.md"),
        ),
      ).toBe(true);

      await runCommand(projectDir, ["bun", "run", "build"]);
      await runCommand(projectDir, ["bunx", "tsc", "--noEmit"]);
      if (template === "turborepo") {
        await runCommand(projectDir, ["bun", "run", "typecheck"]);
        const serverDir = path.join(projectDir, "apps/server");
        expect(await readdir(path.join(serverDir, "dist"))).toEqual(["server.mjs"]);
        expect(await verifyBuiltServer(serverDir, 46_150, 200)).toBe("Hello World!");
        if (process.platform !== "win32") await verifyComposerDev(projectDir, "/users");
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "builds every raw Node template with tsdown",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-tsdown-npm-e2e-"));
      tempRoots.push(rootDir);

      for (const [index, template] of (["minimal", "hono", "elysia", "nest"] as const).entries()) {
        const projectName = `${template}-npm-app`;
        const projectDir = path.join(rootDir, projectName);
        await mkdir(projectDir);
        await scaffoldCreateTemplate({
          projectDir,
          projectName,
          template,
          provider: "postgres",
          authoring: "psl",
          packageManager: "npm",
        });
        await writePrismaDependencies("postgres", "npm", "psl", projectDir);
        await writeCreateTemplateDependencies({ template, packageManager: "npm", projectDir });
        await writeFile(path.join(projectDir, "src/prisma/contract.prisma"), TEST_PSL_CONTRACT);
        const packageJson = JSON.parse(
          await readFile(path.join(projectDir, "package.json"), "utf8"),
        ) as Record<string, any>;

        expect(packageJson.scripts.build).toBe("tsdown");
        expect(packageJson.devDependencies.tsdown).toBeDefined();
        expect(packageJson.devDependencies.esbuild).toBeUndefined();
        expect(await pathExists(path.join(projectDir, "tsdown.config.ts"))).toBe(true);

        await runCommand(projectDir, ["bun", "install", "--ignore-scripts"]);
        await runCommand(projectDir, ["npm", "run", "contract:emit"]);
        await runCommand(projectDir, ["npm", "run", "build"]);
        expect(await readdir(path.join(projectDir, "dist"))).toEqual(["server.mjs"]);
        await verifyBuiltServer(projectDir, 46_100 + index, template === "minimal" ? 500 : 200);
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "creates a hono-service app that runs on a local Prisma Postgres without Composer",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-service-e2e-"));
      tempRoots.push(rootDir);
      const projectName = `service-npm-${process.pid}`;
      const { result, exitCode } = await runCreatePrismaJson(rootDir, [
        projectName,
        "--template",
        "hono-service",
        "--authoring",
        "psl",
        "--package-manager",
        "npm",
        "--skills",
        "none",
        "--no-deploy",
        "--json",
      ]);
      expect(result).toMatchObject({
        ok: true,
        project: { template: "hono-service", databaseProvider: "postgres" },
      });
      expect(exitCode).toBe(0);

      const projectDir = path.join(rootDir, projectName);
      for (const composerFile of ["module.ts", "service.ts", "src/prisma/composer.ts"]) {
        expect(await pathExists(path.join(projectDir, composerFile))).toBe(false);
      }
      const packageJson = JSON.parse(
        await readFile(path.join(projectDir, "package.json"), "utf8"),
      ) as Record<string, any>;
      expect(packageJson.dependencies["@prisma/composer"]).toBeUndefined();
      expect(packageJson.scripts.dev).toBe("tsx watch src/dev.ts");

      await runCommand(projectDir, ["npm", "run", "build"]);
      expect(await readdir(path.join(projectDir, "dist"))).toEqual(["server.mjs"]);
      await runCommand(projectDir, ["npx", "tsc", "--noEmit"]);

      // Run the dev entry without tsx's watcher, so killing the process stops the app and
      // its database. The app listens on its default port: @prisma/dev also reads PORT
      // when it picks its own ports.
      const { PORT: _port, ...devEnv } = appEnv;
      const child = Bun.spawn({
        cmd: ["node", "--import", "tsx", "src/dev.ts"],
        cwd: projectDir,
        env: {
          ...devEnv,
          PATH: `${path.join(projectDir, "node_modules/.bin")}${path.delimiter}${devEnv.PATH ?? ""}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const output = Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      let failure: unknown;
      try {
        const response = await fetchUntilReady("http://127.0.0.1:3000/users", Date.now() + 90_000);
        expect(response.status).toBe(200);
        const users = (await response.json()) as Array<{ name: string }>;
        expect(users.map((user) => user.name)).toEqual(["Alice", "Bob", "Carol"]);
      } catch (error) {
        failure = error;
      } finally {
        child.kill();
        await child.exited;
      }
      if (failure) {
        const [stdout, stderr] = await output;
        throw new Error(`The dev entry did not serve /users.\n${stdout}\n${stderr}`, {
          cause: failure,
        });
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "installs a MongoDB app with npm and runs it against MongoDB",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-mongo-npm-e2e-"));
      tempRoots.push(rootDir);
      const { result, exitCode } = await runCreatePrismaJson(rootDir, [
        "mongo-npm-app",
        "--template",
        "minimal",
        "--provider",
        "mongodb",
        "--authoring",
        "psl",
        "--package-manager",
        "npm",
        "--no-deploy",
        "--json",
      ]);

      expect(result).toMatchObject({
        ok: true,
        project: { databaseProvider: "mongo", packageManager: "npm" },
        deployment: null,
      });
      expect(exitCode).toBe(0);

      const projectDir = path.join(rootDir, "mongo-npm-app");
      const packageJson = JSON.parse(
        await readFile(path.join(projectDir, "package.json"), "utf8"),
      ) as Record<string, any>;
      expect(packageJson.overrides?.alchemy).toBeUndefined();
      const installedDriver = JSON.parse(
        await readFile(path.join(projectDir, "node_modules/mongodb/package.json"), "utf8"),
      ) as { version: string };
      expect(installedDriver.version).toMatch(/^7\./);
      expect(
        await pathExists(path.join(projectDir, "node_modules/alchemy/node_modules/mongodb")),
      ).toBe(false);

      await runCommand(projectDir, ["npm", "run", "contract:emit"]);
      await runCommand(projectDir, ["npm", "run", "build"]);
      await runCommand(projectDir, ["npx", "tsc", "--noEmit"]);

      const mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      try {
        const body = await verifyBuiltServer(projectDir, 46_160, 200, {
          DATABASE_URL: mongod.getUri("app"),
        });
        const { users } = JSON.parse(body) as { users: Array<{ name: string }> };
        expect(users.map((user) => user.name)).toEqual(["Alice", "Bob", "Carol"]);
      } finally {
        await mongod.stop();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "generates and checks a minimal Deno Prisma Postgres app",
    async () => {
      const rootDir = await mkdtemp(path.join(tmpdir(), "create-prisma-deno-e2e-"));
      tempRoots.push(rootDir);
      const previousCwd = process.cwd();
      process.chdir(rootDir);
      try {
        await runCreateCommand({
          name: "deno-app",
          template: "minimal",
          provider: "postgres",
          authoring: "psl",
          packageManager: "deno",
          deploy: false,
          yes: true,
        });
      } finally {
        process.chdir(previousCwd);
      }

      const projectDir = path.join(rootDir, "deno-app");
      const packageJson = JSON.parse(
        await readFile(path.join(projectDir, "package.json"), "utf8"),
      ) as Record<string, any>;
      const configSource = await readFile(path.join(projectDir, "prisma.config.ts"), "utf8");
      const dbSource = await readFile(path.join(projectDir, "src/prisma/db.ts"), "utf8");

      expect(await pathExists(path.join(projectDir, "deno.json"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "src/prisma/contract.json"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "src/prisma/contract.d.ts"))).toBe(true);
      expect(await pathExists(path.join(projectDir, "prisma-8.md"))).toBe(false);
      expect(await pathExists(path.join(projectDir, "prisma-next.md"))).toBe(false);
      expect(await pathExists(path.join(projectDir, "module.ts"))).toBe(false);
      expect(await pathExists(path.join(projectDir, "service.ts"))).toBe(false);
      expect(await pathExists(path.join(projectDir, "prisma-next.config.ts"))).toBe(false);
      expect(configSource).toContain("dotenv/config");
      expect(dbSource).toContain('Deno.env.get("DATABASE_URL")');
      expect(packageJson.scripts).toMatchObject({
        build: "deno check src/index.ts",
        dev: "deno run -A --env-file=.env --watch src/index.ts",
      });
      expect(packageJson.scripts.deploy).toBeUndefined();

      await runCommand(projectDir, ["deno", "task", "build"]);
    },
    TEST_TIMEOUT,
  );
});
