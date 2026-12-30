import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";

import {
  CreateCommandInitializedResultSchema,
  CreateCommandResultSchema,
  type CreateCommandResult,
} from "../src/result";
import { isJsonOutputRequested, writeJsonResult } from "../src/ui/json-output";

describe("isJsonOutputRequested", () => {
  test("uses the last explicit JSON flag", () => {
    expect(isJsonOutputRequested(["create-prisma", "app", "--json"])).toBe(true);
    expect(isJsonOutputRequested(["create-prisma", "app", "--json", "true"])).toBe(true);
    expect(isJsonOutputRequested(["create-prisma", "app", "--json", "false"])).toBe(false);
    expect(isJsonOutputRequested(["create-prisma", "app", "--json=false"])).toBe(false);
    expect(isJsonOutputRequested(["create-prisma", "app", "--json", "--no-json"])).toBe(false);
    expect(isJsonOutputRequested(["create-prisma", "app", "--no-json", "--json"])).toBe(true);
  });
});

async function captureJsonResult(result: CreateCommandResult): Promise<string[]> {
  const writes: string[] = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = ((output: string) => {
    writes.push(output);
    return true;
  }) as typeof process.stdout.write;
  try {
    await Effect.runPromise(writeJsonResult(result));
  } finally {
    process.stdout.write = originalWrite;
  }
  return writes;
}

describe("writeJsonResult", () => {
  test("writes an orm_init result with prisma's result, next actions and warnings beside it", async () => {
    const result = {
      schemaVersion: 1,
      ok: true,
      operation: "orm_init",
      project: { name: "shop", path: "/apps/shop" },
      initialization: { schemaPath: "src/prisma/contract.prisma", contractEmitted: true },
      nextActions: [
        { kind: "run-command", label: "Emit the contract", command: "prisma contract emit" },
        { kind: "open-url", label: "Read the guide", url: "https://pris.ly/d/orm" },
      ],
      warnings: [{ code: "CLI.INIT_WARNING", summary: "tsconfig.json was left unchanged" }],
    } as const;
    const [written] = await captureJsonResult(result);
    const printed = JSON.parse(written!);
    expect(printed).toEqual(result);
    expect(Schema.decodeUnknownSync(CreateCommandResultSchema)(printed)).toEqual(result);
    const decodeInitialized = Schema.decodeUnknownSync(CreateCommandInitializedResultSchema);
    expect(decodeInitialized(printed)).toEqual(result);
    const { nextActions: _, ...withoutNextActions } = result;
    expect(() => decodeInitialized(withoutNextActions)).toThrow("nextActions");
    const { kind: __, ...actionWithoutKind } = result.nextActions[0];
    expect(() => decodeInitialized({ ...result, nextActions: [actionWithoutKind] })).toThrow(
      "kind",
    );
  });

  test("writes one compact success result", async () => {
    const writes = await captureJsonResult({
      schemaVersion: 1,
      ok: true,
      project: {
        name: "my-app",
        path: "/tmp/my-app",
        template: "minimal",
        databaseProvider: "postgres",
        authoring: "psl",
        packageManager: "bun",
      },
      deployment: null,
      nextSteps: [],
      warnings: [],
    });

    expect(writes).toHaveLength(1);
    expect(writes[0]?.split("\n")).toHaveLength(2);
    expect(writes[0]?.endsWith("\n")).toBe(true);
    expect(JSON.parse(writes[0]!)).toEqual({
      schemaVersion: 1,
      ok: true,
      project: {
        name: "my-app",
        path: "/tmp/my-app",
        template: "minimal",
        databaseProvider: "postgres",
        authoring: "psl",
        packageManager: "bun",
      },
      deployment: null,
      nextSteps: [],
      warnings: [],
    });
  });
});
