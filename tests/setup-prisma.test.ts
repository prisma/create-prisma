import { describe, expect, test } from "bun:test";
import { Effect, FileSystem } from "effect";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runCreateCommandEffect } from "../src/commands/create";
import { applicationRuntime } from "../src/runtime";
import {
  CommandExecutionError,
  CommandRunner,
  type CommandSpec,
} from "../src/services/command-runner";
import {
  createBaselineMigration,
  initializeAgentSkills,
  runPrismaInit,
} from "../src/tasks/prisma-setup/commands";
import { runPrismaJsonResultEffect } from "../src/tasks/prisma-cli";
import { deploymentPromptNote } from "../src/tasks/prisma-setup/context";
import { buildNextSteps } from "../src/tasks/prisma-setup/presentation";
import type { PrismaSetupContext } from "../src/tasks/prisma-setup/types";
import { collectPrismaSetupContext } from "../src/tasks/setup-prisma";
import {
  ormInitResult,
  prismaFailure,
  prismaSuccess,
  resultSchemaFor,
  schemaErrors,
  skillsInitResult,
} from "./prisma-json";

const initContract = `// use prisma-8

capabilities {
  +postgres18 // the newest version\r

  +postgresDriver
}

model User {
  id Int @id
}

model Post {
  id Int @id
}
`;
const sampleModelsComment =
  '// Sample models. To replace them, follow "Replace the sample models" in the project\'s README.md.\n';

async function writeInitContract(projectDir: string, contract = initContract) {
  await mkdir(path.join(projectDir, "src/prisma"), { recursive: true });
  await writeFile(path.join(projectDir, "src/prisma/contract.prisma"), contract);
}

async function withTempProject<T>(run: (projectDir: string) => Promise<T>): Promise<T> {
  const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-setup-"));
  try {
    return await run(projectDir);
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
}

test("writes pnpm build permissions before the first dependency installation", async () => {
  await withTempProject(async (projectDir) => {
    let installChecked = false;
    const result = await applicationRuntime.runPromise(
      runCreateCommandEffect({
        name: path.relative(process.cwd(), path.join(projectDir, "next-app")),
        template: "next",
        packageManager: "pnpm",
        json: true,
        deploy: false,
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.die("Unexpected unchecked command"),
          runChecked: (spec) =>
            Effect.gen(function* () {
              expect(spec.command).toBe("pnpm");
              if (spec.args[0] === "--version") {
                return { exitCode: 0, stdout: "11.21.0\n", stderr: "" };
              }
              expect(spec.args).toEqual(["install"]);
              const fs = yield* FileSystem.FileSystem;
              const config = yield* fs
                .readFileString(path.join(spec.cwd, "pnpm-workspace.yaml"))
                .pipe(Effect.orDie);
              for (const dependency of [
                "esbuild",
                "msgpackr-extract",
                "workerd",
                "sharp",
                "unrs-resolver",
              ]) {
                expect(config).toContain(`  ${dependency}: true`);
              }
              installChecked = true;
              return yield* new CommandExecutionError({
                command: spec.command,
                args: [...spec.args],
                exitCode: 1,
                stdout: "",
                stderr: "Stopped before installing test dependencies",
              });
            }),
        }),
      ),
    );
    expect(installChecked).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { stage: "install_dependencies" } });
  });
});

test("declares the npm version it detected in the generated package.json", async () => {
  await withTempProject(async (projectDir) => {
    let installChecked = false;
    const result = await applicationRuntime.runPromise(
      runCreateCommandEffect({
        name: path.relative(process.cwd(), path.join(projectDir, "app")),
        template: "minimal",
        packageManager: "npm",
        json: true,
        deploy: false,
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.die("Unexpected unchecked command"),
          runChecked: (spec) =>
            Effect.gen(function* () {
              if (spec.args[0] === "--version") {
                return { exitCode: 0, stdout: "11.6.2-pre.1\n", stderr: "" };
              }
              expect(spec.args).toEqual(["install"]);
              const fs = yield* FileSystem.FileSystem;
              const packageJson = yield* fs
                .readFileString(path.join(spec.cwd, "package.json"))
                .pipe(Effect.orDie);
              expect(JSON.parse(packageJson).packageManager).toBe("npm@11.6.2-pre.1");
              installChecked = true;
              return yield* new CommandExecutionError({
                command: spec.command,
                args: [...spec.args],
                exitCode: 1,
                stdout: "",
                stderr: "Stopped before installing test dependencies",
              });
            }),
        }),
      ),
    );
    expect(installChecked).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { stage: "install_dependencies" } });
  });
});

