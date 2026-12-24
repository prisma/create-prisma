import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runCreateCommandEffect } from "../src/commands/create";
import { applicationRuntime } from "../src/runtime";
import { CommandRunner, type CommandSpec } from "../src/services/command-runner";
import { replaceAgentRules } from "../src/tasks/prisma-setup/agent-instructions";
import type { CreateCommandInput } from "../src/types";
import { ormInitResult, prismaSuccess, skillsInitResult } from "./prisma-json";

const BEGIN = "<!-- BEGIN:prisma-agent-rules -->";
const END = "<!-- END:prisma-agent-rules -->";

const contract = `capabilities {
  +postgres17
}

model User {
  id Int @id
}
`;

const envelope = (commandId: string, result: object) =>
  JSON.stringify({
    formatVersion: 1,
    ok: true,
    commandId,
    exitCode: 0,
    result,
    diagnostics: [],
    nextActions: [],
  });

const respond = ({ command, args, cwd }: CommandSpec) =>
  Effect.promise(async () => {
    if (command === "git") return "true\n";
    if (args.includes("--version")) return "1.4.5\n";
    if (args.includes("orm")) {
      await mkdir(path.join(cwd, "src/prisma"), { recursive: true });
      await writeFile(path.join(cwd, "src/prisma/contract.prisma"), contract);
      return prismaSuccess("orm.init", ormInitResult);
    }
    if (args.includes("emit")) return envelope("contract.emit", {});
    if (args.includes("plan")) {
      return envelope("migration.plan", { to: "a".repeat(64), path: "migrations/app/1_init" });
    }
    if (args.includes("ref")) return envelope("migration.ref.set", {});
    if (args.includes("init")) return prismaSuccess("init", skillsInitResult);
    return "";
  }).pipe(Effect.map((stdout) => ({ exitCode: 0, stdout, stderr: "" })));

let rootDir: string;
let previousCwd: string;

beforeEach(async () => {
  previousCwd = process.cwd();
  rootDir = await realpath(await mkdtemp(path.join(tmpdir(), "create-prisma-agents-")));
  process.chdir(rootDir);
});

afterEach(async () => {
  process.chdir(previousCwd);
  await rm(rootDir, { recursive: true, force: true });
});

async function createApp(input: CreateCommandInput = {}) {
  const result = await applicationRuntime.runPromise(
    runCreateCommandEffect({
      name: "my-app",
      template: "minimal",
      packageManager: "bun",
      deploy: false,
      ...(input.yes ? {} : { json: true }),
      ...input,
    }).pipe(Effect.provideService(CommandRunner, { run: respond, runChecked: respond })),
  );
  if (!result.ok || !("nextSteps" in result)) throw new Error(JSON.stringify(result));
  return result;
}

const appFile = (name: string) => path.join(rootDir, "my-app", name);
const readAppFile = (name: string) => readFile(appFile(name), "utf8");

