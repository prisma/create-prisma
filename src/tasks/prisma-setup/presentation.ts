import path from "node:path";

import type { ComposerDeployResult, CreateNextStep } from "../../result";
import { isServiceTemplate } from "../../types";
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

export function showsComposerDevStep(
  context: PrismaSetupContext,
  options: PrismaSetupRunOptions,
): boolean {
  return (
    options.includeDevNextStep === true &&
    context.packageManager !== "deno" &&
    !isServiceTemplate(options.template)
  );
}

export function buildNextSteps(
  context: PrismaSetupContext,
  options: PrismaSetupRunOptions,
): CreateNextStep[] {
  const nextSteps = [...(options.prependNextSteps ?? [])];
  if (context.databaseProvider === "mongo") {
    nextSteps.push({
      command: "Set MONGODB_URL in your environment",
      description:
        "The app reads this secret when it starts. Set it in your shell for local runs and on Prisma Cloud before deploying.",
    });
  }
  const service = isServiceTemplate(options.template);
  if (service && options.includeDevNextStep) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "dev"),
      description:
        "Start the app with a local Prisma Postgres, which the dev script starts and migrates.",
    });
  } else if (showsComposerDevStep(context, options)) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "dev:composer"),
      description: "Build and start the app with Prisma Composer locally.",
    });
  } else if (options.includeDevNextStep) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "dev"),
      description: "Start the Deno app after setting DATABASE_URL in .env.",
    });
  }
  if (service) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "deploy"),
      description: context.shouldDeploy
        ? "Deploy again after a change. Apply new migrations to the production database first; see README.md."
        : "Deploy the app to Prisma Compute as one Service. The first deploy needs a database; see README.md.",
    });
  } else if (context.packageManager !== "deno") {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "deploy"),
      description: "Build and deploy the app with Prisma Composer.",
    });
  }
  return nextSteps;
}
