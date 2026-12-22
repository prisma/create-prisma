import type { CreateTemplate, PackageManager } from "../types";
import { ormPlatformPackages } from "./db-packages";

// Exact, because every app uses Composer: one prisma version carries one Composer and one
// ORM version, and an update that moves only some of them stops the prisma commands.
const COMPOSER_VERSION = "0.45.0";
const ORM_VERSION = "8.0.0-rc.29";
// The MongoDB packages are published at their own maturity level: 8.0.1-ea.0 beside 8.0.1.
const ORM_MONGO_VERSION = "8.0.0-rc.29";

export const dependencyVersionMap = {
  "@astrojs/node": "^11.1.9",
  "@elysia/node": "^1.4.6",
  "@prisma/composer": COMPOSER_VERSION,
  "@prisma/composer-prisma-cloud": COMPOSER_VERSION,
  // Yarn apps list it as a dev dependency, because Yarn does not install peer
  // dependencies. Must match the version the prisma CLI depends on;
  // `bun run check:pins` verifies that.
  "@prisma/cli-engine": "0.12.2",
  "@prisma/dev": "0.27.0",
  // Yarn apps list it as a dev dependency, as the CLI engine's peer. Must match the
  // version the prisma CLI depends on, so the CLI and the engine share one copy;
  // `bun run check:pins` verifies that. Bump create-prisma's own devDependency with it: the
  // --region list is type-checked against that SDK.
  "@prisma/management-api-sdk": "1.119.0",
  "@prisma/orm-family-mongo": ORM_MONGO_VERSION,
  "@prisma/orm-family-sql": ORM_VERSION,
  "@prisma/orm-framework": ORM_VERSION,
  "@prisma/orm-mongo": ORM_MONGO_VERSION,
  // Must match both @prisma/composer-prisma-cloud's peerDependency (or npm
  // install fails with ERESOLVE) and the @prisma/orm-toolchain the prisma CLI
  // bundles (or `prisma contract emit` rejects the ORM packages).
  // `bun run check:pins` verifies both.
  "@prisma/orm-postgres": ORM_VERSION,
  "@prisma/orm-target-mongo": ORM_MONGO_VERSION,
  "@prisma/orm-target-postgres": ORM_VERSION,
  "@prisma/orm-toolchain": ORM_VERSION,
  "@sveltejs/adapter-node": "^6.0.0",
  "@types/node": "^26.6.5",
  "@types/pg": "^8.20.0",
  "@vitejs/devtools": "0.7.6",
  alchemy: "2.0.0-beta.88",
  arktype: "^2.2.9",
  dotenv: "^18.0.10",
  effect: "4.2.0",
  mongodb: "^7.7.0",
  "mongodb-memory-server": "^12.0.0",
  nitro: "^3.0.261103-rc",
  pg: "^8.22.0",
  // Must match the @prisma/composer-cli version this prisma release depends on.
  // `bun run check:pins` verifies that against the Composer pins above.
  prisma: "8.0.0-rc.45",
  // Node 22 and 24, and Node 26 builds without Temporal, need it for Temporal-backed date fields.
  "temporal-polyfill": "^1.0.8",
  tsdown: "^0.23.1",
  turbo: "2.11.14",
  tsx: "^4.23.15",
  typescript: "^6.0.3",
} as const;

// Pinned to the effect version as a set: @effect/* siblings depend on each other with
// caret ranges, so a newer sibling floats in and imports effect modules the pinned
// effect lacks.
export const effectPackages = [
  "effect",
  "@effect/platform-bun",
  "@effect/platform-node",
  "@effect/platform-node-shared",
  "@effect/vitest",
] as const;

export const PRISMA_PLATFORM_CLI_PACKAGE = `prisma@${dependencyVersionMap.prisma}`;

export type AvailableDependency = keyof typeof dependencyVersionMap;