async function writeAppFiles(files: Record<string, string>) {
  await mkdir(path.join(rootDir, "my-app"), { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(appFile(name), content);
}

const readStep = (command: string) => ({
  command,
  description: expect.stringContaining("coding agents"),
});

describe("a new app", () => {
  test("gets one marked block that says where the guides are and what to read first", async () => {
    await createApp();
    const agents = await readAppFile("AGENTS.md");
    expect(agents.startsWith(`${BEGIN}\n`)).toBe(true);
    expect(agents.endsWith(`${END}\n`)).toBe(true);
    expect(agents.split(".agents/skills")).toHaveLength(2);
    expect(agents).toContain("never to reset a database");
    expect(agents).not.toContain("{{");
  });

  test("gets at most ten lines, each from a goal to one page", async () => {
    await createApp();
    const lines = (await readAppFile("AGENTS.md"))
      .split("\n")
      .filter((line) => line.startsWith("- "));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(10);
    for (const line of lines) expect(line.match(/`[^`]+\.md`/g)).toHaveLength(1);
  });

  test.each([
    { skills: undefined, folder: ".agents/skills", claude: true },
    { skills: "claude", folder: ".claude/skills", claude: true },
    { skills: "cursor", folder: ".cursor/skills", claude: false },
    { skills: "devin,claude", folder: ".devin/skills", claude: true },
    { skills: "claude,agents", folder: ".agents/skills", claude: true },
  ])("with --skills $skills names $folder", async ({ skills, folder, claude }) => {
    await createApp(skills ? { skills } : {});
    const agents = await readAppFile("AGENTS.md");
    expect(agents.match(/\.\w+\/skills/g)).toEqual([folder]);
    expect(existsSync(appFile("CLAUDE.md"))).toBe(claude);
    if (claude) expect(await readAppFile("CLAUDE.md")).toBe("@AGENTS.md\n");
  });

  test("with --skills none gets neither file and no step about them", async () => {
    const { nextSteps, warnings } = await createApp({ skills: "none" });
    const files = await readdir(path.join(rootDir, "my-app"));
    expect(files).not.toContain("AGENTS.md");
    expect(files).not.toContain("CLAUDE.md");
    expect(JSON.stringify({ nextSteps, warnings })).not.toContain("AGENTS.md");
  });
});

describe("the next steps", () => {
  test.each(["postgres", "mongo"] as const)(
    "send agents to AGENTS.md directly after cd for %s",
    async (provider) => {
      const { nextSteps } = await createApp({ provider });
      expect(nextSteps.slice(0, 2)).toEqual([
        { command: "cd my-app", description: "Enter your new project directory." },
        readStep("Read my-app/AGENTS.md"),
      ]);
    },
  );

  test("start with AGENTS.md for an app in the current folder", async () => {
    await mkdir(path.join(rootDir, "my-app"));
    process.chdir(path.join(rootDir, "my-app"));
    const { nextSteps } = await createApp({ name: "." });
    expect(nextSteps[0]).toEqual(readStep("Read AGENTS.md"));
  });

  test("print the same step as text", async () => {
    let printed = "";
    const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed += String(chunk);
      return true;
    });
    try {
      await createApp({ yes: true });
    } finally {
      write.mockRestore();
    }
    expect(printed.indexOf("cd my-app")).toBeGreaterThan(-1);
    expect(printed.indexOf("Read my-app/AGENTS.md")).toBeGreaterThan(printed.indexOf("cd my-app"));
    expect(printed.indexOf("bun run dev:composer")).toBeGreaterThan(
      printed.indexOf("Read my-app/AGENTS.md"),
    );
  });
});

describe("--force in a folder with files", () => {
  test("keeps the user's own AGENTS.md and adds the block after it", async () => {
    await writeAppFiles({ "AGENTS.md": "# House rules\n\nUse tabs." });
    await createApp({ force: true });
    const agents = await readAppFile("AGENTS.md");
    expect(agents.startsWith(`# House rules\n\nUse tabs.\n\n${BEGIN}\n`)).toBe(true);
    expect(agents.endsWith(`${END}\n`)).toBe(true);
  });

  test("replaces an older block of ours and keeps the text around it", async () => {
    await writeAppFiles({
      "AGENTS.md": `Before\n\n${BEGIN}\nold text about .cursor/skills\n${END}\n\nAfter\n`,
    });
    await createApp({ force: true });
    const agents = await readAppFile("AGENTS.md");
    expect(agents.startsWith(`Before\n\n${BEGIN}\n`)).toBe(true);
    expect(agents.endsWith(`${END}\n\nAfter\n`)).toBe(true);
    expect(agents).not.toContain("old text");
    expect(agents.split(BEGIN)).toHaveLength(2);
  });

  test("leaves a CLAUDE.md that doesn't import AGENTS.md alone and warns", async () => {
    const claude = "Read `@AGENTS.md` if you like.\n";
    await writeAppFiles({ "CLAUDE.md": claude });
    const { warnings } = await createApp({ force: true });
    expect(await readAppFile("CLAUDE.md")).toBe(claude);
    expect(warnings).toContainEqual(expect.stringMatching(/CLAUDE\.md.*@AGENTS\.md/));
  });

  test.each(["# Notes\n\n@AGENTS.md\n", "See @./AGENTS.md for the rules.\n"])(
    "doesn't warn about a CLAUDE.md that imports it: %j",
    async (claude) => {
      await writeAppFiles({ "CLAUDE.md": claude });
      const { warnings } = await createApp({ force: true });
      expect(await readAppFile("CLAUDE.md")).toBe(claude);
      expect(warnings.join("\n")).not.toContain("CLAUDE.md");
    },
  );

  test("doesn't warn about a CLAUDE.md that is a link to AGENTS.md", async () => {
    await writeAppFiles({ "AGENTS.md": "Mine\n" });
    await symlink("AGENTS.md", appFile("CLAUDE.md"));
    const { warnings } = await createApp({ force: true });
    expect(warnings.join("\n")).not.toContain("CLAUDE.md");
  });

  test("doesn't warn about CLAUDE.md when Claude isn't chosen", async () => {
    await writeAppFiles({ "CLAUDE.md": "Mine\n" });
    const { warnings } = await createApp({ force: true, skills: "cursor" });
    expect(await readAppFile("CLAUDE.md")).toBe("Mine\n");
    expect(warnings.join("\n")).not.toContain("CLAUDE.md");
  });

  test("with --skills none removes only our block", async () => {
    await writeAppFiles({ "AGENTS.md": `Before\n\n${BEGIN}\nold\n${END}\n\nAfter\n` });
    const { nextSteps } = await createApp({ force: true, skills: "none" });
    expect(await readAppFile("AGENTS.md")).toBe("Before\n\nAfter\n");
    expect(JSON.stringify(nextSteps)).not.toContain("AGENTS.md");
  });

  test("with --skills none removes an AGENTS.md that held nothing but our block", async () => {
    await createApp();
    await createApp({ force: true, skills: "none" });
    expect(existsSync(appFile("AGENTS.md"))).toBe(false);
  });

  test("with --skills none leaves an AGENTS.md without our block as it is", async () => {
    await writeAppFiles({ "AGENTS.md": "Mine, no final newline" });
    await createApp({ force: true, skills: "none" });
    expect(await readAppFile("AGENTS.md")).toBe("Mine, no final newline");
  });
});

describe("replaceAgentRules", () => {
  const block = `${BEGIN}\nnew\n${END}`;

  test("adds the block when a marker is missing or the two are in the wrong order", () => {
    for (const text of [`a\n${BEGIN}\nb\n`, `${END}\na\n${BEGIN}\nb\n`]) {
      const once = replaceAgentRules(text, block);
      expect(once).toBe(`${text}\n${block}\n`);
      expect(replaceAgentRules(once, block)).toBe(once);
    }
  });

  test("keeps dollar signs in the block", () => {
    const dollars = `${BEGIN}\n$& $1\n${END}`;
    expect(replaceAgentRules(`a\n\n${block}\n`, dollars)).toBe(`a\n\n${dollars}\n`);
  });
});
