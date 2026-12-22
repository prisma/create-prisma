import { describe, expect, test } from "bun:test";

import {
  dependencyVersionMap,
  getDependencyVersion,
  getMissingYarnPeerDependencies,
} from "../src/constants/dependencies";

describe("Prisma 8 dependency versions", () => {
  test("lists the management API SDK as a range, so Yarn installs one ORM toolchain", () => {
    expect(dependencyVersionMap["@prisma/management-api-sdk"]).toMatch(/^\^\d+\.\d+\.\d+$/);
  });

  test("pins the Prisma CLI to an exact version, not a tag or a range", () => {
    expect(dependencyVersionMap.prisma).toMatch(/^\d+\.\d+\.\d+(-[\w.-]+)?$/);
  });

  test("returns undefined for dependencies missing from the version map", () => {
    expect(getDependencyVersion("not-a-package")).toBeUndefined();
    expect(dependencyVersionMap.tsdown).toMatch(/^\^/);
  });
});

describe("getMissingYarnPeerDependencies", () => {
  test("adds peers in the section of the package that needs them, and @types/* as dev dependencies", () => {
    expect(
      getMissingYarnPeerDependencies({ dependencies: { "@prisma/orm-postgres": "x" } }),
    ).toEqual({
      dependencies: [
        "@prisma/orm-family-sql",
        "@prisma/orm-framework",
        "@prisma/orm-toolchain",
        "@prisma/cli-engine",
        "@prisma/management-api-sdk",
        "@prisma/orm-target-postgres",
        "pg",
        "temporal-polyfill",
      ],
      devDependencies: ["@types/pg"],
    });
  });

  test("adds the peers of peers", () => {
    expect(getMissingYarnPeerDependencies({ devDependencies: { prisma: "x" } })).toEqual({
      dependencies: [],
      devDependencies: [
        "@prisma/cli-engine",
        "@prisma/management-api-sdk",
        "@prisma/orm-framework",
      ],
    });
    expect(
      getMissingYarnPeerDependencies({ dependencies: { "@prisma/composer-prisma-cloud": "x" } }),
    ).toEqual({
      dependencies: [
        "@prisma/orm-postgres",
        "@prisma/orm-family-sql",
        "@prisma/orm-framework",
        "@prisma/orm-toolchain",
        "@prisma/cli-engine",
        "@prisma/management-api-sdk",
        "@prisma/orm-target-postgres",
        "pg",
        "temporal-polyfill",
      ],
      devDependencies: ["@types/pg"],
    });
  });

  test("keeps a peer already declared in the other section where it is", () => {
    expect(
      getMissingYarnPeerDependencies({
        dependencies: { "@prisma/orm-postgres": "x" },
        devDependencies: { pg: "x", "temporal-polyfill": "x" },
      }),
    ).toEqual({
      dependencies: [
        "@prisma/orm-family-sql",
        "@prisma/orm-framework",
        "@prisma/orm-toolchain",
        "@prisma/cli-engine",
        "@prisma/management-api-sdk",
        "@prisma/orm-target-postgres",
      ],
      devDependencies: ["@types/pg"],
    });
  });

  test("adds nothing when every peer is declared or no listed package has peers", () => {
    expect(
      getMissingYarnPeerDependencies({
        dependencies: { alchemy: "x", effect: "x", react: "x" },
        devDependencies: { typescript: "x" },
      }),
    ).toEqual({ dependencies: [], devDependencies: [] });
    expect(getMissingYarnPeerDependencies({})).toEqual({ dependencies: [], devDependencies: [] });
  });
});
