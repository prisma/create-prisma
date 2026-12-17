import path from "node:path";

import type { ComposerDeployResult, CreateNextStep } from "../../result";
import { getInstallCommand, getRunScriptCommand } from "../../utils/package-manager";
import type { PackageManager } from "../../types";
import type { PrismaSetupContext, PrismaSetupRunOptions } from "./types";

const formatPrismaCliCommand = (packageManager: PackageManager, args: string[]) => {
  const cli = args.join(" ");
  switch (packageManager) {
    case "pnpm":
      return `pnpm exec prisma ${cli}`;
    case "yarn":
      return `yarn prisma ${cli}`;
    case "bun":
      return `bunx prisma ${cli}`;
    case "npm":
    default:
      return `npx prisma ${cli}`;
  }
};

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
      command: "Set MONGODB_URL in your environment",
      description:
        "The app reads this secret when it starts. Set it in your shell for local runs and on Prisma Cloud before deploying.",
    });
  }
  if (options.includeDevNextStep) {
    nextSteps.push({
      command: getRunScriptCommand(context.packageManager, "dev:composer"),
      description: "Build and start the app with Prisma Composer locally.",
    });
  }
  if (context.skipInstall) {
    nextSteps.push({
      command: getInstallCommand(context.packageManager),
      description: "Install dependencies once you are ready to run the project.",
    });
    nextSteps.push({
      command: formatPrismaCliCommand(context.packageManager, ["contract", "emit"]),
      description: "Generate the Prisma contract artifacts that --skip-install left out.",
    });
  }
  nextSteps.push({
    command: getRunScriptCommand(context.packageManager, "deploy"),
    description: "Build and deploy the app with Prisma Composer.",
  });
  return nextSteps;
}