// Yarn does not install peer dependencies, so a Yarn app lists the required peers
// of each key here in every package.json that lists the key. The keys are the
// Prisma packages create-prisma writes, the ORM's platform packages among them, and
// alchemy; an empty list means the package has no required peer. `bun run check:pins`
// verifies each list and its versions against npm, for these keys only. The peers of
// other packages an app lists, such as pg, mongodb and the framework packages, are not
// checked.
export const yarnPeerDependencies = {
  "@prisma/cli-engine": ["@prisma/management-api-sdk"],
  "@prisma/composer": [],
  "@prisma/composer-prisma-cloud": ["@prisma/orm-postgres", "@types/pg", "pg"],
  "@prisma/dev": [],
  "@prisma/management-api-sdk": [],
  "@prisma/orm-family-mongo": ["@prisma/orm-framework", "@prisma/orm-toolchain"],
  "@prisma/orm-family-sql": ["@prisma/orm-framework", "@prisma/orm-toolchain"],
  "@prisma/orm-framework": [],
  "@prisma/orm-mongo": [...ormPlatformPackages.mongo, "mongodb", "temporal-polyfill"],
  "@prisma/orm-postgres": [...ormPlatformPackages.postgres, "@types/pg", "pg", "temporal-polyfill"],
  "@prisma/orm-target-mongo": [
    "@prisma/orm-family-mongo",
    "@prisma/orm-framework",
    "@prisma/orm-toolchain",
    "mongodb",
    "temporal-polyfill",
  ],
  "@prisma/orm-target-postgres": [
    "@prisma/orm-family-sql",
    "@prisma/orm-framework",
    "@prisma/orm-toolchain",
    "@types/pg",
    "pg",
    "temporal-polyfill",
  ],
  "@prisma/orm-toolchain": ["@prisma/cli-engine", "@prisma/orm-framework"],
  alchemy: ["effect"],
  // Also the peers of @prisma/orm-toolchain, which prisma.config.ts loads when the
  // prisma CLI runs it.
  prisma: ["@prisma/cli-engine", "@prisma/orm-framework"],
} as const satisfies Partial<Record<AvailableDependency, readonly AvailableDependency[]>>;

type DependencySections = { dependencies: string[]; devDependencies: string[] };

export function getMissingYarnPeerDependencies(manifest: {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}): DependencySections {
  const peersOf = yarnPeerDependencies as Partial<Record<string, readonly string[]>>;
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);
  const missing: DependencySections = { dependencies: [], devDependencies: [] };
  const addPeersOf = (packageName: string, section: keyof DependencySections) => {
    for (const peer of peersOf[packageName] ?? []) {
      if (declared.has(peer)) continue;
      declared.add(peer);
      missing[peer.startsWith("@types/") ? "devDependencies" : section].push(peer);
      addPeersOf(peer, section);
    }
  };
  for (const name of Object.keys(manifest.dependencies ?? {})) addPeersOf(name, "dependencies");
  for (const name of Object.keys(manifest.devDependencies ?? {})) {
    addPeersOf(name, "devDependencies");
  }
  return missing;
}

export type CreateTemplateDependencyTarget = {
  packageJsonPath: string;
  dependencies: string[];
  devDependencies: string[];
  customDependencies?: Record<string, string>;
};

export function getDependencyVersion(packageName: string): string | undefined {
  return dependencyVersionMap[packageName as AvailableDependency];
}

function usesTsdown(template: CreateTemplate): boolean {
  return (
    template === "minimal" || template === "hono" || template === "elysia" || template === "nest"
  );
}

export function getCreateTemplateDependencies(
  template: CreateTemplate,
  packageManager: PackageManager,
): CreateTemplateDependencyTarget[] {
  const dependencies = ["@prisma/composer", "@prisma/composer-prisma-cloud", "alchemy"];
  const devDependencies: string[] = [];

  if (usesTsdown(template)) {
    devDependencies.push("tsdown");
    if (template !== "nest") devDependencies.push("tsx");
  }
  if (template === "minimal") {
    devDependencies.push("typescript");
  }
  if (template === "elysia") {
    dependencies.push("@elysia/node");
    devDependencies.push("@types/node");
  }
  if (template === "svelte") {
    devDependencies.push("@sveltejs/adapter-node");
  }
  if (template === "astro") {
    dependencies.push("@astrojs/node");
  }
  if (template === "tanstack-start") {
    devDependencies.push("nitro");
  }
  if (template === "turborepo") devDependencies.push("turbo", "typescript");

  const targets: CreateTemplateDependencyTarget[] = [
    {
      packageJsonPath: "package.json",
      dependencies,
      devDependencies,
    },
  ];
  if (template === "turborepo") {
    targets.push({
      packageJsonPath: "apps/server/package.json",
      dependencies: [],
      devDependencies: ["@types/node", "tsdown", "tsx", "typescript"],
      customDependencies: {
        "@repo/database": packageManager === "npm" ? "*" : "workspace:*",
      },
    });
    targets.push({
      packageJsonPath: "packages/database/package.json",
      dependencies: [],
      devDependencies: ["typescript"],
    });
  }
  return targets;
}
