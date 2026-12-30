import {
  getDbPackages,
  ormPlatformPackages,
  type OrmPlatformPackage,
} from "../src/constants/db-packages";
import { dependencyVersionMap } from "../src/constants/dependencies";
import type { DatabaseProvider } from "../src/types";

type PinnedPackage = Extract<
  keyof typeof dependencyVersionMap,
  | "prisma"
  | "@prisma/cli-engine"
  | "@prisma/management-api-sdk"
  | "@prisma/composer"
  | "@prisma/composer-prisma-cloud"
  | "@prisma/orm-postgres"
  | "@prisma/orm-mongo"
  | OrmPlatformPackage
  | "alchemy"
  | "effect"
>;

export type Pins = Record<PinnedPackage, string>;

type Dependencies = Record<string, string | undefined>;

export type RegistryMetadata = {
  cliDependencies: Dependencies;
  composerDependencies: Dependencies;
  composerCloudPeerDependencies: Dependencies;
};

const EXACT_VERSION = /^\d+\.\d+\.\d+(-[\w.-]+)?$/;

function isSameRelease(version: string, ormVersion: string): boolean {
  if (version === ormVersion) return true;
  const [release, level] = version.split(/-(.*)/);
  return release === ormVersion && /^(ea|preview|rc)\.\d+$/.test(level ?? "");
}

function findOrmPinProblem(pins: Pins): string | undefined {
  const ormVersion = pins["@prisma/orm-postgres"];
  const mongoVersion = pins["@prisma/orm-mongo"];

  if (!EXACT_VERSION.test(ormVersion)) {
    return `@prisma/orm-postgres is pinned to "${ormVersion}", which is not an exact version.`;
  }
  if (!isSameRelease(mongoVersion, ormVersion)) {
    const belowGa = ormVersion.includes("-")
      ? ""
      : `, or to ${ormVersion} at a level below GA, such as ${ormVersion}-ea.0`;
    return `@prisma/orm-mongo is pinned to ${mongoVersion} but @prisma/orm-postgres to ${ormVersion}. Pin it to ${ormVersion}${belowGa}.`;
  }
  for (const name of ormPlatformPackages.postgres) {
    if (pins[name] !== ormVersion) {
      return `${name} is pinned to ${pins[name]} but @prisma/orm-postgres to ${ormVersion}.`;
    }
  }
  const sharedPackages: readonly string[] = ormPlatformPackages.postgres;
  for (const name of ormPlatformPackages.mongo) {
    if (!sharedPackages.includes(name) && pins[name] !== mongoVersion) {
      return `${name} is pinned to ${pins[name]} but @prisma/orm-mongo to ${mongoVersion}.`;
    }
  }
  return undefined;
}