test("adds the peers Yarn does not install before the first dependency installation", async () => {
  await withTempProject(async (projectDir) => {
    let installChecked = false;
    const result = await applicationRuntime.runPromise(
      runCreateCommandEffect({
        name: path.relative(process.cwd(), path.join(projectDir, "app")),
        template: "minimal",
        packageManager: "yarn",
        json: true,
        deploy: false,
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.die("Unexpected unchecked command"),
          runChecked: (spec) =>
            Effect.gen(function* () {
              expect(spec.command).toBe("yarn");
              if (spec.args[0] === "--version") {
                return { exitCode: 0, stdout: "4.12.0\n", stderr: "" };
              }
              expect(spec.args[0]).toBe("install");
              const fs = yield* FileSystem.FileSystem;
              const packageJson = JSON.parse(
                yield* fs.readFileString(path.join(spec.cwd, "package.json")).pipe(Effect.orDie),
              );
              expect(Object.keys(packageJson.dependencies)).toEqual(
                expect.arrayContaining([
                  "effect",
                  "@prisma/cli-engine",
                  "@prisma/management-api-sdk",
                ]),
              );
              installChecked = true;
              return yield* new CommandExecutionError({
                command: spec.command,
                args: [...spec.args],
                exitCode: 1,
                stdout: "",
                stderr: "Stopped before installing test dependencies",
              });
            }),
        }),
      ),
    );
    expect(installChecked).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { stage: "install_dependencies" } });
  });
});

test("rejects a missing package manager before writing project files", async () => {
  await withTempProject(async (projectDir) => {
    const targetDirectory = path.join(projectDir, "app");
    const result = await applicationRuntime.runPromise(
      runCreateCommandEffect({
        name: path.relative(process.cwd(), targetDirectory),
        template: "minimal",
        packageManager: "bun",
        json: true,
        deploy: false,
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.die("Unexpected unchecked command"),
          runChecked: (spec) =>
            Effect.fail(
              new CommandExecutionError({
                command: spec.command,
                args: [...spec.args],
                stdout: "",
                stderr: "",
                childProcessFailure: "command_not_found",
              }),
            ),
        }),
      ),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { stage: "validate_input", message: expect.stringContaining("--package-manager") },
    });
    expect(existsSync(targetDirectory)).toBe(false);
  });
});

