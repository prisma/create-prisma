import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  scaffoldCreateFrameworkTemplate,
  scaffoldCreateSharedTemplates,
} from "../src/templates/render-create-template";
import { createTemplates } from "../src/types";

const templatesRoot = path.join(import.meta.dir, "..", "templates");

test("no template ships a .gitignore, which npm leaves out of the package", async () => {
  const entries = await readdir(templatesRoot, { recursive: true });
  expect(entries.filter((entry) => path.basename(entry) === ".gitignore")).toEqual([]);
});

test("CI checks every template", async () => {
  const workflow = Bun.YAML.parse(
    await readFile(path.join(import.meta.dir, "../.github/workflows/publish.yml"), "utf8"),
  ) as { jobs: Record<string, { strategy?: { matrix: { template: string[] } } }> };
  expect(workflow.jobs["template-checks"]?.strategy?.matrix.template.toSorted()).toEqual(
    [...createTemplates].toSorted(),
  );
});

test.each([
  ["postgres", true],
  ["mongo", false],
] as const)(
  "the README of a %s project explains replacing the samples: %p",
  async (provider, explains) => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-template-"));
    try {
      await scaffoldCreateSharedTemplates({
        projectDir,
        projectName: "app",
        template: "minimal",
        provider,
        authoring: "psl",
        packageManager: "npm",
      });
      const readme = await readFile(path.join(projectDir, "README.md"), "utf8");
      expect(readme.includes("Replace the sample models")).toBe(explains);
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
);

test.each([...createTemplates])(
  "the %s template writes its ignore file as .gitignore",
  async (template) => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-template-"));
    try {
      await scaffoldCreateFrameworkTemplate({
        projectDir,
        projectName: "app",
        template,
        provider: "postgres",
        authoring: "psl",
        packageManager: "npm",
      });
      expect(existsSync(path.join(projectDir, "gitignore"))).toBe(false);
      expect(await readFile(path.join(projectDir, ".gitignore"), "utf8")).toContain("node_modules");
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
);

test.each(["next", "tanstack-start"] as const)(
  "the %s template commits .env.example and ignores real env files",
  async (template) => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-template-"));
    try {
      await scaffoldCreateFrameworkTemplate({
        projectDir,
        projectName: "app",
        template,
        provider: "postgres",
        authoring: "psl",
        packageManager: "npm",
      });
      const git = (...args: string[]) =>
        Bun.spawnSync(["git", ...args], { cwd: projectDir }).stdout.toString();
      git("init");
      expect(git("check-ignore", ".env", ".env.local", ".env.production", ".env.example")).toBe(
        ".env\n.env.local\n.env.production\n",
      );
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
);

test.each([
  ["npm", 'tsdown --watch --on-success "node dist/server.mjs"'],
  ["bun", "bun --watch src/main.ts"],
] as const)(
  "the Nest dev script under %s compiles with decorator metadata",
  async (packageManager, devScript) => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-template-"));
    try {
      await scaffoldCreateFrameworkTemplate({
        projectDir,
        projectName: "app",
        template: "nest",
        provider: "postgres",
        authoring: "psl",
        packageManager,
      });
      const packageJson = JSON.parse(await readFile(path.join(projectDir, "package.json"), "utf8"));
      expect(packageJson.scripts.dev).toBe(devScript);
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
);

test("an existing .gitignore keeps its lines and gains the template's missing ones", async () => {
  const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-template-"));
  try {
    await writeFile(path.join(projectDir, ".gitignore"), "secrets.txt\nnode_modules");
    await scaffoldCreateFrameworkTemplate({
      projectDir,
      projectName: "app",
      template: "next",
      provider: "postgres",
      authoring: "psl",
      packageManager: "npm",
    });
    const lines = (await readFile(path.join(projectDir, ".gitignore"), "utf8")).split("\n");
    expect(lines.slice(0, 2)).toEqual(["secrets.txt", "node_modules"]);
    expect(lines).toContain(".env*");
    expect(lines.filter((line) => line.replace(/^\//, "") === "node_modules")).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("#"))).toEqual([]);
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
});
