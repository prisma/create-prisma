import { cancel, confirm, isCancel, log, select } from "@clack/prompts";
import { Effect, Schema } from "effect";
import path from "node:path";
import type { Writable } from "node:stream";

import { CreateCancellationError, CreateFailure } from "../../create-outcome";
import {
  agentSkillTargets,
  AuthoringStyleSchema,
  DatabaseProviderSchema,
  PackageManagerSchema,
  packageManagers,
  parseAgentSkillSelection,
  type AgentSkillTarget,
  type AuthoringStyle,
  type DatabaseProvider,
  type PackageManager,
  type PrismaSetupCommandInput,
} from "../../types";
import { resolveExecutionSettings } from "../../ui/output";
import { askQuestion } from "../../ui/prompt";
import { detectPackageManagerEffect } from "../../utils/package-manager";
import type { PrismaSetupContext } from "./types";

const DEFAULT_DATABASE_PROVIDER: DatabaseProvider = "postgres";
const DEFAULT_AUTHORING: AuthoringStyle = "psl";

const decodePromptValue = <A>(schema: Schema.Codec<A>, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      (cause) =>
        new CreateFailure({
          stage: "collect_context",
          reason: "invalid_input",
          message: cause.message,
          cause,
        }),
    ),
  );

const promptForDatabaseProvider = Effect.fn("Prompts.databaseProvider")(function* (
  output: Writable,
) {
  const value = yield* askQuestion(() =>
    select({
      message: "Select your database",
      initialValue: DEFAULT_DATABASE_PROVIDER,
      options: [
        { value: "postgres", label: "PostgreSQL", hint: "Prisma Postgres with Composer" },
        {
          value: "mongo",
          label: "MongoDB (Early Access)",
          hint: "Connect an existing MongoDB database",
        },
      ],
      output,
    }),
  );
  if (isCancel(value)) {
    yield* Effect.sync(() => cancel("Operation cancelled.", { output }));
    return yield* new CreateCancellationError({ stage: "database_provider" });
  }
  return yield* decodePromptValue(DatabaseProviderSchema, value);
});

const promptForAuthoringStyle = Effect.fn("Prompts.authoringStyle")(function* (output: Writable) {
  const value = yield* askQuestion(() =>
    select({
      message: "Choose contract authoring style",
      initialValue: DEFAULT_AUTHORING,
      options: [
        { value: "psl", label: "PSL", hint: "Prisma schema syntax" },
        { value: "typescript", label: "TypeScript", hint: "TypeScript contract builder" },
      ],
      output,
    }),
  );
  if (isCancel(value)) {
    yield* Effect.sync(() => cancel("Operation cancelled.", { output }));
    return yield* new CreateCancellationError({ stage: "authoring_style" });
  }
  return yield* decodePromptValue(AuthoringStyleSchema, value);
});

const packageManagerHint = (option: PackageManager, detected: PackageManager) => {
  const hints = {
    npm: "Node.js default",
    pnpm: "Fast, disk-efficient package manager",
    yarn: "Yarn package manager",
    bun: "Fast runtime and package manager",
  } satisfies Record<PackageManager, string>;
  return option === detected ? `Detected; ${hints[option]}` : hints[option];
};

const promptForPackageManager = Effect.fn("Prompts.packageManager")(function* (
  detected: PackageManager,
  output: Writable,
) {
  const value = yield* askQuestion(() =>
    select({
      message: "Choose package manager",
      initialValue: detected,
      options: packageManagers.map((packageManager) => ({
        value: packageManager,
        label: packageManager,
        hint: packageManagerHint(packageManager, detected),
      })),
      output,
    }),
  );
  if (isCancel(value)) {
    yield* Effect.sync(() => cancel("Operation cancelled.", { output }));
    return yield* new CreateCancellationError({ stage: "package_manager" });
  }
  return yield* decodePromptValue(PackageManagerSchema, value);
});

