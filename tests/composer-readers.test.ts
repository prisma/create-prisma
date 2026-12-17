import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { NodeFileSystem } from "@effect/platform-node-shared";
import { Effect, Schema } from "effect";
import { PassThrough } from "node:stream";

import { applicationRuntime } from "../src/runtime";
import { CommandRunner, type CommandSpec } from "../src/services/command-runner";
import { runComposerDeployEffect } from "../src/tasks/composer/deploy-report";
import { getProjectDetails, ProjectShowResultSchema } from "../src/tasks/composer/projects";
import { prismaSuccess, resultSchemaFor, schemaErrors } from "./prisma-json";

const clack = await import("@clack/prompts");
const select = mock(async (_options: { options: { value: string; label: string }[] }) => "");
mock.module("@clack/prompts", () => ({ ...clack, select }));

const { selectDeploymentWorkspace, WhoamiResultSchema, WorkspaceUseResultSchema } =
  await import("../src/tasks/composer/auth");

const respondWith = (respond: (args: readonly string[]) => string) => {
  const calls: string[][] = [];
  const run = (spec: CommandSpec) =>
    Effect.sync(() => {
      const args = spec.args.slice(spec.args.indexOf("prisma") + 1);
      calls.push(args.filter((arg) => !arg.startsWith("--")));
      return { exitCode: 0, stdout: respond(args), stderr: "" };
    });
  return { calls, runner: { run, runChecked: run } };
};

describe("readers accept a field left out where today's schema prints null", () => {
  const decode = <A, I>(commandId: string, schema: Schema.Codec<A, I>, result: object) => {
    expect(schemaErrors(resultSchemaFor(commandId), result)).toBeDefined();
    return Schema.decodeUnknownSync(schema)(result);
  };

  test("auth whoami without workspace and source", () => {
    expect(
      decode("auth.whoami", WhoamiResultSchema, { authenticated: false, verified: false }),
    ).toEqual({ authenticated: false, workspace: null, source: null });
  });

  test("auth workspace use with a workspace that has no name", () => {
    expect(
      decode("auth.workspace.use", WorkspaceUseResultSchema, { workspace: { id: "wksp_1" } }),
    ).toEqual({ workspace: { id: "wksp_1", name: null } });
  });

  test("project show without project", () => {
    expect(
      decode("project.show", ProjectShowResultSchema, {
        workspace: { id: "wksp_1", name: "Acme" },
        resolution: { projectSource: "unbound" },
      }),
    ).toEqual({ workspace: { id: "wksp_1", name: "Acme" }, project: null });
  });
});

describe("selectDeploymentWorkspace", () => {
  const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    select.mockClear();
  });
  afterEach(() => {
    if (originalTTY) Object.defineProperty(process.stdin, "isTTY", originalTTY);
    else Reflect.deleteProperty(process.stdin, "isTTY");
  });

  const authState = {
    authenticated: true,
    workspace: { id: "wksp_1", name: "Acme" },
    source: "stored" as const,
  };
  const workspaceList = prismaSuccess("auth.workspace.list", {
    context: {},
    environmentCredentialInForce: false,
    currentWorkspace: { id: "wksp_1", name: "Acme" },
    items: [
      { workspace: { id: "wksp_1", name: "Acme" }, current: true },
      { workspace: { id: "wksp_2" }, current: false },
    ],
    count: 2,
  });
  const workspaceUse = prismaSuccess("auth.workspace.use", {
    workspace: { id: "wksp_2", name: null },
    previousWorkspace: { id: "wksp_1", name: "Acme" },
  });

  test("offers every listed workspace and switches to the chosen one", async () => {
    select.mockImplementation(async () => "wksp_2");
    const { calls, runner } = respondWith((args) =>
      args[2] === "list" ? workspaceList : workspaceUse,
    );
    const workspace = await applicationRuntime.runPromise(
      selectDeploymentWorkspace({
        packageManager: "npm",
        projectDir: process.cwd(),
        shouldPrompt: true,
        authState,
        output: new PassThrough(),
      }).pipe(Effect.provideService(CommandRunner, runner)),
    );
    expect(select.mock.calls[0]?.[0].options).toEqual([
      { value: "wksp_1", label: "Acme", hint: "wksp_1, current" },
      { value: "wksp_2", label: "wksp_2", hint: "wksp_2" },
    ]);
    expect(calls).toEqual([
      ["auth", "workspace", "list"],
      ["auth", "workspace", "use", "wksp_2"],
    ]);
    expect(workspace).toEqual({ id: "wksp_2", name: null });
  });

  test("switches to the workspace named by --workspace", async () => {
    const { calls, runner } = respondWith(() => workspaceUse);
    const workspace = await applicationRuntime.runPromise(
      selectDeploymentWorkspace({
        packageManager: "npm",
        projectDir: process.cwd(),
        shouldPrompt: false,
        workspace: "wksp_2",
        authState,
        output: new PassThrough(),
      }).pipe(Effect.provideService(CommandRunner, runner)),
    );
    expect(calls).toEqual([["auth", "workspace", "use", "wksp_2"]]);
    expect(workspace).toEqual({ id: "wksp_2", name: null });
    expect(select).not.toHaveBeenCalled();
  });
});

describe("getProjectDetails", () => {
  const workspace = { id: "wksp_1", name: "Acme" };
  const details = (project: object | null) =>
    applicationRuntime.runPromise(
      getProjectDetails({
        packageManager: "npm",
        projectDir: process.cwd(),
        appName: "my-app",
      }).pipe(
        Effect.provideService(
          CommandRunner,
          respondWith(() =>
            prismaSuccess("project.show", {
              workspace,
              project,
              resolution: { projectSource: project ? "platform-mapping" : "unbound" },
            }),
          ).runner,
        ),
      ),
    );

  test("reads the project and builds its Console URL", async () => {
    expect(await details({ id: "proj_1", name: "my-app" })).toEqual({
      workspace,
      project: { id: "proj_1", name: "my-app", consoleUrl: "https://console.prisma.io/1/1" },
    });
  });

  test("returns nothing when the directory has no project", async () => {
    expect(await details(null)).toBeUndefined();
  });
});

describe("runComposerDeployEffect", () => {
  test("succeeds when the deploy is ok but exits 4 because its report could not be written", async () => {
    const result = {
      app: { name: "my-app" },
      environment: "production",
      nodes: [],
      durationMs: 1200,
    };
    const run = () =>
      Effect.succeed({
        exitCode: 4,
        stdout: prismaSuccess("deploy", result, { stream: true, exitCode: 4 }),
        stderr: "",
      });
    expect(
      await Effect.runPromise(
        runComposerDeployEffect({ packageManager: "npm", projectDir: process.cwd() }).pipe(
          Effect.provideService(CommandRunner, { run, runChecked: run }),
          Effect.provide(NodeFileSystem.layer),
        ),
      ),
    ).toEqual(result);
  });
});
