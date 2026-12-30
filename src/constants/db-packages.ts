import type { DatabaseProvider } from "../types";
import type { AvailableDependency } from "./dependencies";

export function getDbPackages(provider: DatabaseProvider): string {
  switch (provider) {
    case "postgres":
      return "@prisma/orm-postgres";
    case "mongo":
      return "@prisma/orm-mongo";
  }
}

// The ORM packages name each other as peers of one release, so the app lists every one
// itself and gets one installed copy of each. `bun run check:pins` compares each list
// with the @prisma/* peers of the provider's ORM package on npm.
export const ormPlatformPackages = {
  postgres: [
    "@prisma/orm-family-sql",
    "@prisma/orm-framework",
    "@prisma/orm-target-postgres",
    "@prisma/orm-toolchain",
  ],
  mongo: [
    "@prisma/orm-family-mongo",
    "@prisma/orm-framework",
    "@prisma/orm-target-mongo",
    "@prisma/orm-toolchain",
  ],
} as const satisfies Record<DatabaseProvider, readonly AvailableDependency[]>;

export type OrmPlatformPackage = (typeof ormPlatformPackages)[DatabaseProvider][number];

export function getOrmPlatformPackages(provider: DatabaseProvider): string[] {
  return [...ormPlatformPackages[provider]];
}

// The version Prisma Postgres runs. `prisma orm init` writes the newest version's capabilities.
export const PRISMA_POSTGRES_VERSION = 17;
