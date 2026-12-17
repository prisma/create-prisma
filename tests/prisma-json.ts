import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// One `prisma` devDependency decides every schema, so bumping it is what makes a schema change fail.
const prismaRequire = createRequire(createRequire(import.meta.url).resolve("prisma/package.json"));
const ajv = new Ajv2020({ allErrors: true });
const validators = new Map<string, ValidateFunction>();

export const ENVELOPE_SCHEMA = "@prisma/cli-engine/schemas/envelope.schema.json";
export const STREAM_EVENT_SCHEMA = "@prisma/cli-engine/schemas/stream-event.schema.json";
export const DEPLOY_REPORT_SCHEMA = "@prisma/composer-cli/cli/run-report.schema.json";

export function resultSchemaFor(commandId: string): string {
  const [group] = commandId.split(".");
  const owner = ["orm", "migration", "contract", "db"].includes(group ?? "")
    ? "@prisma/orm-toolchain/cli"
    : ["deploy", "dev", "emulator"].includes(group ?? "")
      ? "@prisma/composer-cli/cli"
      : "prisma/cli";
  return `${owner}/${commandId.replaceAll(".", "-")}-output.schema.json`;
}

export function schemaErrors(schema: string, value: unknown): string | undefined {
  let validate = validators.get(schema);
  if (!validate) {
    validate = ajv.compile(JSON.parse(readFileSync(prismaRequire.resolve(schema), "utf8")));
    validators.set(schema, validate);
  }
  return validate(value) ? undefined : ajv.errorsText(validate.errors, { dataVar: schema });
}

export function assertMatchesSchema<T>(schema: string, value: T): T {
  const errors = schemaErrors(schema, value);
  if (errors) throw new Error(`Fixture does not match ${schema}: ${errors}`);
  return value;
}

type NextAction = { kind: string; label: string; command?: string; commands?: string[] };
type Diagnostic = {
  code: string;
  severity: "error" | "warn" | "info";
  summary: string;
  why?: string;
  nextActions: NextAction[];
};
type EnvelopeOptions = { stream?: boolean };

function print(envelope: { commandId: string }, options: EnvelopeOptions): string {
  assertMatchesSchema(ENVELOPE_SCHEMA, envelope);
  if (!options.stream) return JSON.stringify(envelope);
  return JSON.stringify(
    assertMatchesSchema(STREAM_EVENT_SCHEMA, {
      kind: "result",
      commandId: envelope.commandId,
      timestamp: "2026-12-17T00:00:00.000Z",
      envelope,
    }),
  );
}

export function prismaSuccess(
  commandId: string,
  result: object,
  options: EnvelopeOptions & {
    diagnostics?: Diagnostic[];
    nextActions?: NextAction[];
    exitCode?: number;
  } = {},
): string {
  assertMatchesSchema(resultSchemaFor(commandId), result);
  return print(
    {
      formatVersion: 1,
      ok: true,
      commandId,
      exitCode: options.exitCode ?? 0,
      result,
      diagnostics: options.diagnostics ?? [],
      nextActions: options.nextActions ?? [],
    },
    options,
  );
}

export function prismaFailure(
  commandId: string,
  error: { code: string; summary: string; why?: string },
  options: EnvelopeOptions & { exitCode?: number } = {},
): string {
  return print(
    {
      formatVersion: 1,
      ok: false,
      commandId,
      exitCode: options.exitCode ?? 2,
      error: { severity: "error", nextActions: [], ...error },
      diagnostics: [],
      nextActions: [],
    },
    options,
  );
}

export const ormInitResult = {
  authoring: "psl",
  contractEmitted: true,
  filesDeleted: [],
  filesRenamed: [],
  filesWritten: ["prisma.config.ts", "src/prisma/contract.prisma"],
  packagesInstalled: { status: "skipped", deps: [], devDeps: [], requiredPeers: [] },
  schemaPath: "src/prisma/contract.prisma",
  targetPackage: { name: "@prisma/orm-postgres", shortName: "postgres" },
};

export const skillsInitResult = {
  postinstall: { outcome: "added", dependency: "added" },
  config: { outcome: "created", agents: ["claude"] },
  skillsSync: { outcome: "synced" },
};
