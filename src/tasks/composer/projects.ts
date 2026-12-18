import { Effect, Schema } from "effect";

import { CreateFailure } from "../../create-outcome";
import type { PrismaWorkspace } from "../../result";
import type { PackageManager, ProjectRegion } from "../../types";
import { decodePrismaCommandResult, runPrismaJsonCommandEffect } from "../prisma-cli";
import { getWorkspaceLabel, PrismaCliWorkspaceSchema, toPrismaWorkspace } from "./workspace";

const ProjectShowResultSchema = Schema.Struct({
  workspace: PrismaCliWorkspaceSchema,
  project: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        defaultRegion: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const BranchListResultSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ name: Schema.String })),
});

const ServiceListResultSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

const ProjectListResultSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
type ProjectListResult = typeof ProjectListResultSchema.Type;

export const stripResourcePrefix = (id: string, prefix: "proj" | "wksp") =>
  id.startsWith(`${prefix}_`) ? id.slice(prefix.length + 1) : id;

export function getConsoleProjectUrl(workspaceId: string, projectId: string): string {
  return `https://console.prisma.io/${encodeURIComponent(stripResourcePrefix(workspaceId, "wksp"))}/${encodeURIComponent(stripResourcePrefix(projectId, "proj"))}`;
}

export function findProjectNameCollisions(
  projects: ProjectListResult["items"],
  appName: string,
): ProjectListResult["items"] {
  return projects.filter((project) => project.name === appName);
}

/**
 * `prisma deploy` deploys into the project whose `logicalId` is the app name, else into the oldest
 * project whose display name is the app name, else it creates a project. This allows only a new
 * project, or a `logicalId` match that has no services yet, so a deploy never replaces a real app.
 */
export const ensureProjectNameAvailable = Effect.fn("Deployment.ensureProjectNameAvailable")(
  function* (options: {
    appName: string;
    packageManager: PackageManager;
    projectDir: string;
    workspace: PrismaWorkspace;
    region: ProjectRegion;
  }) {
    const runJson = <A>(schema: Schema.Codec<A>, args: string[]) =>
      runPrismaJsonCommandEffect({
        packageManager: options.packageManager,
        projectDir: options.projectDir,
        args,
      }).pipe(Effect.flatMap((raw) => decodePrismaCommandResult(schema, raw)));
    const workspaceLabel = `workspace ${getWorkspaceLabel(options.workspace)} (${options.workspace.id})`;

    const appProject = yield* runJson(ProjectShowResultSchema, [
      "project",
      "show",
      `@${options.appName}`,
    ]).pipe(
      Effect.map((result) => result.project),
      Effect.catchTag("PrismaCliCommandError", (error) =>
        error.code === "ADDRESS.NOT_FOUND" ? Effect.succeed(null) : Effect.fail(error),
      ),
    );

    if (appProject) {
      const { items: branches } = yield* runJson(BranchListResultSchema, [
        "branch",
        "list",
        "--project",
        appProject.id,
      ]);
      for (const branch of branches) {
        const { items: services } = yield* runJson(ServiceListResultSchema, [
          "service",
          "list",
          "--project",
          appProject.id,
          "--branch",
          branch.name,
        ]);
        if (services.length === 0) continue;
        return yield* new CreateFailure({
          stage: "check_project_name",
          reason: "project_name_collision",
          message: `The Prisma project "${appProject.name}" (${appProject.id}) in ${workspaceLabel} already has services for the app "${options.appName}", so deploying would replace them. Choose a different project name or delete the existing project in Prisma Console, then retry.`,
        });
      }
      // A project with no region has none to keep, so the app goes to the configured region.
      if (appProject.defaultRegion && appProject.defaultRegion !== options.region) {
        return yield* new CreateFailure({
          stage: "check_project_name",
          reason: "project_region_mismatch",
          message: `The Prisma project "${appProject.name}" (${appProject.id}) for the app "${options.appName}" is in ${appProject.defaultRegion}, but prisma.config.ts uses ${options.region}. Pass --region ${appProject.defaultRegion}, then retry.`,
        });
      }
      return;
    }

    const result = yield* runJson(ProjectListResultSchema, ["project", "list"]);
    const collisions = findProjectNameCollisions(result.items, options.appName);
    if (collisions.length === 0) return;
    const projectIds = collisions.map((project) => project.id).join(", ");
    return yield* new CreateFailure({
      stage: "check_project_name",
      reason: "project_name_collision",
      message: `A Prisma project named "${options.appName}" already exists in ${workspaceLabel}. Choose a different project name or delete the existing project (${projectIds}) in Prisma Console, then retry.`,
    });
  },
);

export const getProjectDetails = Effect.fn("Deployment.getProjectDetails")(function* (options: {
  packageManager: PackageManager;
  projectDir: string;
  appName: string;
}) {
  return yield* Effect.gen(function* () {
    const raw = yield* runPrismaJsonCommandEffect({
      packageManager: options.packageManager,
      projectDir: options.projectDir,
      args: ["project", "show", options.appName],
    });
    const result = yield* decodePrismaCommandResult(ProjectShowResultSchema, raw);
    if (!result.project) return undefined;
    return {
      workspace: toPrismaWorkspace(result.workspace),
      project: {
        id: result.project.id,
        name: result.project.name,
        consoleUrl: getConsoleProjectUrl(result.workspace.id, result.project.id),
      },
    };
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
});
