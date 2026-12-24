import { Effect, FileSystem } from "effect";
import path from "node:path";

import { renderTemplateTextEffect, resolveTemplatesDirEffect } from "../../templates/shared";
import type { AgentSkillTarget, CreateTemplate } from "../../types";

const CLAUDE_FILE_KEPT =
  "CLAUDE.md was already there, so create-prisma left it as it is. Claude Code reads AGENTS.md only if CLAUDE.md imports it, with the line @AGENTS.md.";

const agentsFileKept = (skillsFolder: string) =>
  `AGENTS.md was already there, so create-prisma left it as it is. The Prisma guides for coding agents are in ${skillsFolder}.`;

const getSkillsFolder = (skillAgents: readonly AgentSkillTarget[]) =>
  `.${skillAgents.includes("agents") ? "agents" : skillAgents[0]}/skills`;

const writeNewFile = Effect.fn("PrismaSetup.writeNewFile")(function* (
  filePath: string,
  content: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.writeFileString(filePath, content, { flag: "wx" }).pipe(
    Effect.as(true),
    Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false)),
  );
});

export type AgentInstructionsResult = { wroteAgentsFile: boolean; warnings: string[] };

export const writeAgentInstructions = Effect.fn("PrismaSetup.writeAgentInstructions")(function* (
  projectDir: string,
  template: CreateTemplate,
  skillAgents: readonly AgentSkillTarget[],
) {
  if (skillAgents.length === 0) {
    return { wroteAgentsFile: false, warnings: [] } satisfies AgentInstructionsResult;
  }
  const fs = yield* FileSystem.FileSystem;
  const skillsFolder = getSkillsFolder(skillAgents);
  const templateRoot = yield* resolveTemplatesDirEffect("templates/create/_agents");
  const agentsText = yield* renderTemplateTextEffect(path.join(templateRoot, "AGENTS.md.hbs"), {
    skillsFolder,
  });
  const claudePath = path.join(projectDir, "CLAUDE.md");
  const wroteAgentsFile = yield* writeNewFile(path.join(projectDir, "AGENTS.md"), agentsText);
  const warnings = wroteAgentsFile ? [] : [agentsFileKept(skillsFolder)];
  if (skillAgents.includes("claude")) {
    // Claude Code started in apps/server skips an import of the root's AGENTS.md, but reads the
    // file by itself when there is no CLAUDE.md.
    const keptClaudeFile =
      template === "turborepo"
        ? yield* fs.exists(claudePath)
        : !(yield* writeNewFile(claudePath, "@AGENTS.md\n"));
    if (keptClaudeFile && wroteAgentsFile) warnings.push(CLAUDE_FILE_KEPT);
  }
  return { wroteAgentsFile, warnings } satisfies AgentInstructionsResult;
});