const promptForAgentSkills = Effect.fn("Prompts.agentSkills")(function* (output: Writable) {
  const value = yield* askQuestion(() =>
    confirm({
      message: "Install agent skills for coding assistants (Claude Code, Cursor, Codex, Devin)?",
      initialValue: true,
      output,
    }),
  );
  if (isCancel(value)) {
    yield* Effect.sync(() => cancel("Operation cancelled.", { output }));
    return yield* new CreateCancellationError({ stage: "agent_skills" });
  }
  return value ? agentSkillTargets : [];
});

const resolveRequestedAgentSkills = Effect.fn("PrismaSetup.resolveSkills")(function* (
  value: string,
  output: Writable,
) {
  const selection = parseAgentSkillSelection(value);
  if (selection.ok) return selection.agents;
  yield* Effect.sync(() => cancel(selection.message, { output }));
  return yield* new CreateFailure({
    stage: "collect_context",
    reason: "invalid_input",
    message: selection.message,
    errorReported: true,
  });
});

export const deploymentPromptNote = (databaseProvider: DatabaseProvider) =>
  databaseProvider === "postgres"
    ? "Deploying creates a hosted Prisma Postgres database and puts your app live on Prisma Compute. Needs a Prisma account; you'll sign in if you aren't already."
    : "Deploying puts your app live on Prisma Compute. Needs a Prisma account; you'll sign in if you aren't already.";

const promptForDeployment = Effect.fn("Prompts.deployment")(function* (
  databaseProvider: DatabaseProvider,
  output: Writable,
) {
  const value = yield* askQuestion(() => {
    log.info(deploymentPromptNote(databaseProvider), { output });
    return confirm({ message: "Deploy to Prisma now?", initialValue: true, output });
  });
  if (isCancel(value)) {
    yield* Effect.sync(() => cancel("Operation cancelled.", { output }));
    return yield* new CreateCancellationError({ stage: "deployment_intent" });
  }
  return Boolean(value);
});

export const collectPrismaSetupContextEffect = Effect.fn("PrismaSetup.collectContext")(function* (
  input: PrismaSetupCommandInput,
  options: { projectDir?: string } = {},
) {
  const projectDir = path.resolve(options.projectDir ?? process.cwd());
  const { json, output, useDefaults } = resolveExecutionSettings(input);
  if (input.skipInstall === true && input.deploy === true) {
    const message =
      "--skip-install cannot be combined with --deploy: deploying builds the app, which needs its dependencies installed. Drop --deploy, or install first and deploy without --skip-install.";
    yield* Effect.sync(() => cancel(message, { output }));
    return yield* new CreateFailure({
      stage: "collect_context",
      reason: "invalid_input",
      message,
      errorReported: true,
    });
  }
  const requestedSkillAgents =
    input.skills === undefined
      ? undefined
      : yield* resolveRequestedAgentSkills(input.skills, output);
  const databaseProvider =
    input.provider ??
    (useDefaults ? DEFAULT_DATABASE_PROVIDER : yield* promptForDatabaseProvider(output));
  const authoring =
    input.authoring ?? (useDefaults ? DEFAULT_AUTHORING : yield* promptForAuthoringStyle(output));
  const detectedPackageManager = yield* detectPackageManagerEffect(projectDir);
  const packageManager =
    input.packageManager ??
    (useDefaults
      ? detectedPackageManager
      : yield* promptForPackageManager(detectedPackageManager, output));

  const skillAgents: readonly AgentSkillTarget[] =
    requestedSkillAgents ?? (useDefaults ? agentSkillTargets : yield* promptForAgentSkills(output));
  const shouldDeploy =
    input.skipInstall === true
      ? false
      : (input.deploy ??
        (json ? true : useDefaults ? false : yield* promptForDeployment(databaseProvider, output)));
  return {
    projectDir,
    verbose: input.verbose === true,
    json,
    skipInstall: input.skipInstall === true,
    output,
    databaseProvider,
    authoring,
    packageManager,
    skillAgents,
    shouldDeploy,
    shouldPromptForWorkspace: !useDefaults,
    ...(input.workspace ? { workspace: input.workspace } : {}),
    ...(input.region ? { region: input.region } : {}),
  } satisfies PrismaSetupContext;
});
