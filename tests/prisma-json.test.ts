import { describe, expect, test } from "bun:test";

import {
  ENVELOPE_SCHEMA,
  ormInitResult,
  prismaFailure,
  prismaSuccess,
  resultSchemaFor,
  schemaErrors,
} from "./prisma-json";

describe("prisma --json fixtures", () => {
  test("a result missing a required field fails its command's schema", () => {
    const { schemaPath: _, ...withoutSchemaPath } = ormInitResult;
    expect(schemaErrors(resultSchemaFor("orm.init"), withoutSchemaPath)).toContain("schemaPath");
    expect(() => prismaSuccess("orm.init", withoutSchemaPath)).toThrow("schemaPath");
  });

  test("an envelope missing a required field fails the engine's schema", () => {
    const { commandId: _, ...envelope } = JSON.parse(prismaSuccess("orm.init", ormInitResult));
    expect(schemaErrors(ENVELOPE_SCHEMA, envelope)).toBeDefined();
  });

  test("an error code must be dotted", () => {
    expect(() => prismaFailure("deploy", { code: "FAILED", summary: "Failed" })).toThrow();
  });

  test("resultSchemaFor maps a command id to its schema path through the group table", () => {
    expect(resultSchemaFor("migration.ref.set")).toBe(
      "@prisma/orm-toolchain/cli/migration-ref-set-output.schema.json",
    );
    expect(resultSchemaFor("deploy")).toBe("@prisma/composer-cli/cli/deploy-output.schema.json");
    expect(resultSchemaFor("auth.workspace.list")).toBe(
      "prisma/cli/auth-workspace-list-output.schema.json",
    );
  });

  test("resultSchemaFor rejects a command group missing from the table", () => {
    expect(() => resultSchemaFor("widget.list")).toThrow(
      'No package is listed for the "widget" commands.',
    );
  });
});
