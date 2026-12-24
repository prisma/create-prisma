import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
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
      const contractPath = path.join(cwd, args[args.indexOf("--schema-path") + 1]!);
      await mkdir(path.dirname(contractPath), { recursive: true });
      await writeFile(contractPath, contract);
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

function runCreate(input: CreateCommandInput, run: typeof respond) {
  return applicationRuntime.runPromise(
    runCreateCommandEffect({
      name: "my-app",
      template: "minimal",
      packageManager: "bun",
      deploy: false,
      ...(input.yes ? {} : { json: true }),
      ...input,
    }).pipe(Effect.provideService(CommandRunner, { run, runChecked: run })),
  );
}

async function createApp(input: CreateCommandInput = {}, run = respond) {
  const result = await runCreate(input, run);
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

test("the monorepo gets AGENTS.md at its root and no CLAUDE.md", async () => {
  const { nextSteps, warnings } = await createApp({ template: "turborepo" });
  expect(await readAppFile("AGENTS.md")).toContain(BEGIN);
  expect(existsSync(appFile("CLAUDE.md"))).toBe(false);
  expect(warnings.join("\n")).not.toContain("CLAUDE.md");
  expect(nextSteps[1]).toEqual(readStep("Read my-app/AGENTS.md"));
});

test("an interrupted run leaves neither file, and a rerun writes them for its own agents", async () => {
  const failOnEmit = (spec: CommandSpec) =>
    spec.args.includes("emit")
      ? Effect.succeed({ exitCode: 1, stdout: "", stderr: "Could not emit" })
      : respond(spec);
  const interrupted = await runCreate({}, failOnEmit);
  expect(interrupted).toMatchObject({ ok: false, error: { stage: "emit_contract" } });
  expect(existsSync(appFile("AGENTS.md"))).toBe(false);
  expect(existsSync(appFile("CLAUDE.md"))).toBe(false);

  const { nextSteps, warnings } = await createApp({ force: true, skills: "cursor" });
  expect(await readAppFile("AGENTS.md")).toContain(".cursor/skills");
  expect(nextSteps[1]).toEqual(readStep("Read my-app/AGENTS.md"));
  expect(warnings.join("\n")).not.toContain("AGENTS.md");
});

test("both files are there when Git takes the first commit's files", async () => {
  let added: string[] = [];
  await createApp({}, (spec) => {
    if (spec.command !== "git") return respond(spec);
    return Effect.promise(async () => {
      if (spec.args[0] === "add") added = await readdir(spec.cwd);
      return { exitCode: 0, stdout: "", stderr: "" };
    });
  });
  expect(added).toEqual(expect.arrayContaining(["AGENTS.md", "CLAUDE.md"]));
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
  const agentsKept = expect.stringMatching(/^AGENTS\.md .*left it as it is.*\.agents\/skills/);
  const claudeKept = expect.stringMatching(/^CLAUDE\.md .*left it as it is.*@AGENTS\.md/);

  test("leaves an AGENTS.md that is there as it is, byte for byte", async () => {
    const utf16 = Buffer.from("\ufeff# House rules\r\n", "utf16le");
    await mkdir(path.join(rootDir, "my-app"));
    await writeFile(appFile("AGENTS.md"), utf16);
    const { nextSteps, warnings } = await createApp({ force: true });
    expect(Buffer.compare(await readFile(appFile("AGENTS.md")), utf16)).toBe(0);
    expect(warnings).toContainEqual(agentsKept);
    expect(warnings).not.toContainEqual(claudeKept);
    expect(JSON.stringify(nextSteps)).not.toContain("AGENTS.md");
  });

  test("names the chosen agent's folder in the warning about AGENTS.md", async () => {
    await writeAppFiles({ "AGENTS.md": "Mine\n" });
    const { warnings } = await createApp({ force: true, skills: "cursor" });
    expect(warnings).toContainEqual(expect.stringContaining(".cursor/skills"));
  });

  test.each([
    { template: "minimal", warns: true },
    { template: "turborepo", warns: false },
  ] as const)(
    "writes AGENTS.md beside a CLAUDE.md that is there in $template, with a warning: $warns",
    async ({ template, warns }) => {
      await writeAppFiles({ "CLAUDE.md": "Mine\n" });
      const { nextSteps, warnings } = await createApp({ force: true, template });
      expect(await readAppFile("CLAUDE.md")).toBe("Mine\n");
      expect(await readAppFile("AGENTS.md")).toContain(BEGIN);
      expect(warnings.some((warning) => warning.startsWith("CLAUDE.md"))).toBe(warns);
      if (warns) expect(warnings).toContainEqual(claudeKept);
      expect(warnings).not.toContainEqual(agentsKept);
      expect(nextSteps[1]).toEqual(readStep("Read my-app/AGENTS.md"));
    },
  );

  test("doesn't warn about CLAUDE.md when Claude isn't chosen", async () => {
    await writeAppFiles({ "CLAUDE.md": "Mine\n" });
    const { warnings } = await createApp({ force: true, skills: "cursor" });
    expect(await readAppFile("CLAUDE.md")).toBe("Mine\n");
    expect(warnings).not.toContainEqual(claudeKept);
  });

  test.each(["AGENTS.md", "CLAUDE.md"])("leaves a folder named %s alone", async (name) => {
    await mkdir(appFile(name), { recursive: true });
    const { warnings } = await createApp({ force: true });
    expect(await readdir(appFile(name))).toEqual([]);
    expect(warnings).toContainEqual(expect.stringContaining(`${name} was already there`));
  });

  test.each(["AGENTS.md", "CLAUDE.md"])("leaves a broken link named %s alone", async (name) => {
    await mkdir(path.join(rootDir, "my-app"));
    await symlink("../elsewhere.md", appFile(name));
    const { warnings } = await createApp({ force: true });
    expect(await readlink(appFile(name))).toBe("../elsewhere.md");
    expect(existsSync(path.join(rootDir, "elsewhere.md"))).toBe(false);
    expect(warnings).toContainEqual(expect.stringContaining(`${name} was already there`));
  });

  test("with --skills none touches neither file and says nothing about them", async () => {
    await createApp();
    const before = [await readAppFile("AGENTS.md"), await readAppFile("CLAUDE.md")];
    const { nextSteps, warnings } = await createApp({ force: true, skills: "none" });
    expect([await readAppFile("AGENTS.md"), await readAppFile("CLAUDE.md")]).toEqual(before);
    expect(JSON.stringify({ nextSteps, warnings })).not.toMatch(/AGENTS\.md|CLAUDE\.md/);
  });
});
