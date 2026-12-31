import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { collectPrismaSetupContext } from "../src/tasks/setup-prisma";
import { buildNextSteps } from "../src/tasks/prisma-setup/presentation";
import { getExistingPrismaInitArgs } from "../src/tasks/prisma-setup/commands";

async function withTempProject<T>(run: (projectDir: string) => Promise<T>): Promise<T> {
  const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-skip-install-"));
  try {
    return await run(projectDir);
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
}

describe("--skip-install", () => {
  test("records the flag on the setup context", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm", skipInstall: true },
        { projectDir },
      );
      expect(context.skipInstall).toBe(true);
    });
  });

  test("defaults to installing dependencies", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm" },
        { projectDir },
      );
      expect(context.skipInstall).toBe(false);
    });
  });

  test("prints the install and contract commands it left out", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm", skipInstall: true },
        { projectDir },
      );
      const commands = buildNextSteps(context, {}).map((step) => step.command);
      expect(commands).toContain("pnpm install");
      expect(commands).toContain("pnpm exec prisma contract emit");
    });
  });

  test("leaves the install steps out of a normal run", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm" },
        { projectDir },
      );
      const commands = buildNextSteps(context, {}).map((step) => step.command);
      expect(commands).not.toContain("pnpm install");
      expect(commands).not.toContain("pnpm exec prisma contract emit");
    });
  });
  test("rejects --skip-install together with --deploy", async () => {
    await withTempProject(async (projectDir) => {
      await expect(
        collectPrismaSetupContext(
          { json: true, deploy: true, packageManager: "pnpm", skipInstall: true },
          { projectDir },
        ),
      ).rejects.toMatchObject({ stage: "collect_context", reason: "invalid_input" });
    });
  });

  test("adds --skip-install to the existing-app init command", () => {
    expect(
      getExistingPrismaInitArgs({ json: true, skipInstall: true, provider: "postgresql" }),
    ).toEqual(["orm", "init", "--target", "postgres", "--skip-install"]);
    expect(getExistingPrismaInitArgs({ json: true, provider: "postgresql" })).toEqual([
      "orm",
      "init",
      "--target",
      "postgres",
    ]);
  });

  test("never deploys a scaffold-only run", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, packageManager: "pnpm", skipInstall: true },
        { projectDir },
      );
      expect(context.shouldDeploy).toBe(false);
    });
  });

  test("puts the deferred steps before the development command", async () => {
    await withTempProject(async (projectDir) => {
      const context = await collectPrismaSetupContext(
        { json: true, deploy: false, packageManager: "pnpm", skipInstall: true, skills: "claude" },
        { projectDir },
      );
      const commands = buildNextSteps(context, { includeDevNextStep: true }).map(
        (step) => step.command,
      );
      expect(commands.indexOf("pnpm install")).toBeLessThan(
        commands.indexOf("pnpm exec prisma contract emit"),
      );
      expect(commands.indexOf("pnpm exec prisma contract emit")).toBeLessThan(
        commands.indexOf("pnpm exec prisma migration plan --name init"),
      );
      expect(commands.indexOf("pnpm exec prisma migration plan --name init")).toBeLessThan(
        commands.indexOf("pnpm run dev:composer"),
      );
      expect(commands).toContain("pnpm exec prisma init --yes --skills=claude");
    });
  });
});