describe("Prisma setup commands", () => {
  test("reports the failure of an envelope that is not ok, with its code and why", async () => {
    const run = () =>
      Effect.succeed({
        exitCode: 2,
        stderr: "",
        stdout: prismaFailure(
          "orm.init",
          {
            code: "CLI.INIT_EMIT_FAILED",
            summary: "Failed to emit contract",
            why: "CONTRACT.VALIDATION_FAILED: storage.ref is missing",
          },
          { stream: true },
        ),
      });
    const error = await applicationRuntime.runPromise(
      runPrismaJsonResultEffect({
        packageManager: "bun",
        projectDir: process.cwd(),
        args: ["orm", "init"],
      }).pipe(Effect.provideService(CommandRunner, { run, runChecked: run }), Effect.flip),
    );
    expect(error).toMatchObject({ code: "CLI.INIT_EMIT_FAILED", command: "orm.init", exitCode: 2 });
    expect(error.message).toContain("CONTRACT.VALIDATION_FAILED: storage.ref is missing");
  });

  test.each([
    { source: "stdout", stdout: "DATABASE_URL=postgres://user:secret@localhost/db", stderr: "" },
    { source: "stderr", stdout: "", stderr: "DATABASE_URL=postgres://user:secret@localhost/db" },
    {
      source: "output that is not an envelope",
      stdout: JSON.stringify({ ok: false }),
      stderr: "DATABASE_URL=postgres://user:secret@localhost/db",
    },
    {
      source: "structured error",
      stdout: prismaFailure("init", {
        code: "CLI.CONNECTION_FAILED",
        summary: "Connection failed",
        why: "DATABASE_URL=postgres://user:secret@localhost/db",
      }),
      stderr: "Authorization: Bearer private-token",
    },
  ])("redacts stored errors from $source", async ({ stdout, stderr }) => {
    const error = await applicationRuntime.runPromise(
      runPrismaJsonResultEffect({
        packageManager: "npm",
        projectDir: process.cwd(),
        args: ["init", "--yes"],
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.succeed({ exitCode: 2, stdout, stderr }),
          runChecked: () => Effect.die("Expected structured Prisma execution"),
        }),
        Effect.flip,
      ),
    );
    expect(error).toMatchObject({ exitCode: 2, message: expect.stringContaining("<redacted>") });
    expect(JSON.stringify(error)).not.toContain("user:secret");
    expect(JSON.stringify(error)).not.toContain("private-token");
    if (stderr) expect(error).toMatchObject({ stderr: expect.stringContaining("<redacted>") });
  });

  test("keeps package-manager errors when Prisma cannot start", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm" },
        { projectDir },
      );
      const message = "ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile";
      const error = await applicationRuntime.runPromise(
        initializeAgentSkills(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: () => Effect.succeed({ exitCode: 1, stdout: message, stderr: "" }),
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
          Effect.flip,
        ),
      );
      expect(error).toMatchObject({ message, exitCode: 1 });
    });
  });

  test("runs no prisma init when no agent skills are wanted", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "npm", skills: "none" },
        { projectDir },
      );
      await applicationRuntime.runPromise(
        initializeAgentSkills(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: () => Effect.die("prisma init must not run when no agents are wanted"),
            runChecked: () => Effect.die("prisma init must not run when no agents are wanted"),
          }),
        ),
      );
    });
  });

  test("passes the chosen agents to prisma init", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "npm", skills: "claude,cursor" },
        { projectDir },
      );
      const commands: CommandSpec[] = [];
      await applicationRuntime.runPromise(
        initializeAgentSkills(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: (spec: CommandSpec) => {
              commands.push(spec);
              return Effect.succeed({
                exitCode: 0,
                stdout: prismaSuccess("init", skillsInitResult),
                stderr: "",
              });
            },
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
        ),
      );
      expect(commands).toHaveLength(1);
      expect(commands[0]?.args).toEqual(
        expect.arrayContaining(["init", "--yes", "--skills=claude,cursor"]),
      );
    });
  });

  test("grants overwrite consent only with explicit force", async () => {
    await withTempProject(async (root) => {
      const projectDir = path.join(root, "retry app");
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "npm" },
        { projectDir },
      );
      await writeInitContract(projectDir);
      const commands: CommandSpec[] = [];
      const runner = {
        run: (spec: CommandSpec) => {
          commands.push(spec);
          return Effect.succeed({
            exitCode: 0,
            stdout: spec.args.includes("orm")
              ? prismaSuccess("orm.init", ormInitResult)
              : prismaSuccess("init", skillsInitResult),
            stderr: "",
          });
        },
        runChecked: () => Effect.die("Expected structured Prisma execution"),
      };
      await applicationRuntime.runPromise(
        Effect.gen(function* () {
          yield* runPrismaInit(context, projectDir);
          yield* runPrismaInit(context, projectDir, true);
          yield* initializeAgentSkills(context, projectDir);
        }).pipe(Effect.provideService(CommandRunner, runner)),
      );
      expect(commands[0]?.args).not.toContain("--confirm");
      expect(commands[1]?.args).toContain("--confirm");
      expect(commands[1]?.args[commands[1].args.indexOf("--confirm") + 1]).toBe("retry app");
      expect(commands[0]?.args).toContain("--json");
      expect(commands[0]?.env?.CI).toBe("1");
      expect(commands[2]?.args.slice(-5)).toEqual([
        "init",
        "--yes",
        "--skills=claude,cursor,agents,devin",
        "--json",
        "--no-interactive",
      ]);
      expect(commands[2]?.args.filter((arg) => arg === "--no-interactive")).toHaveLength(1);
    });
  });

  test("sets a new Postgres schema's capabilities to PostgreSQL 17, which Prisma Postgres runs", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        {
          json: true,
          deploy: false,
          packageManager: "npm",
          provider: "postgres",
          authoring: "psl",
        },
        { projectDir },
      );
      const runner = {
        run: () =>
          Effect.succeed({
            exitCode: 0,
            stdout: prismaSuccess("orm.init", ormInitResult),
            stderr: "",
          }),
        runChecked: () => Effect.die("Expected structured Prisma execution"),
      };
      const init = runPrismaInit(context, projectDir).pipe(
        Effect.provideService(CommandRunner, runner),
      );

      await writeInitContract(projectDir);
      await applicationRuntime.runPromise(init);
      expect(await readFile(path.join(projectDir, "src/prisma/contract.prisma"), "utf8")).toBe(
        initContract
          .replace("+postgres18", "+postgres17")
          .replace("model User", `${sampleModelsComment}model User`),
      );

      await writeInitContract(projectDir, "// use prisma-8\n");
      const error = await applicationRuntime.runPromise(init.pipe(Effect.flip));
      expect(String(error)).toContain("has no PostgreSQL version in its capabilities block");
    });
  });

  test("leaves a MongoDB contract as prisma orm init wrote it", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "npm", provider: "mongo" },
        { projectDir },
      );
      await writeInitContract(projectDir);
      await applicationRuntime.runPromise(
        runPrismaInit(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: () =>
              Effect.succeed({
                exitCode: 0,
                stdout: prismaSuccess("orm.init", ormInitResult),
                stderr: "",
              }),
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
        ),
      );
      expect(await readFile(path.join(projectDir, "src/prisma/contract.prisma"), "utf8")).toBe(
        initContract,
      );
    });
  });

  test("labels the sample models of a TypeScript contract", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "npm", authoring: "typescript" },
        { projectDir },
      );
      const contractPath = path.join(projectDir, "src/prisma/contract.ts");
      const contract = `import { defineContract } from "@prisma/orm-postgres/contract-builder";

export const contract = defineContract({}, ({ field, model, type }) => {
  const User = model('User', { fields: { id: field.column(type.Uuid()).id() } });
  const Post = model('Post', { fields: { id: field.column(type.Uuid()).id() } });
  return { models: { User, Post } };
});
`;
      await mkdir(path.dirname(contractPath), { recursive: true });
      await writeFile(contractPath, contract);
      await applicationRuntime.runPromise(
        runPrismaInit(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: () =>
              Effect.succeed({
                exitCode: 0,
                stdout: prismaSuccess("orm.init", ormInitResult),
                stderr: "",
              }),
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
        ),
      );
      expect(await readFile(contractPath, "utf8")).toBe(
        contract.replace("  const User", `  ${sampleModelsComment}  const User`),
      );
    });
  });

  test.each([
    { run: runPrismaInit, command: "orm.init", code: "CLI.CONSENT_REQUIRED" },
    { run: initializeAgentSkills, command: "init", code: "CLI.CONFIG_SECTION_INVALID" },
  ])("preserves structured errors from $command", async ({ run, command, code }) => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm" },
        { projectDir },
      );
      const error = await applicationRuntime.runPromise(
        run(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run: () =>
              Effect.succeed({
                exitCode: 2,
                stdout: prismaFailure(
                  command,
                  { code, summary: "Setup rejected", why: "Explicit action is required" },
                  { stream: true },
                ),
                stderr: "",
              }),
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
          Effect.flip,
        ),
      );
      expect(error).toMatchObject({
        message: "Setup rejected: Explicit action is required",
        exitCode: 2,
        prismaCliCommand: command,
        prismaCliErrorCode: code,
      });
    });
  });
});

