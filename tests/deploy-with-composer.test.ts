import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit } from "effect";
import { PassThrough } from "node:stream";

import { CreateCancellationError, CreateFailure } from "../src/create-outcome";
import { applicationRuntime } from "../src/runtime";
import { CommandRunner } from "../src/services/command-runner";
import {
  deployNewProjectWithComposer,
  deployNewProjectWithComposerEffect,
  findProjectNameCollisions,
  getConsoleProjectUrl,
  parseComposerDeployResult,
  parsePrismaCliEnvelope,
  PrismaCliCommandError,
} from "../src/tasks/deploy-with-composer";
import { selectDeploymentWorkspace } from "../src/tasks/composer/auth";
import { ComposerDeployCommandResultSchema } from "../src/tasks/composer/deployment-result";
import { decodePrismaCommandResult } from "../src/tasks/prisma-cli";
import { ensureProjectNameAvailable } from "../src/tasks/composer/projects";
import { getErrorMessage, redactSecrets } from "../src/utils/errors";

describe("redactSecrets", () => {
  test("redacts supported database URLs", () => {
    expect(
      redactSecrets(
        "postgresql://user:pass@host/db mongodb://user:pass@host/db mongodb+srv://user:pass@host/db",
      ),
    ).toBe("postgresql://<redacted> mongodb://<redacted> mongodb+srv://<redacted>");
  });

  test("redacts mixed-case assignments and quoted values", () => {
    expect(
      redactSecrets(
        "database_url = \"postgresql://user:pass@host/db\" MongoDb_Uri='mongodb://secret' Api_Token=token-value",
      ),
    ).toBe("database_url = <redacted> MongoDb_Uri=<redacted> Api_Token=<redacted>");
  });

  test("redacts bearer credentials without hiding public app URLs", () => {
    expect(
      redactSecrets(
        "Authorization: Bearer header.payload.signature App: https://example.prisma.build",
      ),
    ).toBe("Authorization: Bearer <redacted> App: https://example.prisma.build");
  });

  test("redacts captured subprocess stderr", () => {
    const error = Object.assign(new Error("Command failed"), {
      stderr: "DATABASE_URL=postgresql://user:password@host/database",
    });

    expect(getErrorMessage(error)).toBe("DATABASE_URL=<redacted>");
  });

  test("prefers a structured Prisma error over package-manager stderr", () => {
    const error = new PrismaCliCommandError({
      message: "Explicit overwrite consent is required",
      code: "CLI.CONSENT_REQUIRED",
      stderr: 'error: "prisma" exited with code 2',
      exitCode: 2,
    });
    expect(getErrorMessage(error)).toBe("Explicit overwrite consent is required");
  });
});

describe("findProjectNameCollisions", () => {
  test("returns every exact project-name match", () => {
    expect(
      findProjectNameCollisions(
        [
          { id: "proj_first", name: "my-app" },
          { id: "proj_other", name: "my-app-api" },
          { id: "proj_second", name: "my-app" },
        ],
        "my-app",
      ),
    ).toEqual([
      { id: "proj_first", name: "my-app" },
      { id: "proj_second", name: "my-app" },
    ]);
  });

  test("does not treat a differently-cased name as the same project", () => {
    expect(findProjectNameCollisions([{ id: "proj_upper", name: "My-App" }], "my-app")).toEqual([]);
  });
});

