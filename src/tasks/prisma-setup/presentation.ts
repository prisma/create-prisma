import path from "node:path";

import type { ComposerDeployResult, CreateNextStep } from "../../result";
import { getRunScriptCommand } from "../../utils/package-manager";
import type { PrismaSetupContext, PrismaSetupRunOptions } from "./types";

export const formatNextSteps = (steps: CreateNextStep[]) =>
  steps.map((step) => `${step.command}\n  ${step.description}`).join("\n\n");

const formatPlatformTarget = (name: string | null, id: string) => (name ? `${name} (${id})` : id);

export function formatProjectSummary(options: {
  createdProjectPath?: string;
  deployment?: ComposerDeployResult;
}): string {
  const lines: string[] = [];
  if (options.createdProjectPath) lines.push(`Path: ${path.resolve(options.createdProjectPath)}`);
  if (options.deployment?.workspace) {
    lines.push(
      `Workspace: ${formatPlatformTarget(options.deployment.workspace.name, options.deployment.workspace.id)}`,
    );
  }
  if (options.deployment) {
    lines.push(
      `Project: ${
        options.deployment.project.id
          ? formatPlatformTarget(options.deployment.project.name, options.deployment.project.id)
          : options.deployment.project.name
      }`,
    );
    lines.push(`App: ${options.deployment.appUrl ?? options.deployment.appName}`);
    if (options.deployment.project.consoleUrl) {
      lines.push(`Console: ${options.deployment.project.consoleUrl}`);
    }
  }
  return lines.join("\n");
}

export function buildNextSteps(
  context: PrismaSetupContext,
  options: PrismaSetupRunOptions,
): CreateNextStep[] {
  const nextSteps = [...(options.prependNextSteps ?? [])];
  if (context.databaseProvider === "mongo") {
    nextSteps.push({
      command: "Set MONGODB_URL for Prisma Composer",
      description:
        "dev:composer and deploys connect with MONGODB_URL; the dev script uses DATABASE_URL from .env. Set MONGODB_URL in your shell for local Composer runs and on Prisma Cloud before deploying.",
    });
  }
  if (options.includeDevNextStep) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "dev:composer"),
      description: "Build and start the app with Prisma Composer locally.",
    });
  }
  nextSteps.push({
    command: getRunScriptCommand(context.packageManager, "deploy"),
    description:
      context.databaseProvider === "postgres" && !context.shouldDeploy
        ? "Build the app, create its hosted Prisma Postgres database, and deploy it to Prisma Compute."
        : "Build and deploy the app with Prisma Composer.",
  });
  return nextSteps;
}
