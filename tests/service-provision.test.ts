import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit } from "effect";

import { CreateFailure } from "../src/create-outcome";
import { applicationRuntime } from "../src/runtime";
import { CommandRunner, type CommandSpec } from "../src/services/command-runner";
import { provisionServiceDatabaseEffect, SERVICE_REGION } from "../src/tasks/service/provision";

const CONNECTION_STRING = "postgres://user:secret@db.prisma.io:5432/postgres?sslmode=require";

const envelope = (result: unknown) => JSON.stringify({ ok: true, result });

function runProvision(failOn?: string) {
  const calls: CommandSpec[] = [];
  const steps: string[] = [];
  const program = provisionServiceDatabaseEffect({
    appName: "service-app",
    packageManager: "npm",
    projectDir: process.cwd(),
    step: (message) => Effect.sync(() => void steps.push(message)),
  }).pipe(
    Effect.provideService(CommandRunner, {
      run: (spec) =>
        Effect.sync(() => {
          calls.push(spec);
          const command = spec.args.join(" ");
          if (failOn && command.includes(failOn)) {
            return {
              exitCode: 1,
              stdout: JSON.stringify({
                ok: false,
                error: { code: "TEST.FAILED", summary: "The command failed." },
              }),
              stderr: "",
            };
          }
          if (command.includes("postgres create")) {
            return {
              exitCode: 0,
              stdout: envelope({ connectionString: CONNECTION_STRING }),
              stderr: "",
            };
          }
          return { exitCode: 0, stdout: envelope({}), stderr: "" };
        }),
      runChecked: () => Effect.die("Not used"),
    }),
  );
  return { calls, steps, exit: applicationRuntime.runPromiseExit(program) };
}

const prismaArgs = (spec: CommandSpec) => spec.args.slice(spec.args.indexOf("prisma") + 1);

describe("provisionServiceDatabaseEffect", () => {
  test("creates the project and database, migrates it, then sets DATABASE_URL", async () => {
    const { calls, steps, exit } = runProvision();
    expect(Exit.isSuccess(await exit)).toBe(true);

    expect(calls.map(prismaArgs)).toEqual([
      [
        "project",
        "create",
        "service-app",
        "--region",
        SERVICE_REGION,
        "--json",
        "--no-interactive",
      ],
      ["postgres", "create", "database", "--json", "--no-interactive"],
      ["db", "migrate", "--no-advance-ref", "--json", "--no-interactive"],
      [
        "project",
        "env",
        "add",
        "DATABASE_URL",
        "--role",
        "production",
        "--json",
        "--no-interactive",
      ],
    ]);
    expect(steps).toEqual([
      "Creating Prisma project",
      "Creating Prisma Postgres database",
      "Applying migrations to the database",
      "Setting DATABASE_URL for production",
    ]);

    // The connection string reaches the migration and the env write only through
    // their environment, never as an argument.
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(CONNECTION_STRING);
    }
    expect(calls[2]?.env?.DATABASE_URL).toBe(CONNECTION_STRING);
    expect(calls[2]?.env?.CI).toBe("1");
    expect(calls[3]?.env?.DATABASE_URL).toBe(CONNECTION_STRING);
  });

  test("names the step that failed and stops there", async () => {
    for (const [failOn, stage, reason, callCount] of [
      ["project create", "create_project", "project_create_failed", 1],
      ["postgres create", "provision_database", "database_provision_failed", 2],
      ["db migrate", "migrate_database", "database_migration_failed", 3],
      ["env add", "set_environment", "environment_set_failed", 4],
    ] as const) {
      const { calls, exit } = runProvision(failOn);
      const result = await exit;
      if (Exit.isSuccess(result)) throw new Error(`Expected ${failOn} to fail`);
      const error = Cause.squash(result.cause);
      expect(error).toBeInstanceOf(CreateFailure);
      expect(error).toMatchObject({ stage, reason });
      expect(calls).toHaveLength(callCount);
    }
  });
});
