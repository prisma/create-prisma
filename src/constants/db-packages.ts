import type { DatabaseProvider } from "../types";

export function getDbPackages(provider: DatabaseProvider): string {
  switch (provider) {
    case "postgres":
      return "@prisma/orm-postgres";
    case "mongo":
      return "@prisma/orm-mongo";
  }
}

// The ORM packages name each other as exact-version peers, so the app lists every one
// itself and gets one installed copy of each.
export function getOrmPlatformPackages(provider: DatabaseProvider): string[] {
  switch (provider) {
    case "postgres":
      return [
        "@prisma/orm-framework",
        "@prisma/orm-family-sql",
        "@prisma/orm-target-postgres",
        "@prisma/orm-toolchain",
      ];
    case "mongo":
      return [
        "@prisma/orm-framework",
        "@prisma/orm-family-mongo",
        "@prisma/orm-target-mongo",
        "@prisma/orm-toolchain",
      ];
  }
}