export function findPinProblem(pins: Pins, registry: RegistryMetadata): string | undefined {
  const cliVersion = pins.prisma;
  const composerVersion = pins["@prisma/composer"];
  const composerCloudVersion = pins["@prisma/composer-prisma-cloud"];
  const ormVersion = pins["@prisma/orm-postgres"];

  if (!EXACT_VERSION.test(cliVersion)) {
    return `prisma is pinned to "${cliVersion}", which is not an exact version.`;
  }
  if (composerVersion !== composerCloudVersion) {
    return `@prisma/composer is pinned to ${composerVersion} but @prisma/composer-prisma-cloud to ${composerCloudVersion}.`;
  }
  const ormPinProblem = findOrmPinProblem(pins);
  if (ormPinProblem) return ormPinProblem;

  const composerCliVersion = registry.cliDependencies["@prisma/composer-cli"];
  if (!composerCliVersion) {
    return `prisma@${cliVersion} does not depend on @prisma/composer-cli.`;
  }
  if (composerCliVersion !== composerVersion) {
    return (
      `Version mismatch: prisma@${cliVersion} depends on @prisma/composer-cli@${composerCliVersion}, ` +
      `but scaffolds pin @prisma/composer to ${composerVersion}.\n` +
      `Bump the Composer pins to ${composerCliVersion}, or pin prisma to the release that depends on ${composerVersion}.`
    );
  }

  const cliEngineVersion = registry.cliDependencies["@prisma/cli-engine"];
  if (!cliEngineVersion) {
    return (
      `prisma@${cliVersion} does not depend on @prisma/cli-engine, so Yarn scaffolds cannot pin it ` +
      `to the CLI's version.\nCheck which package now provides the CLI engine and update ` +
      `yarnPeerDependencies in src/constants/dependencies.ts.`
    );
  }
  if (cliEngineVersion !== pins["@prisma/cli-engine"]) {
    return (
      `Version mismatch: prisma@${cliVersion} depends on @prisma/cli-engine@${cliEngineVersion}, ` +
      `but Yarn scaffolds pin it to ${pins["@prisma/cli-engine"]}.\n` +
      `Pin @prisma/cli-engine to ${cliEngineVersion}.`
    );
  }

  const managementSdkVersion = registry.cliDependencies["@prisma/management-api-sdk"];
  if (!managementSdkVersion) {
    return (
      `prisma@${cliVersion} does not depend on @prisma/management-api-sdk, so Yarn scaffolds cannot ` +
      `pin it to the CLI's version.\nCheck whether @prisma/cli-engine still peers on it and update ` +
      `its pin in src/constants/dependencies.ts.`
    );
  }
  if (managementSdkVersion !== pins["@prisma/management-api-sdk"]) {
    return (
      `Version mismatch: prisma@${cliVersion} depends on @prisma/management-api-sdk@${managementSdkVersion}, ` +
      `but Yarn scaffolds pin it to ${pins["@prisma/management-api-sdk"]}.\n` +
      `Pin @prisma/management-api-sdk to ${managementSdkVersion}.`
    );
  }

  for (const name of ["alchemy", "effect"] as const) {
    const composerPin = registry.composerDependencies[name];
    if (composerPin !== pins[name]) {
      return (
        `Version mismatch: @prisma/composer@${composerVersion} depends on ${name}@${composerPin}, ` +
        `but scaffolds pin it to ${pins[name]}.`
      );
    }
  }

  const cloudOrmPeer = registry.composerCloudPeerDependencies["@prisma/orm-postgres"];
  if (!cloudOrmPeer) {
    return `@prisma/composer-prisma-cloud@${composerCloudVersion} does not declare a peerDependency on @prisma/orm-postgres.`;
  }
  if (!Bun.semver.satisfies(ormVersion, cloudOrmPeer)) {
    return (
      `Version mismatch: @prisma/composer-prisma-cloud@${composerCloudVersion} peers ` +
      `@prisma/orm-postgres@${cloudOrmPeer}, but scaffolds pin it to ${ormVersion}.\n` +
      `Bump the ORM pins to ${cloudOrmPeer}, or pin Composer to the release that peers ${ormVersion}.`
    );
  }

  const toolchainVersion = registry.cliDependencies["@prisma/orm-toolchain"];
  if (!toolchainVersion) {
    return `prisma@${cliVersion} does not depend on @prisma/orm-toolchain.`;
  }
  if (toolchainVersion !== ormVersion) {
    return (
      `Version mismatch: prisma@${cliVersion} bundles @prisma/orm-toolchain@${toolchainVersion}, ` +
      `but scaffolds pin the ORM to ${ormVersion}. \`prisma contract emit\` rejects ORM packages ` +
      `from another release, so wait for a Composer and prisma release on the same ORM version.`
    );
  }

  return undefined;
}

export function findPrismaDevDependencyProblem(
  cliPin: string,
  devDependency: string | undefined,
): string | undefined {
  if (devDependency === cliPin) return undefined;
  return (
    `create-prisma's own prisma devDependency is ${devDependency ?? "missing"}, but apps pin prisma to ${cliPin}.\n` +
    `Its tests check prisma's --json output against the schemas that version publishes, ` +
    `so set the devDependency in package.json to ${cliPin}.`
  );
}

export type PeerMetadata = {
  packageSpec: string;
  peerDependencies: Dependencies;
  peerDependenciesMeta: Record<string, { optional?: boolean } | undefined>;
};

export function newestPublishedVersion(npmViewOutput: string): string | undefined {
  const published: unknown = npmViewOutput.trim() ? JSON.parse(npmViewOutput) : [];
  const versions =
    typeof published === "string" ? [published] : Array.isArray(published) ? published : [];
  return versions.toSorted(Bun.semver.order).at(-1);
}

export type NpmViewFailure = { code?: string; summary: string };

export function readNpmViewFailure(stdout: string, stderr: string): NpmViewFailure {
  try {
    const { error } = JSON.parse(stdout) as { error?: { code?: string; summary?: string } };
    if (error?.summary) return { code: error.code, summary: error.summary };
  } catch {}
  return { summary: stderr.split("\n").find((line) => line.trim()) ?? "npm exited with an error" };
}

export function isNoMatchingVersion(failure: NpmViewFailure): boolean {
  return failure.code === "E404";
}

