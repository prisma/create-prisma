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

async function captureOutput(run: () => Promise<unknown>) {
  let printed = "";
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    printed += String(chunk);
    return true;
  });
  try {
    await run();
  } finally {
    write.mockRestore();
  }
  return printed;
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

  test("is told which words lead to the guide for sign-in, and for a setting or a key", async () => {
    await createApp();
    const agents = await readAppFile("AGENTS.md");
    const [signIn, setting, ...others] = agents
      .split("\n")
      .filter((line) => line.startsWith("When the user wants"));
    expect(signIn).toContain("sign-in, email, jobs that run at set times, or file uploads");
    expect(signIn).toContain("search it for `Building blocks`");
    expect(setting).toContain("don't read it from `process.env`");
    expect(setting).toContain("belongs in the database instead");
    expect(setting).toContain("search it for the plain text `provision(variable`");
    expect(others).toEqual([]);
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
  expect(nextSteps[0]).toEqual(readStep("Read my-app/AGENTS.md"));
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
  expect(nextSteps[0]).toEqual(readStep("Read my-app/AGENTS.md"));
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
    "send agents to AGENTS.md before cd for %s",
    async (provider) => {
      const { nextSteps } = await createApp({ provider });
      expect(nextSteps.slice(0, 2)).toEqual([
        readStep("Read my-app/AGENTS.md"),
        { command: "cd my-app", description: "Enter your new project directory." },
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
    const printed = await captureOutput(() => createApp({ yes: true }));
    expect(printed).toMatch(/Read my-app\/AGENTS\.md[^]*cd my-app[^]*bun run dev:composer/);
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
    expect(existsSync(appFile("CLAUDE.md"))).toBe(false);
    expect(JSON.stringify(nextSteps)).not.toContain("AGENTS.md");
  });

  test("names the chosen agent's folder in the warning about AGENTS.md", async () => {
    await writeAppFiles({ "AGENTS.md": "Mine\n" });
    const { warnings } = await createApp({ force: true, skills: "cursor" });
    expect(warnings).toContainEqual(expect.stringContaining(".cursor/skills"));
  });

  test("prints the warning also when the deployment fails", async () => {
    await writeAppFiles({ "AGENTS.md": "Mine\n" });
    const printed = await captureOutput(async () => {
      const result = await runCreate({ yes: true, force: true, deploy: true }, respond);
      expect(result).toMatchObject({ ok: false, error: { stage: "authenticate" } });
    });
    expect(printed).toMatch(/AGENTS\.md was already there[^]*Deploy failed/);
  });

  test.each(["minimal", "turborepo"] as const)(
    "writes AGENTS.md beside a CLAUDE.md that is there in %s, with a warning",
    async (template) => {
      await writeAppFiles({ "CLAUDE.md": "Mine\n" });
      const { nextSteps, warnings } = await createApp({ force: true, template });
      expect(await readAppFile("CLAUDE.md")).toBe("Mine\n");
      expect(await readAppFile("AGENTS.md")).toContain(BEGIN);
      expect(warnings).toContainEqual(claudeKept);
      expect(warnings).not.toContainEqual(agentsKept);
      expect(nextSteps[0]).toEqual(readStep("Read my-app/AGENTS.md"));
    },
  );

  test("doesn't warn about CLAUDE.md when Claude isn't chosen", async () => {
    await writeAppFiles({ "CLAUDE.md": "Mine\n" });
    const { warnings } = await createApp({ force: true, skills: "cursor" });
    expect(await readAppFile("CLAUDE.md")).toBe("Mine\n");
    expect(warnings).not.toContainEqual(claudeKept);
  });

  describe.each([
    { name: "AGENTS.md", template: "minimal" },
    { name: "CLAUDE.md", template: "minimal" },
    { name: "CLAUDE.md", template: "turborepo" },
  ] as const)("in $template with something else named $name", ({ name, template }) => {
    test("leaves a folder alone", async () => {
      await mkdir(appFile(name), { recursive: true });
      const { warnings } = await createApp({ force: true, template });
      expect(await readdir(appFile(name))).toEqual([]);
      expect(warnings).toContainEqual(expect.stringContaining(`${name} was already there`));
      if (name === "AGENTS.md") expect(existsSync(appFile("CLAUDE.md"))).toBe(false);
    });

    test("leaves a broken link alone, and warns where it would have written a file", async () => {
      await mkdir(path.join(rootDir, "my-app"));
      await symlink("../elsewhere.md", appFile(name));
      const { warnings } = await createApp({ force: true, template });
      expect(await readlink(appFile(name))).toBe("../elsewhere.md");
      expect(existsSync(path.join(rootDir, "elsewhere.md"))).toBe(false);
      expect(warnings.some((warning) => warning.startsWith(`${name} was already there`))).toBe(
        template === "minimal",
      );
      if (name === "AGENTS.md") expect(existsSync(appFile("CLAUDE.md"))).toBe(false);
    });
  });

  test("with --skills none touches neither file and says nothing about them", async () => {
    await createApp();
    const before = [await readAppFile("AGENTS.md"), await readAppFile("CLAUDE.md")];
    const { nextSteps, warnings } = await createApp({ force: true, skills: "none" });
    expect([await readAppFile("AGENTS.md"), await readAppFile("CLAUDE.md")]).toEqual(before);
    expect(JSON.stringify({ nextSteps, warnings })).not.toMatch(/AGENTS\.md|CLAUDE\.md/);
  });
});