describe("selectDeploymentWorkspace with an environment credential", () => {
  const activeWorkspace = { id: "cmhj87abc", name: "Acme" };

  const select = (workspace: string) =>
    applicationRuntime.runPromiseExit(
      selectDeploymentWorkspace({
        packageManager: "npm",
        projectDir: process.cwd(),
        shouldPrompt: false,
        workspace,
        authState: { authenticated: true, workspace: activeWorkspace, source: "environment" },
        output: new PassThrough(),
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: () => Effect.die("The environment credential never switches workspace"),
          runChecked: () => Effect.die("Not used"),
        }),
      ),
    );

  test("accepts the workspace id with its wksp_ prefix", async () => {
    const exit = await select("wksp_cmhj87abc");
    expect(Exit.isSuccess(exit) ? exit.value : undefined).toEqual(activeWorkspace);
  });

  test("accepts the bare workspace id and the workspace name", async () => {
    for (const workspace of ["cmhj87abc", "Acme"]) {
      const exit = await select(workspace);
      expect(Exit.isSuccess(exit) ? exit.value : undefined).toEqual(activeWorkspace);
    }
  });

  test("reads the workspace list and keeps the only workspace without prompting", async () => {
    const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    const calls: string[][] = [];
    try {
      const exit = await applicationRuntime.runPromiseExit(
        selectDeploymentWorkspace({
          packageManager: "npm",
          projectDir: process.cwd(),
          shouldPrompt: true,
          authState: { authenticated: true, workspace: activeWorkspace, source: "stored" },
          output: new PassThrough(),
        }).pipe(
          Effect.provideService(CommandRunner, {
            run: (spec) =>
              Effect.sync(() => {
                calls.push([...spec.args]);
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({
                    formatVersion: 1,
                    ok: true,
                    commandId: "auth.workspace.list",
                    exitCode: 0,
                    result: {
                      context: {},
                      environmentCredentialInForce: false,
                      currentWorkspace: activeWorkspace,
                      items: [{ workspace: activeWorkspace, current: true }],
                      count: 1,
                    },
                    diagnostics: [],
                    nextActions: [],
                  }),
                  stderr: "",
                };
              }),
            runChecked: () => Effect.die("Not used"),
          }),
        ),
      );
      expect(Exit.isSuccess(exit) ? exit.value : Cause.squash(exit.cause)).toEqual(activeWorkspace);
      expect(calls.map((args) => args.join(" "))).toEqual([
        expect.stringContaining("auth workspace list --json"),
      ]);
    } finally {
      if (originalTTY) Object.defineProperty(process.stdin, "isTTY", originalTTY);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
  });

  test("refuses a different workspace", async () => {
    const exit = await select("wksp_other");
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      stage: "select_workspace",
      reason: "workspace_mismatch",
    });
  });
});

describe("ensureProjectNameAvailable", () => {
  const workspace = { id: "wksp_1", name: "Acme" };
  const appProject = { id: "proj_app", name: "My App", defaultRegion: "us-east-1" };
  const notFound = {
    exitCode: 1,
    stdout: JSON.stringify({
      ok: false,
      error: { code: "ADDRESS.NOT_FOUND", summary: 'No Project for app "my-app"' },
    }),
    stderr: "",
  };
  const success = (result: unknown) => ({
    exitCode: 0,
    stdout: JSON.stringify({ ok: true, result }),
    stderr: "",
  });

  const check = async (
    respond: (args: readonly string[]) => ReturnType<typeof success> | typeof notFound,
    region: "us-east-1" | "eu-central-1" = "us-east-1",
  ) => {
    const calls: string[] = [];
    const exit = await applicationRuntime.runPromiseExit(
      ensureProjectNameAvailable({
        appName: "my-app",
        packageManager: "npm",
        projectDir: process.cwd(),
        workspace,
        region,
      }).pipe(
        Effect.provideService(CommandRunner, {
          run: (spec) =>
            Effect.sync(() => {
              const args = spec.args.slice(spec.args.indexOf("prisma") + 1);
              calls.push(
                args.filter((arg) => !arg.startsWith("--") || arg === "--branch").join(" "),
              );
              return respond(args);
            }),
          runChecked: () => Effect.die("Not used"),
        }),
      ),
    );
    return {
      calls,
      error: Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined,
    };
  };

  const projectWithServices =
    (servicesByBranch: Record<string, string[]>, project: object = appProject) =>
    (args: readonly string[]) => {
      if (args[0] === "project" && args[1] === "show") {
        return success({ workspace, project });
      }
      if (args[0] === "branch") {
        return success({ items: Object.keys(servicesByBranch).map((name) => ({ name })) });
      }
      if (args[0] === "service") {
        const branch = args[args.indexOf("--branch") + 1] ?? "";
        return success({
          items: (servicesByBranch[branch] ?? []).map((id) => ({ id, name: id })),
        });
      }
      throw new Error(`Unexpected command: ${args.join(" ")}`);
    };

  test("treats a project show result without a project as no project", async () => {
    const { calls, error } = await check((args) =>
      args[1] === "show" ? success({ workspace }) : success({ items: [] }),
    );
    expect(error).toBeUndefined();
    expect(calls).toEqual(["project show @my-app", "project list"]);
  });

  test("allows a new project when no project has the app name", async () => {
    const { calls, error } = await check((args) =>
      args[1] === "show" ? notFound : success({ items: [{ id: "proj_other", name: "other-app" }] }),
    );
    expect(error).toBeUndefined();
    expect(calls).toEqual(["project show @my-app", "project list"]);
  });

  test("refuses a project that only shares the app name as its display name", async () => {
    const { error } = await check((args) =>
      args[1] === "show" ? notFound : success({ items: [{ id: "proj_named", name: "my-app" }] }),
    );
    expect(error).toBeInstanceOf(CreateFailure);
    expect(error).toMatchObject({
      stage: "check_project_name",
      reason: "project_name_collision",
    });
    expect((error as CreateFailure).message).toContain("proj_named");
  });

  test("allows the empty project made for the app", async () => {
    const { calls, error } = await check(projectWithServices({ main: [], preview: [] }));
    expect(error).toBeUndefined();
    expect(calls).toEqual([
      "project show @my-app",
      "branch list proj_app",
      "service list proj_app --branch main",
      "service list proj_app --branch preview",
    ]);
  });

  test("refuses the app's project when any branch has a service", async () => {
    const { error } = await check(projectWithServices({ main: [], preview: ["svc_1"] }));
    expect(error).toBeInstanceOf(CreateFailure);
    expect(error).toMatchObject({
      stage: "check_project_name",
      reason: "project_name_collision",
    });
    expect((error as CreateFailure).message).toContain("already has services");
  });

  test("refuses the empty project made for the app when its region differs", async () => {
    const { error } = await check(projectWithServices({ main: [] }), "eu-central-1");
    expect(error).toBeInstanceOf(CreateFailure);
    expect(error).toMatchObject({
      stage: "check_project_name",
      reason: "project_region_mismatch",
    });
    expect((error as CreateFailure).message).toContain("--region us-east-1");
  });

  test("allows the empty project made for the app in any region when the project has no region", async () => {
    const { id, name } = appProject;
    const { error } = await check(projectWithServices({ main: [] }, { id, name }), "eu-central-1");
    expect(error).toBeUndefined();
  });
});

