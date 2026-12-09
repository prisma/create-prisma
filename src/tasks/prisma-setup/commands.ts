import { log } from "@clack/prompts";
import { Effect, FileSystem, Schema } from "effect";
import path from "node:path";

import { getCreatePrismaSourceDir } from "../../templates/render-create-template";
import {
  type AuthoringStyle,
  type CreateTemplate,
  type DatabaseProvider,
  isServiceTemplate,
  type PackageManager,
  type PrismaSetupCommandInput,
} from "../../types";
import { PRISMA_PLATFORM_CLI_PACKAGE } from "../../constants/dependencies";
import { CreateCancellationError } from "../../create-outcome";
import { CommandExecutionError } from "../../services/command-runner";
import {
  getLocalPackageBinaryArgs,
  getLocalPackageBinaryCommand,
} from "../../utils/package-manager";
import { redactSecrets } from "../../utils/errors";
import {
  decodePrismaCommandResult,
  isPrismaCliCancellation,
  PrismaCliCommandError,
  runPrismaJsonCommandEffect,
} from "../prisma-cli";
import type { PrismaSetupContext } from "./types";
import type { ExistingAppContext } from "../../commands/create-context";

const getContractPath = (authoring: AuthoringStyle, template: CreateTemplate) =>
  `${getCreatePrismaSourceDir(template)}/contract${authoring === "typescript" ? ".ts" : ".prisma"}`;

const getInitTarget = (provider: DatabaseProvider) =>
  provider === "mongo" ? ("mongodb" as const) : ("postgres" as const);

export const runExistingPrismaInit = Effect.fn("PrismaSetup.initExisting")(function* (
  context: ExistingAppContext,
  input: PrismaSetupCommandInput,
) {
  // Run the same pinned CLI the starters use, so `bun run check:pins` and the
  // release bump decide which Prisma version adds the ORM to an existing app.
  return yield* runPrismaJsonCommandEffect({
    packageManager: context.packageManager,
    projectDir: context.targetDirectory,
    cliPackage: PRISMA_PLATFORM_CLI_PACKAGE,
    args: [
      "orm",
      "init",
      ...(input.provider ? ["--target", getInitTarget(input.provider)] : []),
      ...(input.authoring ? ["--authoring", input.authoring] : []),
    ],
    interactive: true,
  }).pipe(
    Effect.mapError((error) =>
      isPrismaCliCancellation(error)
        ? new CreateCancellationError({ stage: "initialize_prisma" })
        : error,
    ),
  );
});

export const runPrismaCli = Effect.fn("PrismaSetup.runCli")(function* (
  context: PrismaSetupContext,
  projectDir: string,
  args: string[],
) {
  const invocation = getLocalPackageBinaryArgs(context.packageManager, "prisma", args);
  yield* Effect.sync(() => {
    if (context.verbose) {
      log.step([invocation.command, ...invocation.args].join(" "), { output: context.output });
    }
  });
  return yield* runPrismaJsonCommandEffect({
    packageManager: context.packageManager,
    projectDir,
    args,
    env: { ...process.env, CI: "1" },
    ...(context.verbose
      ? {
          onStderrLine: (line: string) =>
            log.message(redactSecrets(line), { output: context.output }),
        }
      : {}),
  });
});

export const runPrismaInit = Effect.fn("PrismaSetup.init")(function* (
  context: PrismaSetupContext,
  projectDir: string,
  force = false,
  template: CreateTemplate = "minimal",
) {
  yield* runPrismaCli(context, projectDir, [
    "orm",
    "init",
    "--yes",
    ...(force ? ["--confirm", path.basename(projectDir).trim() || projectDir.trim()] : []),
    "--target",
    getInitTarget(context.databaseProvider),
    "--authoring",
    context.authoring,
    "--schema-path",
    getContractPath(context.authoring, template),
    "--skip-install",
  ]);
  if (context.packageManager === "deno") {
    const fs = yield* FileSystem.FileSystem;
    for (const primer of ["prisma-8.md", "prisma-next.md"]) {
      yield* fs.remove(path.join(projectDir, primer), { force: true });
    }
  }
});

export const initializeAgentSkills = Effect.fn("PrismaSetup.initializeSkills")(function* (
  context: PrismaSetupContext,
  projectDir: string,
) {
  if (context.skillAgents.length === 0) return;
  yield* runPrismaCli(context, projectDir, [
    "init",
    "--yes",
    `--skills=${context.skillAgents.join(",")}`,
  ]);
});

const MigrationPlanResultSchema = Schema.Struct({
  to: Schema.optionalKey(Schema.Unknown),
  dir: Schema.optionalKey(Schema.Unknown),
  baselineDir: Schema.optionalKey(Schema.Unknown),
});
type MigrationPlanResult = typeof MigrationPlanResultSchema.Type;

export const hasComposerModule = (
  context: Pick<PrismaSetupContext, "packageManager">,
  template: CreateTemplate,
) => context.packageManager !== "deno" && !isServiceTemplate(template);

const withProductionRefAdvice = (
  error: PrismaCliCommandError | CommandExecutionError,
  packageManager: PackageManager,
  migrationDir: string,
) =>
  new PrismaCliCommandError({
    message: `${error.message}\nThe baseline migration was written to ${migrationDir}, but the production ref was not set. Run \`${getLocalPackageBinaryCommand(packageManager, "prisma", ["migration", "ref", "set", "production", migrationDir])}\` before deploying.`,
    ...(error instanceof PrismaCliCommandError
      ? {
          ...(error.command === undefined ? {} : { command: error.command }),
          ...(error.code === undefined ? {} : { code: error.code }),
          ...(error.causeCode === undefined ? {} : { causeCode: error.causeCode }),
        }
      : {}),
    ...(error.stderr === undefined ? {} : { stderr: error.stderr }),
    ...(error.exitCode === undefined ? {} : { exitCode: error.exitCode }),
    ...(error.childProcessFailure === undefined
      ? {}
      : { childProcessFailure: error.childProcessFailure }),
  });

// module.ts migrates production to the `production` ref, so the scaffold creates it
// before the first deploy.
const setProductionMigrationRef = Effect.fn("PrismaSetup.setProductionRef")(function* (
  context: PrismaSetupContext,
  projectDir: string,
  plan: MigrationPlanResult,
) {
  const migrationDir =
    [plan.dir, plan.baselineDir].find((value) => typeof value === "string") ??
    "<the migration directory under migrations/app>";
  if (typeof plan.to !== "string") {
    return yield* withProductionRefAdvice(
      new PrismaCliCommandError({
        message:
          "prisma migration plan did not report the contract the baseline migration ends at.",
      }),
      context.packageManager,
      migrationDir,
    );
  }
  yield* runPrismaCli(context, projectDir, ["migration", "ref", "set", "production", plan.to]).pipe(
    Effect.mapError((error) =>
      withProductionRefAdvice(error, context.packageManager, migrationDir),
    ),
  );
});

export const createBaselineMigration = Effect.fn("PrismaSetup.createBaseline")(function* (
  context: PrismaSetupContext,
  projectDir: string,
  template: CreateTemplate,
) {
  const plan = yield* decodePrismaCommandResult(
    MigrationPlanResultSchema,
    yield* runPrismaCli(context, projectDir, ["migration", "plan", "--name", "init"]),
  );
  if (hasComposerModule(context, template)) {
    yield* setProductionMigrationRef(context, projectDir, plan);
  }
});