describe("createBaselineMigration", () => {
  const contractHash = "a".repeat(64);
  const migrationDir = "migrations/app/20261203000000_init";
  const npmRefSetAdvice = (directory: string) =>
    `Run \`npm exec --offline --yes=false -- prisma migration ref set production ${directory}\` before deploying.`;
  const plan = (result: object) => ({
    appliedStatements: [],
    changedStorageEntities: [],
    emittedExtensionMigrations: [],
    noOp: false,
    operations: [],
    temporaryValues: [],
    ...result,
  });
  const refSet = prismaSuccess("migration.ref.set", {
    ref: { name: "production", hash: contractHash, invariants: [] },
    addedInvariants: [],
  });
  const offContractPlan = (result: object) => {
    expect(schemaErrors(resultSchemaFor("migration.plan"), plan(result))).toBeDefined();
    return JSON.stringify({
      formatVersion: 1,
      ok: true,
      commandId: "migration.plan",
      exitCode: 0,
      result: plan(result),
      diagnostics: [],
      nextActions: [],
    });
  };

  const runWith = async (
    respond: (args: readonly string[]) => { exitCode: number; stdout: string },
  ) =>
    withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, deploy: false, provider: "postgres", packageManager: "npm" },
        { projectDir },
      );
      const commands: CommandSpec[] = [];
      const run = (spec: CommandSpec) => {
        commands.push(spec);
        return Effect.succeed({ ...respond(spec.args), stderr: "" });
      };
      const outcome = await applicationRuntime.runPromise(
        createBaselineMigration(context, projectDir).pipe(
          Effect.provideService(CommandRunner, {
            run,
            runChecked: () => Effect.die("Expected structured Prisma execution"),
          }),
          Effect.exit,
        ),
      );
      return { commands, outcome };
    });

  const planResponse = (stdout: string) => (args: readonly string[]) =>
    args.includes("plan") ? { exitCode: 0, stdout } : { exitCode: 0, stdout: refSet };

  test("points the production ref at the contract the baseline migration ends at", async () => {
    const { commands, outcome } = await runWith(
      planResponse(prismaSuccess("migration.plan", plan({ to: contractHash, path: migrationDir }))),
    );
    expect(outcome._tag).toBe("Success");
    expect(commands).toHaveLength(2);
    expect(commands[0]?.args).toEqual(
      expect.arrayContaining(["migration", "plan", "--name", "init"]),
    );
    expect(commands[1]?.args).toEqual(
      expect.arrayContaining(["migration", "ref", "set", "production", contractHash]),
    );
  });

  test("fails with the command to finish when the plan reports no contract", async () => {
    const { commands, outcome } = await runWith(
      planResponse(offContractPlan({ path: migrationDir })),
    );
    expect(commands).toHaveLength(1);
    expect(outcome._tag).toBe("Failure");
    expect(JSON.stringify(outcome)).toContain(npmRefSetAdvice(migrationDir));
  });

  test("keeps the reported directory when the plan's result cannot be read", async () => {
    const { commands, outcome } = await runWith(
      planResponse(offContractPlan({ to: 42, path: migrationDir })),
    );
    expect(commands).toHaveLength(1);
    expect(outcome._tag).toBe("Failure");
    const failure = JSON.stringify(outcome);
    expect(failure).toContain(`The baseline migration was written to ${migrationDir}`);
    expect(failure).toContain(npmRefSetAdvice(migrationDir));
  });

  test("does not claim a migration was written when the plan reports no directory", async () => {
    const { commands, outcome } = await runWith(planResponse(offContractPlan({ to: 42 })));
    expect(commands).toHaveLength(1);
    expect(outcome._tag).toBe("Failure");
    const failure = JSON.stringify(outcome);
    expect(failure).not.toContain("was written");
    expect(failure).toContain(npmRefSetAdvice("<the migration directory under migrations/app>"));
  });

  test("fails with the command to finish when setting the ref fails", async () => {
    const { outcome } = await runWith((args) =>
      args.includes("plan")
        ? {
            exitCode: 0,
            stdout: prismaSuccess(
              "migration.plan",
              plan({ to: contractHash, baselinePath: migrationDir }),
              { stream: true },
            ),
          }
        : {
            exitCode: 2,
            stdout: prismaFailure("migration.ref.set", {
              code: "MIGRATION.UNKNOWN_CONTRACT",
              summary: "Unknown contract",
            }),
          },
    );
    expect(outcome._tag).toBe("Failure");
    const failure = JSON.stringify(outcome);
    expect(failure).toContain("Unknown contract");
    expect(failure).toContain("MIGRATION.UNKNOWN_CONTRACT");
    expect(failure).toContain(npmRefSetAdvice(migrationDir));
  });
});