describe("getConsoleProjectUrl", () => {
  test("converts Management API resource ids to Console route ids", () => {
    expect(getConsoleProjectUrl("wksp_workspace123", "proj_project123")).toBe(
      "https://console.prisma.io/workspace123/project123",
    );
  });

  test("preserves raw workspace and project ids", () => {
    expect(getConsoleProjectUrl("workspace123", "project123")).toBe(
      "https://console.prisma.io/workspace123/project123",
    );
  });
});

describe("parsePrismaCliEnvelope", () => {
  test("reads the bare envelope a result command prints", () => {
    expect(
      parsePrismaCliEnvelope(
        '{"formatVersion":1,"ok":true,"commandId":"project.show","exitCode":0,"result":{},"diagnostics":[],"nextActions":[]}',
      ),
    ).toMatchObject({ ok: true, commandId: "project.show", result: {} });
  });

  test("reads the terminal result event of a stream", () => {
    expect(
      parsePrismaCliEnvelope(
        [
          '{"kind":"start","formatVersion":1,"commandId":"deploy"}',
          '{"kind":"progress","completed":1}',
          '{"kind":"result","envelope":{"ok":true,"result":{}}}',
        ].join("\n"),
      ),
    ).toEqual({ ok: true, result: {} });
  });

  test("preserves stable command and error codes from a failure envelope", () => {
    const envelope = parsePrismaCliEnvelope(
      JSON.stringify({
        kind: "result",
        envelope: {
          ok: false,
          commandId: "app.deploy",
          error: {
            code: "APP.DEPLOY_FAILED",
            summary: "Deployment failed",
            why: "The compute service was not created",
          },
        },
      }),
    );

    expect(envelope).toMatchObject({
      ok: false,
      commandId: "app.deploy",
      error: { code: "APP.DEPLOY_FAILED" },
    });
  });
});

describe("PrismaCliCommandError", () => {
  test("exposes only stable structured fields for telemetry", () => {
    const error = new PrismaCliCommandError({
      message: "Deployment failed",
      command: "app.deploy",
      code: "APP.DEPLOY_FAILED",
    });

    expect(error).toMatchObject({
      name: "PrismaCliCommandError",
      message: "Deployment failed",
      prismaCliCommand: "app.deploy",
      prismaCliErrorCode: "APP.DEPLOY_FAILED",
    });
  });
});

describe("parseComposerDeployResult", () => {
  test("reads the app and its compute service from the deploy result", () => {
    expect(
      parseComposerDeployResult({
        app: { name: "my-app" },
        nodes: [
          {
            entities: [
              {
                kind: "compute-service",
                id: "cps_abc123",
                url: "https://abc123.ewr.prisma.build/",
              },
            ],
          },
        ],
      }),
    ).toEqual({
      appName: "my-app",
      appUrl: "https://abc123.ewr.prisma.build",
      serviceId: "cps_abc123",
    });
  });

  test("decodes the result prisma deploy prints", async () => {
    const envelope = parsePrismaCliEnvelope(
      [
        '{"kind":"start","formatVersion":1,"commandId":"deploy","timestamp":"2026-12-18T00:00:00Z"}',
        JSON.stringify({
          kind: "result",
          commandId: "deploy",
          timestamp: "2026-12-18T00:00:05Z",
          envelope: {
            formatVersion: 1,
            ok: true,
            commandId: "deploy",
            exitCode: 0,
            result: {
              app: { name: "my-app" },
              environment: "production",
              durationMs: 5000,
              nodes: [
                {
                  address: "app",
                  entities: [
                    { kind: "compute-service", id: "cps_1", url: "https://a.prisma.build/" },
                  ],
                },
              ],
            },
            diagnostics: [],
            nextActions: [],
          },
        }),
      ].join("\n"),
    );
    const result = await Effect.runPromise(
      decodePrismaCommandResult(ComposerDeployCommandResultSchema, envelope.result),
    );
    expect(parseComposerDeployResult(result)).toEqual({
      appName: "my-app",
      appUrl: "https://a.prisma.build",
      serviceId: "cps_1",
    });
  });

  test("keeps the app name when no compute URL was reported", () => {
    expect(
      parseComposerDeployResult({
        app: { name: "worker" },
        nodes: [{ entities: [] }],
      }),
    ).toEqual({ appName: "worker" });
  });
});