export function npmViewProblem(
  packageSpec: string,
  field: string,
  failure: NpmViewFailure,
): string {
  return (
    `npm view ${packageSpec} ${field} failed: ${failure.summary}\n` +
    `Check that this version is published and that npm can reach the registry, ` +
    `then fix the pin in src/constants/dependencies.ts if needed.`
  );
}

export function noPublishedVersionProblem(name: string, pin: string | undefined): string {
  return (
    `No published version of ${name} matches its pin ${pin}.\n` +
    `Change the ${name} pin in src/constants/dependencies.ts to a published version.`
  );
}

export function findYarnPeerProblem(
  yarnPeers: Record<string, readonly string[]>,
  versions: Dependencies,
  newestVersions: Dependencies,
  registry: Record<string, readonly PeerMetadata[]>,
): string | undefined {
  const fixLocation = "yarnPeerDependencies in src/constants/dependencies.ts";
  for (const [owner, listedPeers] of Object.entries(yarnPeers)) {
    const packages = registry[owner];
    if (!packages?.length)
      return `No npm metadata was fetched for the peers listed under ${owner}.`;
    const requiredPeers = packages.flatMap(
      ({ packageSpec, peerDependencies, peerDependenciesMeta }) =>
        Object.entries(peerDependencies)
          .filter(([name]) => !peerDependenciesMeta[name]?.optional)
          .map(([name, range]) => ({ packageSpec, name, range })),
    );

    for (const { packageSpec, name, range } of requiredPeers) {
      if (!listedPeers.includes(name)) {
        return (
          `${packageSpec} requires the peer dependency ${name}@${range}, which Yarn apps do not declare.\n` +
          `Add ${name} to the ${owner} entry of ${fixLocation}.`
        );
      }
      const pin = versions[name];
      const minimum = pin?.replace(/^[\^~]/, "");
      if (!pin || !minimum || !EXACT_VERSION.test(minimum)) {
        return `${name} is pinned to "${pin}", so check:pins cannot tell whether it satisfies ${packageSpec}'s peer range ${range}.`;
      }
      if (!Bun.semver.satisfies(minimum, range ?? "")) {
        return (
          `${packageSpec} requires ${name}@${range}, but scaffolds pin ${name} to ${pin}.\n` +
          `Pin ${name} to a version in ${range}.`
        );
      }
      const newest = newestVersions[name];
      if (!newest) return noPublishedVersionProblem(name, pin);
      if (!Bun.semver.satisfies(newest, range ?? "")) {
        return (
          `${packageSpec} requires ${name}@${range}, but the pin ${pin} lets a fresh install ` +
          `resolve ${name}@${newest}.\nPin ${name} to a range inside ${range}.`
        );
      }
    }

    for (const name of listedPeers) {
      if (!requiredPeers.some((peer) => peer.name === name)) {
        const packageSpecs = packages.map(({ packageSpec }) => packageSpec);
        return (
          `${fixLocation} lists ${name} under ${owner}, but ${packageSpecs.join(" and ")} ` +
          `${packageSpecs.length > 1 ? "do" : "does"} not require it as a peer.\n` +
          `Remove it from that entry.`
        );
      }
    }
  }
  return undefined;
}

export function findPlatformPackageProblem(
  platformPackages: Record<DatabaseProvider, readonly string[]>,
  facadePeers: Record<string, readonly PeerMetadata[]>,
): string | undefined {
  const fixLocation = "ormPlatformPackages in src/constants/db-packages.ts";
  for (const [provider, listed] of Object.entries(platformPackages)) {
    const facade = getDbPackages(provider as DatabaseProvider);
    const packages = facadePeers[facade];
    if (!packages?.length) return `No npm metadata was fetched for the peers of ${facade}.`;
    const required = packages.flatMap(({ peerDependencies, peerDependenciesMeta }) =>
      Object.keys(peerDependencies).filter(
        (name) => name.startsWith("@prisma/") && !peerDependenciesMeta[name]?.optional,
      ),
    );
    const specs = packages.map(({ packageSpec }) => packageSpec).join(" and ");
    for (const name of required) {
      if (!listed.includes(name)) {
        return (
          `${specs} requires the peer dependency ${name}, which ${provider} apps do not list.\n` +
          `Add ${name} to the ${provider} entry of ${fixLocation} and pin it to the version of that package in ${facade}'s release.`
        );
      }
    }
    for (const name of listed) {
      if (!required.includes(name)) {
        return (
          `${fixLocation} lists ${name} for ${provider}, but ${specs} does not require it as a peer.\n` +
          `Remove it from that entry.`
        );
      }
    }
  }
  return undefined;
}
