import { Effect, Schema } from "effect";

import type { PackageManager } from "../../types";
import { atCreateStage } from "../../workflow/failure";
import { decodePrismaCommandResult, runPrismaJsonCommandEffect } from "../prisma-cli";

// The region of the project, its database and its Service. Composer apps set the
// same region in prisma.config.ts.
export const SERVICE_REGION = "us-east-1";
const DATABASE_NAME = "database";

const PostgresCreateResultSchema = Schema.Struct({
  connectionString: Schema.String,
});

/**
 * Prepares Prisma Cloud for a Service deploy, which provisions nothing itself:
 * creates the project and links this folder to it, creates its Prisma Postgres
 * database, applies the committed migrations to that database, and stores its
 * connection string as the production DATABASE_URL. The connection string is
 * passed to child processes only through their environment, never as an
 * argument, so it does not appear in process listings or logs.
 */
export const provisionServiceDatabaseEffect = Effect.fn("Deployment.provisionService")(
  function* (options: {
    appName: string;
    packageManager: PackageManager;
    projectDir: string;
    step: (message: string) => Effect.Effect<void>;
  }) {
    const run = (args: string[], env?: NodeJS.ProcessEnv) =>
      runPrismaJsonCommandEffect({
        packageManager: options.packageManager,
        projectDir: options.projectDir,
        args,
        ...(env ? { env } : {}),
      });

    yield* options.step("Creating Prisma project");
    yield* atCreateStage(
      run(["project", "create", options.appName, "--region", SERVICE_REGION]),
      "create_project",
      "project_create_failed",
    );

    yield* options.step("Creating Prisma Postgres database");
    const database = yield* atCreateStage(
      run(["postgres", "create", DATABASE_NAME]).pipe(
        Effect.flatMap((result) => decodePrismaCommandResult(PostgresCreateResultSchema, result)),
      ),
      "provision_database",
      "database_provision_failed",
    );
    const env = { ...process.env, DATABASE_URL: database.connectionString };

    yield* options.step("Applying migrations to the database");
    yield* atCreateStage(
      run(["db", "migrate", "--no-advance-ref"], { ...env, CI: "1" }),
      "migrate_database",
      "database_migration_failed",
    );

    yield* options.step("Setting DATABASE_URL for production");
    yield* atCreateStage(
      run(["project", "env", "add", "DATABASE_URL", "--role", "production"], env),
      "set_environment",
      "environment_set_failed",
    );
  },
);