describe("deployNewProjectWithComposer", () => {
  test("classifies structured sign-in refusals as cancellation and preserves real failures", async () => {
    const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    try {
      for (const code of [
        "AUTH.LOGIN_DENIED",
        "CLI.PROMPT_CANCELLED",
        "AUTH.NETWORK_ERROR",
        null,
      ]) {
        const output = new PassThrough();
        let text = "";
        output.on("data", (chunk) => {
          text += chunk.toString();
        });
        const result = await applicationRuntime.runPromiseExit(
          Effect.gen(function* () {
            return yield* deployNewProjectWithComposerEffect({
              appName: "test-app",
              packageManager: "npm",
              projectDir: process.cwd(),
              shouldPromptForWorkspace: false,
              verbose: false,
              output,
            }).pipe(
              Effect.provideService(CommandRunner, {
                run: (spec) =>
                  Effect.sync(() => {
                    if (spec.args.includes("whoami")) {
                      return {
                        exitCode: 0,
                        stdout: JSON.stringify({
                          ok: true,
                          result: { authenticated: false, workspace: null, source: null },
                        }),
                        stderr: "",
                      };
                    }
                    expect(spec.args).toContain("login");
                    expect(spec.args).toContain("--json");
                    expect(spec.args).not.toContain("--no-interactive");
                    expect(spec.stdio).toEqual(["inherit", "pipe", "inherit"]);
                    if (code === null) {
                      return {
                        exitCode: 130,
                        stdout: "",
                        stderr: "",
                        childProcessFailure: "interrupted" as const,
                      };
                    }
                    return {
                      exitCode: code === "CLI.PROMPT_CANCELLED" ? 130 : 2,
                      stdout: JSON.stringify({
                        ok: false,
                        error: { code, summary: "Sign-in did not complete." },
                      }),
                      stderr: "",
                    };
                  }),
                runChecked: () => Effect.die("Not used"),
              }),
            );
          }),
        );
        expect(Exit.isFailure(result)).toBe(true);
        if (Exit.isSuccess(result)) throw new Error("Expected sign-in to stop deployment");
        const error = Cause.squash(result.cause);
        if (code === "AUTH.NETWORK_ERROR") {
          expect(error).toBeInstanceOf(CreateFailure);
          expect(error).toMatchObject({
            stage: "authenticate",
            reason: "prisma_auth_command_failed",
          });
          expect((error as CreateFailure).cause).toMatchObject({
            prismaCliErrorCode: code,
          });
          expect(text).toContain("Deploy failed:");
        } else {
          expect(error).toBeInstanceOf(CreateCancellationError);
          expect(error).toMatchObject({ stage: "authenticate" });
          expect(text).toContain("Operation cancelled.");
          expect(text).not.toContain("Deployment failed");
          expect(text).not.toContain("Deploy failed:");
        }
      }
    } finally {
      if (originalTTY) Object.defineProperty(process.stdin, "isTTY", originalTTY);
      else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });

  test("returns the authentication failure instead of swallowing it", async () => {
    const originalPath = process.env.PATH;
    process.env.PATH = "";
    try {
      const result = await deployNewProjectWithComposer({
        appName: "test-app",
        packageManager: "npm",
        projectDir: process.cwd(),
        shouldPromptForWorkspace: false,
        verbose: false,
        output: new PassThrough(),
        allowInteractiveLogin: false,
        json: true,
      });

      expect(result).toMatchObject({
        ok: false,
        stage: "authenticate",
        reason: "prisma_auth_command_failed",
      });
      if (result.ok || result.cancelled) throw new Error("Expected a classified failure.");
      expect(result.error).toBeDefined();
    } finally {
      if (originalPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = originalPath;
      }
    }
  });
});
