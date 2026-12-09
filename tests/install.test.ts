import { describe, expect, test } from "bun:test";
import { Effect, FileSystem } from "effect";
import { existsSync, readFileSync } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  dependencyVersionMap,
  effectPackages,
  PRISMA_DENO_CLI_PACKAGE,
} from "../src/constants/dependencies";
import { applicationRuntime } from "../src/runtime";
import {
  CommandExecutionError,
  CommandRunner,
  type CommandSpec,
} from "../src/services/command-runner";
import { ormPlatformPackages } from "../src/constants/db-packages";
import { scaffoldCreateTemplate } from "../src/templates/render-create-template";
import {
  getComposerScriptMap,
  getServiceScriptMap,
  writeCreateTemplateDependencies,
  writePrismaDependencies,
  writeYarnPeerDependencies,
} from "../src/tasks/install";
import {
  authoringStyles,
  createTemplates,
  databaseProviders,
  isServiceTemplate,
  packageManagers,
  type PackageManager,
} from "../src/types";
import {
  getInstallArgs,
  getLocalPackageBinaryArgs,
  getPackageExecutionArgs,
  getRunScriptCommand,
  verifyPackageManagerEffect,
} from "../src/utils/package-manager";

const effectPins = Object.fromEntries(
  effectPackages.map((name) => [name, dependencyVersionMap.effect]),
);

type PackageJson = {
  name?: string;
  workspaces?: string[];
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: Record<string, string>;
  scripts?: Record<string, string>;
};

const tsdownTemplates: ReadonlySet<string> = new Set(["minimal", "hono", "elysia", "nest"]);

async function withPackageJson<T>(run: (projectDir: string) => Promise<T>): Promise<T> {
  const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-install-"));
  try {
    await writeFile(path.join(projectDir, "package.json"), '{"name":"app"}\n');
    return await run(projectDir);
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
}

async function readPackageJson(projectDir: string): Promise<PackageJson> {
  return JSON.parse(await readFile(path.join(projectDir, "package.json"), "utf8")) as PackageJson;
}

function pinned(names: (keyof typeof dependencyVersionMap)[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, dependencyVersionMap[name]]));
}

function verifyPackageManager(
  manager: PackageManager,
  stdout: string | undefined,
  fileSystem?: Partial<FileSystem.FileSystem>,
) {
  const probes: Array<{ spec: CommandSpec; manifest: PackageJson }> = [];
  const result = applicationRuntime.runPromise(
    verifyPackageManagerEffect(manager).pipe(
      Effect.provideService(CommandRunner, {
        run: () => Effect.die("Unexpected unchecked command"),
        runChecked: (spec) => {
          const manifest = JSON.parse(readFileSync(path.join(spec.cwd, "package.json"), "utf8"));
          probes.push({ spec, manifest });
          return stdout === undefined
            ? Effect.fail(
                new CommandExecutionError({
                  command: spec.command,
                  args: [...spec.args],
                  stdout: "",
                  stderr: "",
                  childProcessFailure: "command_not_found",
                }),
              )
            : Effect.succeed({ exitCode: 0, stdout, stderr: "" });
        },
      }),
      fileSystem ? Effect.provide(FileSystem.layerNoop(fileSystem)) : (effect) => effect,
    ),
  );
  return { result, probes };
}

