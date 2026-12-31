import { log } from "@clack/prompts";
import { Effect, Option, Predicate, Schema } from "effect";
import path from "node:path";

import { getCreatePrismaSourceDir } from "../../templates/render-create-template";
import type {
  AuthoringStyle,
  CreateTemplate,
  DatabaseProvider,
  PackageManager,
  PrismaSetupCommandInput,
} from "../../types";
import { PRISMA_POSTGRES_VERSION } from "../../constants/db-packages";
import { PRISMA_PLATFORM_CLI_PACKAGE } from "../../constants/dependencies";
import { CreateCancellationError } from "../../create-outcome";
import { CommandExecutionError } from "../../services/command-runner";
import {
  getLocalPackageBinaryArgs,
  getLocalPackageBinaryCommand,
  getPackageExecutionArgs,
} from "../../utils/package-manager";
import { redactSecrets } from "../../utils/errors";
import {
  decodePrismaCommandResult,
  isPrismaCliCancellation,
  PrismaCliCommandError,
  runPrismaJsonResultEffect,
  runPrismaJsonEnvelopeEffect,
} from "../prisma-cli";
import { labelSampleModels, setContractPostgresVersion } from "./project-files";
import type { PrismaSetupContext } from "./types";
import type { ExistingAppContext } from "../../commands/create-context";

const getContractPath = (authoring: AuthoringStyle, template: CreateTemplate) =>
  `${getCreatePrismaSourceDir(template)}/contract${authoring === "typescript" ? ".ts" : ".prisma"}`;

const getInitTarget = (provider: DatabaseProvider) =>
  provider === "mongo" ? ("mongodb" as const) : ("postgres" as const);

export const getExistingPrismaInitArgs = (input: PrismaSetupCommandInput): string[] => [
  "orm",
  "init",
  ...(input.provider ? ["--target", getInitTarget(input.provider)] : []),
  ...(input.authoring ? ["--authoring", input.authoring] : []),
  ...(input.skipInstall === true ? ["--skip-install"] : []),
];

export const runExistingPrismaInit = Effect.fn("PrismaSetup.initExisting")(function* (
  context: ExistingAppContext,
  input: PrismaSetupCommandInput,
) {
  // Run the same pinned CLI the starters use, so `bun run check:pins` and the
  // release bump decide which Prisma version adds the ORM to an existing app.
  return yield* runPrismaJsonEnvelopeEffect({
    packageManager: context.packageManager,
    projectDir: context.targetDirectory,
    cliPackage: PRISMA_PLATFORM_CLI_PACKAGE,
    args: getExistingPrismaInitArgs(input),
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
  // Nothing is installed on the scaffold-only path, so the CLI is fetched on demand.
  const cliPackage = context.skipInstall ? PRISMA_PLATFORM_CLI_PACKAGE : undefined;
  const invocation = cliPackage
    ? getPackageExecutionArgs(context.packageManager, [cliPackage, ...args])
    : getLocalPackageBinaryArgs(context.packageManager, "prisma", args);
  yield* Effect.sync(() => {
    if (context.verbose) {
      log.step([invocation.command, ...invocation.args].join(" "), { output: context.output });
    }
  });
  return yield* runPrismaJsonResultEffect({
    packageManager: context.packageManager,
    projectDir,
    args,
    ...(cliPackage ? { cliPackage } : {}),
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
  if (context.databaseProvider !== "postgres") return;
  const contractPath = path.join(projectDir, getContractPath(context.authoring, template));
  if (context.authoring === "psl") {
    yield* setContractPostgresVersion(contractPath, PRISMA_POSTGRES_VERSION);
  }
  yield* labelSampleModels(contractPath);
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
  to: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  baselinePath: Schema.optionalKey(Schema.String),
});

type MigrationPlanResult = typeof MigrationPlanResultSchema.Type;

const ReportedMigrationDirSchema = Schema.Struct({
  path: Schema.optionalKey(Schema.Unknown),
  baselinePath: Schema.optionalKey(Schema.Unknown),
});

const findReportedMigrationDir = (result: unknown): string | undefined => {
  const reported = Option.getOrUndefined(
    Schema.decodeUnknownOption(ReportedMigrationDirSchema)(result),
  );
  return [reported?.path, reported?.baselinePath].find(Predicate.isString);
};

const withProductionRefAdvice = (
  error: PrismaCliCommandError | CommandExecutionError,
  packageManager: PackageManager,
  migrationDir: string | undefined,
) =>
  new PrismaCliCommandError({
    message: [
      error.message,
      migrationDir
        ? `The baseline migration was written to ${migrationDir}, but the production ref was not set.`
        : "The production ref was not set.",
      `Run \`${getLocalPackageBinaryCommand(packageManager, "prisma", ["migration", "ref", "set", "production", migrationDir ?? "<the migration directory under migrations/app>"])}\` before deploying.`,
    ].join("\n"),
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
  const migrationDir = plan.path ?? plan.baselinePath;
  if (plan.to === undefined) {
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
) {
  const result = yield* runPrismaCli(context, projectDir, ["migration", "plan", "--name", "init"]);
  const plan = yield* decodePrismaCommandResult(MigrationPlanResultSchema, result).pipe(
    Effect.mapError((error) =>
      withProductionRefAdvice(error, context.packageManager, findReportedMigrationDir(result)),
    ),
  );
  yield* setProductionMigrationRef(context, projectDir, plan);
});