describe("collectPrismaSetupContext", () => {
  test("--yes uses Prisma Postgres defaults without deploying", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, packageManager: "bun" },
        { projectDir },
      );

      expect(context).toMatchObject({
        databaseProvider: "postgres",
        authoring: "psl",
        packageManager: "bun",
        skillAgents: ["claude", "cursor", "agents", "devin"],
        shouldDeploy: false,
        shouldPromptForWorkspace: false,
      });
    });
  });

  test("--json is non-interactive and deploys with Prisma Postgres defaults", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, packageManager: "bun" },
        { projectDir },
      );

      expect(context).toMatchObject({
        json: true,
        databaseProvider: "postgres",
        authoring: "psl",
        packageManager: "bun",
        shouldDeploy: true,
        shouldPromptForWorkspace: false,
      });
      expect(context?.output).not.toBe(process.stdout);
    });
  });

  test("--json honors an explicit deployment opt-out", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, packageManager: "bun", deploy: false },
        { projectDir },
      );

      expect(context?.shouldDeploy).toBe(false);
    });
  });

  test("honors an explicit immediate deployment", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, packageManager: "pnpm", deploy: true },
        { projectDir },
      );
      expect(context?.shouldDeploy).toBe(true);
    });
  });

  test("preserves an explicit workspace for unattended deployment", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        {
          yes: true,
          packageManager: "pnpm",
          deploy: true,
          workspace: "workspace_123",
        },
        { projectDir },
      );
      expect(context).toMatchObject({
        shouldPromptForWorkspace: false,
        workspace: "workspace_123",
      });
    });
  });

  test("allows workspace selection during an interactive deployment", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        {
          provider: "postgres",
          authoring: "psl",
          packageManager: "bun",
          skills: "claude",
          deploy: true,
        },
        { projectDir },
      );
      expect(context.shouldPromptForWorkspace).toBe(true);
    });
  });

  test("--skills none records that no agent skills are wanted", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, packageManager: "npm", skills: "none" },
        { projectDir },
      );
      expect(context.skillAgents).toEqual([]);
    });
  });

  test("--skills keeps the listed agents in order without duplicates", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, packageManager: "npm", skills: "cursor, claude,cursor" },
        { projectDir },
      );
      expect(context.skillAgents).toEqual(["cursor", "claude"]);
    });
  });

  test.each([
    { skills: "zed", fragment: "'zed'" },
    { skills: "none,claude", fragment: "cannot be combined" },
    { skills: ",", fragment: "no agent names" },
  ])("rejects --skills $skills before touching the target", async ({ skills, fragment }) => {
    await withTempProject(async (projectDir) => {
      const result = await applicationRuntime.runPromise(
        runCreateCommandEffect({
          name: path.relative(process.cwd(), path.join(projectDir, "bad-skills-app")),
          template: "minimal",
          packageManager: "npm",
          json: true,
          deploy: false,
          skills,
        }).pipe(
          Effect.provideService(CommandRunner, {
            run: () => Effect.die("No command may run with an invalid --skills value"),
            runChecked: () => Effect.die("No command may run with an invalid --skills value"),
          }),
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        error: { stage: "collect_context", message: expect.stringContaining(fragment) },
      });
    });
  });

  test("keeps MongoDB as an explicit provider option", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { yes: true, provider: "mongo", packageManager: "npm" },
        { projectDir },
      );
      expect(context?.databaseProvider).toBe("mongo");
    });
  });
});