async function pathExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe("writePrismaDependencies", () => {
  test("writes the Prisma 8 Postgres runtime and Composer-ready scripts", async () => {
    await withPackageJson(async (projectDir) => {
      await writePrismaDependencies("postgres", "pnpm", "psl", projectDir);
      const packageJson = await readPackageJson(projectDir);

      expect(packageJson.dependencies).toMatchObject({
        "@prisma/orm-postgres": dependencyVersionMap["@prisma/orm-postgres"],
      });
      expect(packageJson.dependencies?.dotenv).toBeUndefined();
      expect(packageJson.devDependencies).toMatchObject({
        prisma: dependencyVersionMap.prisma,
        "@prisma/dev": dependencyVersionMap["@prisma/dev"],
      });
      expect(packageJson.scripts).toMatchObject({
        "contract:emit": "prisma contract emit",
        migrate: "prisma db migrate",
        "skills:sync": "prisma skills sync || exit 0",
      });
      expect(packageJson.scripts?.["db:seed"]).toBeUndefined();
    });
  });

  test("omits the skills:sync script when no agent skills are wanted", async () => {
    await withPackageJson(async (projectDir) => {
      await writePrismaDependencies("postgres", "pnpm", "psl", projectDir, { skillsSync: false });
      const packageJson = await readPackageJson(projectDir);

      expect(packageJson.scripts?.["skills:sync"]).toBeUndefined();
      expect(packageJson.scripts?.["contract:emit"]).toBe("prisma contract emit");
    });
  });

  test("adds the MongoDB runtime and direct peer dependencies", async () => {
    await withPackageJson(async (projectDir) => {
      await writePrismaDependencies("mongo", "bun", "typescript", projectDir);
      const packageJson = await readPackageJson(projectDir);
      expect(packageJson.dependencies).toMatchObject({
        "@prisma/orm-mongo": dependencyVersionMap["@prisma/orm-mongo"],
        "@prisma/orm-family-mongo": dependencyVersionMap["@prisma/orm-family-mongo"],
        "@prisma/orm-framework": dependencyVersionMap["@prisma/orm-framework"],
        "@prisma/orm-target-mongo": dependencyVersionMap["@prisma/orm-target-mongo"],
        "@prisma/orm-toolchain": dependencyVersionMap["@prisma/orm-toolchain"],
        arktype: dependencyVersionMap.arktype,
        mongodb: dependencyVersionMap.mongodb,
        "temporal-polyfill": dependencyVersionMap["temporal-polyfill"],
      });
      expect(packageJson.dependencies?.["@prisma/orm-postgres"]).toBeUndefined();
      expect(packageJson.devDependencies?.["@prisma/dev"]).toBeUndefined();
      expect(packageJson.scripts?.["db:seed"]).toBeUndefined();
    });
  });

  test("adds the peer dependencies Yarn does not install", async () => {
    const expected = {
      postgres: {
        dependencies: pinned([
          "@prisma/cli-engine",
          "@prisma/composer",
          "@prisma/composer-prisma-cloud",
          "@prisma/management-api-sdk",
          "@prisma/orm-family-sql",
          "@prisma/orm-framework",
          "@prisma/orm-postgres",
          "@prisma/orm-target-postgres",
          "@prisma/orm-toolchain",
          "alchemy",
          "effect",
          "pg",
          "temporal-polyfill",
        ]),
        devDependencies: pinned([
          "@prisma/dev",
          "@types/node",
          "@types/pg",
          "prisma",
          "tsdown",
          "tsx",
          "typescript",
        ]),
      },
      mongo: {
        dependencies: pinned([
          "@prisma/cli-engine",
          "@prisma/composer",
          "@prisma/composer-prisma-cloud",
          "@prisma/management-api-sdk",
          "@prisma/orm-family-mongo",
          "@prisma/orm-family-sql",
          "@prisma/orm-framework",
          "@prisma/orm-mongo",
          "@prisma/orm-postgres",
          "@prisma/orm-target-mongo",
          "@prisma/orm-target-postgres",
          "@prisma/orm-toolchain",
          "alchemy",
          "arktype",
          "effect",
          "mongodb",
          "pg",
          "temporal-polyfill",
        ]),
        devDependencies: pinned([
          "@types/node",
          "@types/pg",
          "prisma",
          "tsdown",
          "tsx",
          "typescript",
        ]),
      },
    };
    for (const provider of databaseProviders) {
      await withPackageJson(async (projectDir) => {
        const options = { template: "minimal", packageManager: "yarn", projectDir } as const;
        await writeCreateTemplateDependencies(options);
        await writePrismaDependencies(provider, "yarn", "psl", projectDir);
        await writeYarnPeerDependencies(options);
        const { dependencies, devDependencies } = await readPackageJson(projectDir);

        expect({ dependencies, devDependencies }).toEqual(expected[provider]);
      });
    }
  });

  test("leaves peer dependencies to package managers that install them", async () => {
    for (const packageManager of packageManagers.filter((name) => name !== "yarn")) {
      for (const provider of databaseProviders) {
        await withPackageJson(async (projectDir) => {
          const options = { template: "minimal", packageManager, projectDir } as const;
          await writeCreateTemplateDependencies(options);
          await writePrismaDependencies(provider, packageManager, "psl", projectDir);
          const before = await readPackageJson(projectDir);
          await writeYarnPeerDependencies(options);

          expect(await readPackageJson(projectDir)).toEqual(before);
          if (provider === "mongo") expect(before.dependencies?.pg).toBeUndefined();
          expect(before.devDependencies?.["@prisma/cli-engine"]).toBeUndefined();
        });
      }
    }
  });

  test("adds Yarn peers to every package.json of a Turborepo app", async () => {
    const expected = {
      postgres: {
        root: {
          dependencies: pinned([
            "@prisma/cli-engine",
            "@prisma/composer",
            "@prisma/composer-prisma-cloud",
            "@prisma/management-api-sdk",
            "@prisma/orm-family-sql",
            "@prisma/orm-framework",
            "@prisma/orm-postgres",
            "@prisma/orm-target-postgres",
            "@prisma/orm-toolchain",
            "alchemy",
            "effect",
            "pg",
            "temporal-polyfill",
          ]),
          devDependencies: pinned([
            "@prisma/dev",
            "@types/node",
            "@types/pg",
            "prisma",
            "turbo",
            "typescript",
          ]),
        },
        database: {
          dependencies: pinned([
            "@prisma/cli-engine",
            "@prisma/management-api-sdk",
            "@prisma/orm-family-sql",
            "@prisma/orm-framework",
            "@prisma/orm-postgres",
            "@prisma/orm-target-postgres",
            "@prisma/orm-toolchain",
            "pg",
            "temporal-polyfill",
          ]),
          devDependencies: pinned(["@types/pg", "typescript"]),
        },
      },
      mongo: {
        root: {
          dependencies: pinned([
            "@prisma/cli-engine",
            "@prisma/composer",
            "@prisma/composer-prisma-cloud",
            "@prisma/management-api-sdk",
            "@prisma/orm-family-mongo",
            "@prisma/orm-family-sql",
            "@prisma/orm-framework",
            "@prisma/orm-mongo",
            "@prisma/orm-postgres",
            "@prisma/orm-target-mongo",
            "@prisma/orm-target-postgres",
            "@prisma/orm-toolchain",
            "alchemy",
            "arktype",
            "effect",
            "mongodb",
            "pg",
            "temporal-polyfill",
          ]),
          devDependencies: pinned(["@types/node", "@types/pg", "prisma", "turbo", "typescript"]),
        },
        database: {
          dependencies: pinned([
            "@prisma/cli-engine",
            "@prisma/management-api-sdk",
            "@prisma/orm-family-mongo",
            "@prisma/orm-framework",
            "@prisma/orm-mongo",
            "@prisma/orm-target-mongo",
            "@prisma/orm-toolchain",
            "arktype",
            "mongodb",
            "temporal-polyfill",
          ]),
          devDependencies: pinned(["typescript"]),
        },
      },
    };
    const server = {
      dependencies: { "@repo/database": "workspace:*" },
      devDependencies: pinned(["@types/node", "tsdown", "tsx", "typescript"]),
    };
    for (const provider of databaseProviders) {
      const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-yarn-turborepo-"));
      try {
        const options = { template: "turborepo", packageManager: "yarn", projectDir } as const;
        await scaffoldCreateTemplate({
          ...options,
          projectName: "yarn-turborepo",
          provider,
          authoring: "psl",
        });
        await writeCreateTemplateDependencies(options);
        await writePrismaDependencies(provider, "yarn", "psl", projectDir, {
          template: "turborepo",
        });
        await writeYarnPeerDependencies(options);
        const sections = async (relativeDir: string) => {
          const { dependencies, devDependencies } = await readPackageJson(
            path.join(projectDir, relativeDir),
          );
          return { dependencies, devDependencies };
        };

        expect(await sections(".")).toEqual(expected[provider].root);
        expect(await sections("apps/server")).toEqual(server);
        expect(await sections("packages/database")).toEqual(expected[provider].database);
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    }
  });

  test("writes Deno-native Prisma scripts without Composer dependencies", async () => {
    await withPackageJson(async (projectDir) => {
      await writePrismaDependencies("postgres", "deno", "psl", projectDir);
      const packageJson = await readPackageJson(projectDir);

      expect(packageJson.dependencies).toMatchObject({
        "@prisma/orm-postgres": dependencyVersionMap["@prisma/orm-postgres"],
        dotenv: dependencyVersionMap.dotenv,
      });
      expect(packageJson.devDependencies).toMatchObject({
        "@types/node": dependencyVersionMap["@types/node"],
        prisma: dependencyVersionMap.prisma,
      });
      expect(packageJson.devDependencies?.["@prisma/cli-engine"]).toBeUndefined();
      expect(packageJson.devDependencies?.["@prisma/dev"]).toBeUndefined();
      expect(packageJson.scripts).toMatchObject({
        "contract:emit": `deno run -A npm:${PRISMA_DENO_CLI_PACKAGE} contract emit`,
        "db:init": `deno run -A --env-file=.env npm:${PRISMA_DENO_CLI_PACKAGE} db init`,
      });
    });
  });
});

describe("Composer package-manager commands", () => {
  test("accepts any npm version and returns it", async () => {
    for (const [stdout, version] of [
      ["10.9.3\n", [10, 9, 3]],
      ["11.6.0\n", [11, 6, 0]],
      ["12.2.0\n", [12, 2, 0]],
      ["11.0.0-pre.1\n", [11, 0, 0]],
      ["11.0.0-pre.1+build.7\n", [11, 0, 0]],
    ] as const) {
      await expect(verifyPackageManager("npm", stdout).result).resolves.toEqual({
        version: stdout.trim(),
        parts: version,
      });
    }
  });

  test("rejects npm output that is not a version", async () => {
    for (const output of ["", "11.6.", "11..0", "11.6.1e3", "11.0x6.0", "11.06.0"]) {
      await expect(verifyPackageManager("npm", `${output}\n`).result).rejects.toMatchObject({
        reason: "package_manager_check_failed",
        message: `Could not determine the installed npm version: ${output}`,
      });
    }
  });

  test("probes the selected package manager once in a generated project manifest", async () => {
    for (const [manager, args, stdout, packageManager, version] of [
      ["npm", ["--version"], "11.6.0\n", "npm@10.9.3", [11, 6, 0]],
      ["pnpm", ["--version"], "11.28.5\n", "pnpm@11.28.5", [11, 28, 5]],
      ["yarn", ["--version"], "4.18.1\n", "yarn@4.18.1", [4, 18, 1]],
      ["bun", ["--version"], "1.4.2\n", "bun@1.4.2", [1, 4, 2]],
      ["deno", ["-V"], "deno 2.9.4\n", undefined, [2, 9, 4]],
    ] as const) {
      const { result, probes } = verifyPackageManager(manager, stdout);
      await expect(result).resolves.toEqual({ version: version.join("."), parts: version });
      expect(probes).toHaveLength(1);
      expect(probes[0]!.spec).toMatchObject({ command: manager, args: [...args] });
      expect(probes[0]!.spec.cwd).not.toBe(process.cwd());
      expect(probes[0]!.manifest.packageManager).toBe(packageManager);
      expect(existsSync(probes[0]!.spec.cwd)).toBe(false);
    }
  });

  test("rejects a missing package manager, unsupported Yarn, and a probe it cannot prepare", async () => {
    const unwritable = { makeTempDirectoryScoped: () => Effect.succeed("unwritable") };
    for (const [stdout, fileSystem, reason] of [
      [undefined, undefined, "package_manager_not_found"],
      ["1.22.22\n", undefined, "unsupported_package_manager_version"],
      ["2.4.3\n", undefined, "unsupported_package_manager_version"],
      ["4.9.4\n", undefined, "unsupported_package_manager_version"],
      ["4.13.0\n", unwritable, "package_manager_check_failed"],
    ] as const) {
      await expect(verifyPackageManager("yarn", stdout, fileSystem).result).rejects.toMatchObject({
        stage: "validate_input",
        reason,
      });
    }
  });

  test("uses each selected package manager for Prisma CLI execution", () => {
    for (const packageManager of ["npm", "pnpm", "yarn", "bun"] as const) {
      expect(getComposerScriptMap(packageManager)["composer:deploy"]).toBe("prisma deploy");
      expect(getComposerScriptMap(packageManager)["composer:dev"]).toBe("prisma dev");
    }
    expect(getComposerScriptMap("bun")["composer:destroy"]).toBeUndefined();
    expect(getComposerScriptMap("deno")).toEqual({});
  });

  test("keeps installs package-manager native", () => {
    for (const packageManager of packageManagers) {
      expect(getInstallArgs(packageManager)).toEqual({
        command: packageManager,
        args: packageManager === "deno" ? ["install", "--minimum-dependency-age=0"] : ["install"],
      });
    }
  });

  test("allows create-prisma to resolve freshly published packages with Deno", () => {
    expect(getPackageExecutionArgs("deno", ["prisma@8.0.0-rc.17", "orm", "init"])).toEqual({
      command: "deno",
      args: ["run", "-A", "--minimum-dependency-age=0", "npm:prisma@8.0.0-rc.17", "orm", "init"],
    });
  });

  test("runs the installed Prisma CLI without registry fallback", () => {
    expect(getLocalPackageBinaryArgs("npm", "prisma", ["contract", "emit"])).toEqual({
      command: "npm",
      args: ["exec", "--offline", "--yes=false", "--", "prisma", "contract", "emit"],
    });
    expect(getLocalPackageBinaryArgs("deno", "prisma", ["contract", "emit"])).toEqual({
      command: "deno",
      args: [
        "run",
        "-A",
        "--frozen",
        `npm:prisma@${dependencyVersionMap.prisma}`,
        "contract",
        "emit",
      ],
    });
  });
});

describe("generated templates", () => {
  test("records the agent skills choice in prisma.config.ts and the Nuxt postinstall", async () => {
    for (const skillAgents of [[], ["claude", "cursor"]] as const) {
      for (const template of ["minimal", "nuxt"] as const) {
        const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-skills-"));
        try {
          await scaffoldCreateTemplate({
            projectDir,
            projectName: "skills-app",
            template,
            provider: "postgres",
            authoring: "psl",
            packageManager: "npm",
            skillAgents,
          });
          const prismaConfig = await readFile(path.join(projectDir, "prisma.config.ts"), "utf8");
          const packageJson = await readPackageJson(projectDir);

          expect(prismaConfig).toContain(
            `agents: [${skillAgents.map((agent) => `"${agent}"`).join(", ")}],`,
          );
          if (template === "nuxt") {
            expect(packageJson.scripts?.postinstall).toBe(
              skillAgents.length === 0 ? "nuxt prepare" : "nuxt prepare && npm run skills:sync",
            );
          }
        } finally {
          await rm(projectDir, { recursive: true, force: true });
        }
      }
    }
  });

  test("declares the detected npm when it runs on every supported Node.js release, else npm 10.9.3", async () => {
    for (const [packageManagerVersion, expected] of [
      [{ version: "10.9.7", parts: [10, 9, 7] }, "npm@10.9.7"],
      [{ version: "11.6.0", parts: [11, 6, 0] }, "npm@11.6.0"],
      [{ version: "11.0.0-pre.1", parts: [11, 0, 0] }, "npm@11.0.0-pre.1"],
      [{ version: "11.0.0-pre.1+build.7", parts: [11, 0, 0] }, "npm@11.0.0-pre.1+build.7"],
      [{ version: "12.2.0", parts: [12, 2, 0] }, "npm@10.9.3"],
      [{ version: "9.9.4", parts: [9, 9, 4] }, "npm@10.9.3"],
      [undefined, "npm@10.9.3"],
    ] as const) {
      const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-npm-manifest-"));
      try {
        await scaffoldCreateTemplate({
          projectDir,
          projectName: "npm-app",
          template: "turborepo",
          provider: "postgres",
          authoring: "psl",
          packageManager: "npm",
          packageManagerVersion,
        });
        expect((await readPackageJson(projectDir)).packageManager).toBe(expected);
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    }
  });

  test("renders Composer into every supported combination", async () => {
    // Service templates have no Composer app; the next test covers them.
    for (const template of createTemplates.filter((name) => !isServiceTemplate(name))) {
      for (const provider of databaseProviders) {
        for (const authoring of authoringStyles) {
          for (const packageManager of packageManagers) {
            if (packageManager === "deno" && (template !== "minimal" || provider !== "postgres")) {
              continue;
            }

            const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-matrix-"));
            try {
              await scaffoldCreateTemplate({
                projectDir,
                projectName: "matrix-app",
                template,
                provider,
                authoring,
                packageManager,
              });
              await writeCreateTemplateDependencies({ template, packageManager, projectDir });
              await writePrismaDependencies(provider, packageManager, authoring, projectDir, {
                template,
              });
              await writeYarnPeerDependencies({ template, packageManager, projectDir });

              const packageJson = await readPackageJson(projectDir);
              expect(packageJson.devDependencies?.["@prisma/dev"]).toBe(
                provider === "postgres" && packageManager !== "deno"
                  ? dependencyVersionMap["@prisma/dev"]
                  : undefined,
              );
              expect(packageJson.dependencies?.["@prisma/dev"]).toBeUndefined();
              if (packageManager === "bun") {
                expect(packageJson.packageManager).toBe("bun@1.4.2");
              }
              if (packageManager === "npm") {
                expect(packageJson.packageManager).toBe("npm@10.9.3");
              }
              const prismaSourceRelative =
                template === "turborepo" ? "packages/database/src" : "src/prisma";
              const dbSource = await readFile(
                path.join(projectDir, prismaSourceRelative, "db.ts"),
                "utf8",
              );
              const seedSource = await readFile(
                path.join(projectDir, prismaSourceRelative, "seed.ts"),
                "utf8",
              );
              const usersSource = await readFile(
                path.join(projectDir, prismaSourceRelative, "users.ts"),
                "utf8",
              );
              const tsconfig = await readFile(path.join(projectDir, "tsconfig.json"), "utf8");

              if (packageManager === "deno") {
                const denoPrismaConfig = await readFile(
                  path.join(projectDir, "prisma.config.ts"),
                  "utf8",
                );
                expect(denoPrismaConfig.includes("requiredCapabilities")).toBe(authoring === "psl");
                if (authoring === "psl") {
                  expect(denoPrismaConfig).toContain(
                    "requiredCapabilities: [...postgres17, ...postgresDriver]",
                  );
                }
                expect(packageJson.dependencies?.["@prisma/orm-postgres"]).toBe(
                  dependencyVersionMap["@prisma/orm-postgres"],
                );
                for (const name of ormPlatformPackages.postgres) {
                  expect(packageJson.dependencies?.[name]).toBeUndefined();
                }
                expect(await pathExists(path.join(projectDir, "deno.json"))).toBe(true);
                expect(await pathExists(path.join(projectDir, "module.ts"))).toBe(false);
                expect(await pathExists(path.join(projectDir, "service.ts"))).toBe(false);
                expect(await pathExists(path.join(projectDir, "prisma.config.ts"))).toBe(true);
                expect(await pathExists(path.join(projectDir, "prisma-composer.config.ts"))).toBe(
                  false,
                );
                expect(packageJson.dependencies?.["@prisma/composer"]).toBeUndefined();
                expect(packageJson.scripts).toMatchObject({
                  build: "deno check src/index.ts",
                  dev: "deno run -A --env-file=.env --watch src/index.ts",
                  start: "deno run -A --env-file=.env src/index.ts",
                });
                expect(packageJson.scripts?.deploy).toBeUndefined();
                expect(dbSource).toContain('Deno.env.get("DATABASE_URL")');
                expect(dbSource).not.toContain('import service from "../../service.ts"');
                expect(seedSource).not.toContain("connect()");
                expect(usersSource).toContain("await seed()");
                continue;
              }

              const moduleSource = await readFile(path.join(projectDir, "module.ts"), "utf8");
              const serviceSource = await readFile(path.join(projectDir, "service.ts"), "utf8");
              const prismaConfig = await readFile(
                path.join(projectDir, "prisma.config.ts"),
                "utf8",
              );

              const dbPackageJson =
                template === "turborepo"
                  ? await readPackageJson(path.join(projectDir, "packages/database"))
                  : packageJson;
              expect(dbPackageJson.dependencies?.["temporal-polyfill"]).toBe(
                dependencyVersionMap["temporal-polyfill"],
              );
              const polyfillImport = dbSource.indexOf('import "temporal-polyfill/global";');
              expect(polyfillImport).toBeGreaterThanOrEqual(0);
              if (provider === "mongo") {
                expect(dbSource.indexOf('from "@prisma/orm-mongo/runtime";')).toBeGreaterThan(
                  polyfillImport,
                );
              }
              if (provider === "postgres") {
                expect(moduleSource).toContain(
                  'import { appRoot, resolve } from "@prisma/composer";',
                );
                expect(moduleSource).toContain(
                  'name === "production" ? "production" : "@contract"',
                );
                if (authoring === "psl") {
                  expect(prismaConfig).toContain(
                    "requiredCapabilities: [...postgres17, ...postgresDriver]",
                  );
                } else {
                  expect(prismaConfig).not.toContain("requiredCapabilities");
                }
                expect(dbPackageJson.dependencies?.pg).toBe(dependencyVersionMap.pg);
              } else {
                expect(moduleSource).toContain('import { appRoot } from "@prisma/composer";');
              }
              const platformManifests =
                template === "turborepo" ? [packageJson, dbPackageJson] : [packageJson];
              for (const manifest of platformManifests) {
                for (const name of ormPlatformPackages[provider]) {
                  expect(manifest.dependencies?.[name]).toBe(dependencyVersionMap[name]);
                }
              }
              expect(moduleSource).toContain('export default appRoot("matrix-app",');
              expect(packageJson.scripts?.deploy).toBeDefined();
              expect(packageJson.dependencies).toHaveProperty("@prisma/composer");
              expect(packageJson.dependencies).toHaveProperty("alchemy");
              expect(prismaConfig).toContain("orm: ormConfig({");
              expect(prismaConfig).toContain('import { definePrismaConfig } from "prisma/config"');
              expect(prismaConfig).toContain('agents: ["claude", "cursor", "agents", "devin"]');
              expect(prismaConfig).toContain("composer: composer({");
              expect(prismaConfig).toContain('entry: "./module.ts"');
              expect(prismaConfig).toContain('prismaCloud({ region: "us-east-1" })');
              expect(prismaConfig).toContain("state: prismaState()");
              expect(prismaConfig).not.toContain("configPath:");
              expect(await pathExists(path.join(projectDir, "prisma-composer.config.ts"))).toBe(
                false,
              );
              expect(prismaConfig.includes("nextjsBuild()")).toBe(template === "next");
              expect(tsconfig).toContain('"node"');
              expect(serviceSource).toContain("compute({");
              expect(dbSource).not.toContain(".connect(");
              expect(seedSource).not.toContain("connect");
              expect(seedSource).toContain("export function seed()");
              expect(usersSource).toContain("await seed()");
              expect(
                await pathExists(path.join(projectDir, prismaSourceRelative, "starter-data.ts")),
              ).toBe(false);
              if (template === "turborepo") {
                const server = await readPackageJson(path.join(projectDir, "apps/server"));
                const database = await readPackageJson(path.join(projectDir, "packages/database"));
                expect(server.devDependencies?.["@prisma/dev"]).toBeUndefined();
                expect(database.devDependencies?.["@prisma/dev"]).toBeUndefined();
                const root = await readPackageJson(projectDir);
                expect(packageJson.workspaces).toEqual(["apps/*", "packages/*"]);
                expect(packageJson.devDependencies?.turbo).toBe(dependencyVersionMap.turbo);
                expect(server.name).toBe("@repo/server");
                expect(server.dependencies?.["@repo/database"]).toBe(
                  packageManager === "npm" ? "*" : "workspace:*",
                );
                expect(database.name).toBe("@repo/database");
                expect(database.dependencies).toHaveProperty(
                  provider === "postgres" ? "@prisma/orm-postgres" : "@prisma/orm-mongo",
                );
                const yarn = packageManager === "yarn";
                const version = (name: keyof typeof dependencyVersionMap, present: boolean) =>
                  present ? dependencyVersionMap[name] : undefined;
                expect(root.dependencies?.["@prisma/orm-postgres"]).toBe(
                  version("@prisma/orm-postgres", provider === "postgres" || yarn),
                );
                expect(root.dependencies?.pg).toBe(version("pg", yarn));
                expect(root.devDependencies?.["@types/pg"]).toBe(version("@types/pg", yarn));
                expect(root.dependencies?.["temporal-polyfill"]).toBe(
                  version("temporal-polyfill", yarn),
                );
                expect(root.dependencies?.arktype).toBe(version("arktype", provider === "mongo"));
                expect(root.dependencies?.mongodb).toBe(
                  version("mongodb", provider === "mongo" && yarn),
                );
                for (const manifest of [root, database]) {
                  for (const name of [
                    "@prisma/cli-engine",
                    "@prisma/management-api-sdk",
                  ] as const) {
                    expect(manifest.dependencies?.[name]).toBe(version(name, yarn));
                  }
                }
                expect(database.dependencies?.["@prisma/orm-postgres"]).toBe(
                  version("@prisma/orm-postgres", provider === "postgres"),
                );
                expect(database.dependencies?.pg).toBe(version("pg", provider === "postgres"));
                expect(database.devDependencies?.["@types/pg"]).toBe(
                  version("@types/pg", provider === "postgres"),
                );
                expect(database.dependencies?.["temporal-polyfill"]).toBe(
                  dependencyVersionMap["temporal-polyfill"],
                );
                for (const name of ["arktype", "mongodb"] as const) {
                  expect(database.dependencies?.[name]).toBe(version(name, provider === "mongo"));
                }
                expect(database.devDependencies?.["@prisma/cli-engine"]).toBeUndefined();
                expect(root.dependencies).toHaveProperty(
                  provider === "postgres" ? "@prisma/orm-postgres" : "@prisma/orm-mongo",
                );
                expect(database.scripts).toEqual({
                  typecheck: "tsc --noEmit --project tsconfig.json",
                });
                expect(serviceSource).toContain('entry: "./apps/server/dist/server.mjs"');
                expect(serviceSource).not.toContain("nextjs");
                expect(server.scripts?.build).toBe("tsdown");
                expect(server.devDependencies?.tsdown).toBe(dependencyVersionMap.tsdown);
                expect(await pathExists(path.join(projectDir, "apps/web"))).toBe(false);
                for (const manifest of [root, server, database]) {
                  expect(manifest.dependencies?.next).toBeUndefined();
                  expect(manifest.dependencies?.react).toBeUndefined();
                }
                expect(
                  await readFile(path.join(projectDir, "apps/server/tsdown.config.ts"), "utf8"),
                ).toContain('entry: { server: "src/index.ts" }');
                expect(
                  await readFile(path.join(projectDir, "apps/server/src/index.ts"), "utf8"),
                ).toContain('response.end("Hello World!")');
                expect(dbSource).toContain('import service from "../../../service.ts"');
                expect(await pathExists(path.join(projectDir, "src/prisma"))).toBe(false);
              }
              if (tsdownTemplates.has(template)) {
                expect(packageJson.engines?.node).toBe("^22.18.0 || ^24.11.0 || >=26.0.0");
                expect(packageJson.scripts?.build).toBe("tsdown");
                expect(packageJson.devDependencies).toHaveProperty("tsdown");
                expect(packageJson.devDependencies).not.toHaveProperty("esbuild");
                const buildSource = await readFile(
                  path.join(projectDir, "tsdown.config.ts"),
                  "utf8",
                );
                expect(buildSource).toContain("defineConfig({");
                expect(buildSource).toContain(
                  `entry: { server: "${template === "nest" ? "src/main.ts" : "src/index.ts"}" }`,
                );
                expect(buildSource).toContain("alwaysBundle: (id)");
                expect(buildSource).toContain("onlyBundle: false");
                expect(buildSource).toContain("codeSplitting: false");
                if (template === "nest") {
                  expect(buildSource).toContain("neverBundle: optionalNestDependencies");
                } else {
                  expect(buildSource).not.toContain("optionalNestDependencies");
                }
              } else {
                expect(await pathExists(path.join(projectDir, "tsdown.config.ts"))).toBe(false);
              }
              if (template === "elysia") {
                const serverSource = await readFile(path.join(projectDir, "src/index.ts"), "utf8");
                expect(serverSource).toContain('adapter: "Bun" in globalThis ? undefined : node()');
                expect(serverSource).toContain('.listen({ port, hostname: "0.0.0.0" })');
              }
              if (template === "nest") {
                const usersServiceSource = await readFile(
                  path.join(projectDir, "src/users.service.ts"),
                  "utf8",
                );
                const usersControllerSource = await readFile(
                  path.join(projectDir, "src/users.controller.ts"),
                  "utf8",
                );
                expect(usersServiceSource).toContain("@Inject(PrismaService)");
                expect(usersControllerSource).toContain("@Inject(UsersService)");
              }
              if (template === "svelte") {
                const viteConfig = await readFile(path.join(projectDir, "vite.config.ts"), "utf8");
                expect(viteConfig).not.toContain("noExternal");
                expect(serviceSource).toContain('dependencies: "external"');
              }
              if (template === "astro") {
                expect(serviceSource).toContain('dependencies: "external"');
              }
              if (template === "nuxt") {
                expect(packageJson.scripts?.postinstall).toBe(
                  `nuxt prepare && ${getRunScriptCommand(packageManager, "skills:sync")}`,
                );
              }
              if (provider === "postgres") {
                expect(moduleSource).toContain("postgres({");
                expect(moduleSource).toContain('config: "./prisma.config.ts"');
                expect(prismaConfig).toContain("connection: process.env.DATABASE_URL!");
                expect(seedSource).toContain("conflictOn: { email: user.email }");
                const composerSource = await readFile(
                  path.join(projectDir, prismaSourceRelative, "composer.ts"),
                  "utf8",
                );
                if (authoring === "typescript") {
                  expect(composerSource).toContain(
                    'import type { Contract } from "./generated/contract.d.ts";',
                  );
                  expect(composerSource).toContain(
                    'import contractJson from "./generated/contract.json"',
                  );
                } else {
                  expect(composerSource).toContain(
                    'import type { Contract } from "./contract.d.ts";',
                  );
                  expect(composerSource).toContain("dataContract<Contract>(contractJson)");
                }
              } else {
                expect(moduleSource).toContain(
                  'provision(variable.secret({ name: "MONGODB_URL" }))',
                );
                expect(moduleSource).toContain("provision(app, { input: { databaseUrl } })");
                expect(prismaConfig).toContain("connection: process.env.DATABASE_URL!");
                expect(seedSource).not.toContain(".prisma-composer");
              }
              if (authoring === "typescript") {
                expect(prismaConfig).toContain(`output: "./${prismaSourceRelative}/generated"`);
                expect(dbSource).toContain(
                  'import type { Contract } from "./generated/contract.d.ts";',
                );
                expect(dbSource).toContain('import contractJson from "./generated/contract.json"');
              } else {
                expect(prismaConfig).not.toContain("output:");
                expect(dbSource).toContain('import type { Contract } from "./contract.d.ts";');
              }
              expect(dbSource).toContain(
                "export const contract = contractFromJson<Contract>(contractJson);",
              );
              expect(dbSource).toMatch(/(?:postgres|mongo)\(\{ contract[,\s}]/);
              expect(dbSource).not.toContain("contractJson,");
              expect(await pathExists(path.join(projectDir, "prisma-next.config.ts"))).toBe(false);
              expect(await pathExists(path.join(projectDir, "deno.json"))).toBe(false);
              if (template === "nuxt" || template === "svelte" || template === "tanstack-start") {
                const pagePath =
                  template === "nuxt"
                    ? "app/pages/index.vue"
                    : template === "svelte"
                      ? "src/routes/+page.svelte"
                      : "src/routes/index.tsx";
                const pageSource = await readFile(path.join(projectDir, pagePath), "utf8");
                expect(pageSource).toMatch(/timeZone: ["']UTC["']/);
              }
              if (packageManager === "pnpm") {
                expect(packageJson.pnpm).toBeUndefined();
                const frameworkBuildAllowances =
                  template === "next"
                    ? ["  sharp: true", "  unrs-resolver: true"]
                    : template === "astro"
                      ? ["  sharp: true"]
                      : [];
                expect(await readFile(path.join(projectDir, "pnpm-workspace.yaml"), "utf8")).toBe(
                  [
                    ...(template === "turborepo"
                      ? ["packages:", '  - "apps/*"', '  - "packages/*"']
                      : []),
                    "autoInstallPeers: true",
                    "allowBuilds:",
                    "  esbuild: true",
                    "  msgpackr-extract: true",
                    ...frameworkBuildAllowances,
                    "  workerd: true",
                    "minimumReleaseAgeExclude:",
                    '  - "@prisma/*"',
                    "overrides:",
                    ...effectPackages.map((name) =>
                      name === "effect"
                        ? `  effect: "${dependencyVersionMap.effect}"`
                        : `  "${name}": "${dependencyVersionMap.effect}"`,
                    ),
                    "",
                  ].join("\n"),
                );
              } else if (packageManager === "yarn") {
                expect(packageJson.resolutions).toEqual(effectPins);
                expect(await readFile(path.join(projectDir, ".yarnrc.yml"), "utf8")).toBe(
                  'nodeLinker: node-modules\nnpmPreapprovedPackages:\n  - "prisma"\n  - "@prisma/*"\n',
                );
              } else {
                expect(packageJson.overrides).toEqual({
                  ...effectPins,
                  ...(packageManager === "npm"
                    ? { "@vitejs/devtools": dependencyVersionMap["@vitejs/devtools"] }
                    : {}),
                });
              }
            } finally {
              await rm(projectDir, { recursive: true, force: true });
            }
          }
        }
      }
    }
  }, 30_000);

  test("renders hono-service as a Prisma Service app with no Composer", async () => {
    for (const authoring of authoringStyles) {
      for (const packageManager of packageManagers.filter((name) => name !== "deno")) {
        const projectDir = await mkdtemp(path.join(tmpdir(), "create-prisma-service-"));
        try {
          const template = "hono-service";
          await scaffoldCreateTemplate({
            projectDir,
            projectName: "service-app",
            template,
            provider: "postgres",
            authoring,
            packageManager,
          });
          await writeCreateTemplateDependencies({ template, packageManager, projectDir });
          await writePrismaDependencies("postgres", packageManager, authoring, projectDir, {
            template,
          });
          await writeYarnPeerDependencies({ template, packageManager, projectDir });

          for (const composerFile of ["module.ts", "service.ts", "src/prisma/composer.ts"]) {
            expect(await pathExists(path.join(projectDir, composerFile))).toBe(false);
          }
          const prismaConfig = await readFile(path.join(projectDir, "prisma.config.ts"), "utf8");
          expect(prismaConfig).toContain("orm: ormConfig({");
          expect(prismaConfig).not.toContain("composer");
          expect(prismaConfig).not.toContain("prismaCloud");

          const packageJson = await readPackageJson(projectDir);
          for (const name of ["@prisma/composer", "@prisma/composer-prisma-cloud", "alchemy"]) {
            expect(packageJson.dependencies?.[name]).toBeUndefined();
          }
          expect(packageJson.dependencies?.hono).toBeDefined();
          expect(packageJson.devDependencies?.["@prisma/dev"]).toBe(
            dependencyVersionMap["@prisma/dev"],
          );
          expect(packageJson.devDependencies?.tsdown).toBe(dependencyVersionMap.tsdown);
          expect(packageJson.scripts?.deploy).toBe("prisma deploy");
          expect(packageJson.scripts?.build).toBe("tsdown");
          expect(packageJson.scripts?.start).toBe("node dist/server.mjs");
          expect(packageJson.scripts?.dev).toContain("src/dev.ts");
          for (const script of ["composer:dev", "composer:deploy", "dev:composer"]) {
            expect(packageJson.scripts?.[script]).toBeUndefined();
          }

          const dbSource = await readFile(path.join(projectDir, "src/prisma/db.ts"), "utf8");
          expect(dbSource).not.toContain("service.ts");
          expect(dbSource).toContain("const databaseUrl = process.env.DATABASE_URL;");
          expect(dbSource).toContain("postgres({ contract, url: databaseUrl })");
          const devSource = await readFile(path.join(projectDir, "src/dev.ts"), "utf8");
          expect(devSource).toContain('name: "service-app"');
          expect(devSource).toContain('persistenceMode: "stateful"');
          expect(devSource).toContain('spawn("prisma", ["db", "migrate", "--no-advance-ref"]');
          expect(await readFile(path.join(projectDir, "tsdown.config.ts"), "utf8")).toContain(
            'entry: { server: "src/index.ts" }',
          );
          const readme = await readFile(path.join(projectDir, "README.md"), "utf8");
          expect(readme).toContain("deployed to Prisma Compute as one Service");
          expect(readme).not.toContain("module.ts");
        } finally {
          await rm(projectDir, { recursive: true, force: true });
        }
      }
    }
  }, 30_000);

  test("Service apps deploy with prisma deploy, which builds them itself", () => {
    expect(getServiceScriptMap()).toEqual({ deploy: "prisma deploy" });
  });
});
