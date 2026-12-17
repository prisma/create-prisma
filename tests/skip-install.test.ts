import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { collectPrismaSetupContext } from "../src/tasks/setup-prisma";
import { buildNextSteps } from "../src/tasks/prisma-setup/presentation";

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
});