describe("deployment offer", () => {
  const setupContext = (overrides: Partial<PrismaSetupContext>): PrismaSetupContext => ({
    projectDir: "/tmp/app",
    verbose: false,
    json: false,
    output: process.stdout,
    databaseProvider: "postgres",
    authoring: "psl",
    packageManager: "npm",
    skillAgents: [],
    shouldDeploy: false,
    shouldPromptForWorkspace: true,
    ...overrides,
  });
  const deployStep = (context: PrismaSetupContext) =>
    buildNextSteps(context, {}).find((step) => step.command === "npm run deploy");

  test("explains what deploying a PostgreSQL app creates", () => {
    expect(deploymentPromptNote("postgres")).toBe(
      "Deploying creates a hosted Prisma Postgres database and puts your app live on Prisma Compute. Needs a Prisma account; you'll sign in if you aren't already.",
    );
    expect(deploymentPromptNote("mongo")).not.toContain("Prisma Postgres");
  });

  test("the deploy next step names the database it creates when the app is not deployed yet", () => {
    expect(deployStep(setupContext({}))?.description).toBe(
      "Build the app, create its hosted Prisma Postgres database, and deploy it to Prisma Compute.",
    );
    expect(deployStep(setupContext({ shouldDeploy: true }))?.description).toBe(
      "Build and deploy the app with Prisma Composer.",
    );
    expect(deployStep(setupContext({ databaseProvider: "mongo" }))?.description).toBe(
      "Build and deploy the app with Prisma Composer.",
    );
  });
});
