import { isCancel, log, select } from "@clack/prompts";
import { Effect, Schema } from "effect";
import type { Writable } from "node:stream";

import { CreateCancellationError, CreateFailure } from "../../create-outcome";
import type { PrismaWorkspace } from "../../result";
import type { PackageManager } from "../../types";
import { getLocalPackageBinaryCommand, getRunScriptCommand } from "../../utils/package-manager";
import {
  decodePrismaCommandResult,
  isPrismaCliCancellation,
  runPrismaJsonCommandEffect,
} from "../prisma-cli";
import { stripResourcePrefix } from "./projects";
import { getWorkspaceLabel, PrismaCliWorkspaceSchema, toPrismaWorkspace } from "./workspace";

const WhoamiResultSchema = Schema.Struct({
  authenticated: Schema.Boolean,
  workspace: Schema.optionalKey(Schema.NullOr(PrismaCliWorkspaceSchema)),
  source: Schema.optionalKey(Schema.NullOr(Schema.Literals(["stored", "environment"]))),
});
export type WhoamiResult = {
  authenticated: boolean;
  workspace: PrismaWorkspace | null;
  source: "stored" | "environment" | null;
};

const WorkspaceListResultSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      workspace: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
      current: Schema.Boolean,
    }),
  ),
});

const WorkspaceUseResultSchema = Schema.Struct({ workspace: PrismaCliWorkspaceSchema });

export const ensureAuthentication = Effect.fn("Deployment.ensureAuthentication")(
  function* (options: {
    packageManager: PackageManager;
    projectDir: string;
    output: Writable;
    allowInteractiveLogin: boolean;
    beforeInteractiveLogin?: () => void;
  }) {
    const whoami = Effect.fn("PrismaCli.whoami")(function* () {
      const raw = yield* runPrismaJsonCommandEffect({
        packageManager: options.packageManager,
        projectDir: options.projectDir,
        args: ["auth", "whoami"],
      });
      const result = yield* decodePrismaCommandResult(WhoamiResultSchema, raw);
      return {
        authenticated: result.authenticated,
        workspace: result.workspace ? toPrismaWorkspace(result.workspace) : null,
        source: result.source ?? null,
      } satisfies WhoamiResult;
    });

    const authState = yield* whoami();
    if (authState.authenticated) return authState;
    const loginCommand = getLocalPackageBinaryCommand(options.packageManager, "prisma", [
      "auth",
      "login",
    ]);
    if (!options.allowInteractiveLogin || process.stdin.isTTY !== true) {
      return yield* new CreateFailure({
        stage: "authenticate",
        reason: "not_authenticated",
        message: `Sign in first with ${loginCommand}, then run ${getRunScriptCommand(options.packageManager, "deploy")}.`,
      });
    }

    yield* Effect.sync(() => {
      options.beforeInteractiveLogin?.();
      log.info("Sign in to Prisma to deploy.", { output: options.output });
    });
    yield* runPrismaJsonCommandEffect({
      packageManager: options.packageManager,
      projectDir: options.projectDir,
      args: ["auth", "login"],
      interactive: true,
    }).pipe(
      Effect.mapError((error) =>
        isPrismaCliCancellation(error)
          ? new CreateCancellationError({ stage: "authenticate" })
          : error,
      ),
    );

    const authenticatedState = yield* whoami();
    if (!authenticatedState.authenticated) {
      return yield* new CreateFailure({
        stage: "authenticate",
        reason: "authentication_failed",
        message: "Prisma sign-in completed without an active workspace session.",
      });
    }
    return authenticatedState;
  },
);

const useWorkspace = Effect.fn("Deployment.useWorkspace")(function* (options: {
  packageManager: PackageManager;
  projectDir: string;
  workspace: string;
}) {
  const raw = yield* runPrismaJsonCommandEffect({
    packageManager: options.packageManager,
    projectDir: options.projectDir,
    args: ["auth", "workspace", "use", options.workspace],
  });
  return toPrismaWorkspace(
    (yield* decodePrismaCommandResult(WorkspaceUseResultSchema, raw)).workspace,
  );
});

export const selectDeploymentWorkspace = Effect.fn("Deployment.selectWorkspace")(
  function* (options: {
    packageManager: PackageManager;
    projectDir: string;
    shouldPrompt: boolean;
    workspace?: string;
    authState: WhoamiResult;
    beforePrompt?: () => void;
    afterPrompt?: () => void;
    output: Writable;
  }) {
    const activeWorkspace = options.authState.workspace;
    if (!activeWorkspace) {
      return yield* new CreateFailure({
        stage: "select_workspace",
        reason: "workspace_missing",
        message: "The active Prisma credential does not specify a workspace.",
      });
    }

    if (options.workspace) {
      if (options.authState.source === "environment") {
        if (
          stripResourcePrefix(options.workspace, "wksp") ===
            stripResourcePrefix(activeWorkspace.id, "wksp") ||
          options.workspace === activeWorkspace.name
        ) {
          return activeWorkspace;
        }
        return yield* new CreateFailure({
          stage: "select_workspace",
          reason: "workspace_mismatch",
          message: `The environment credential is fixed to workspace ${getWorkspaceLabel(activeWorkspace)}. Unset it before using --workspace ${options.workspace}.`,
        });
      }
      return yield* useWorkspace({
        packageManager: options.packageManager,
        projectDir: options.projectDir,
        workspace: options.workspace,
      });
    }

    if (!options.shouldPrompt || process.stdin.isTTY !== true) return activeWorkspace;
    const raw = yield* runPrismaJsonCommandEffect({
      packageManager: options.packageManager,
      projectDir: options.projectDir,
      args: ["auth", "workspace", "list"],
    });
    const available = yield* decodePrismaCommandResult(WorkspaceListResultSchema, raw);
    if (available.items.length <= 1) return activeWorkspace;

    yield* Effect.sync(() => options.beforePrompt?.());
    const selectedWorkspaceId = yield* Effect.tryPromise(() =>
      select({
        message: "Select Prisma workspace for deployment",
        initialValue: activeWorkspace.id,
        options: available.items.map(({ workspace, current }) => ({
          value: workspace.id,
          label: workspace.name ?? workspace.id,
          hint: current ? `${workspace.id}, current` : workspace.id,
        })),
        output: options.output,
      }),
    );
    if (isCancel(selectedWorkspaceId)) {
      return yield* new CreateCancellationError({ stage: "select_workspace" });
    }
    yield* Effect.sync(() => options.afterPrompt?.());
    if (selectedWorkspaceId === activeWorkspace.id) return activeWorkspace;
    return yield* useWorkspace({
      packageManager: options.packageManager,
      projectDir: options.projectDir,
      workspace: selectedWorkspaceId,
    });
  },
);
