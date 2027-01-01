"use strict";

const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

// The old engine was npm-check. Its current release cannot talk to the
// registry from a modern Node setup and then reports every package as up
// to date, which is the worst failure mode for this tool. npm itself
// already knows what is outdated, so ask it directly:
//   npm outdated --json
// That command exits with code 1 when something is outdated and prints
// JSON on stdout either way.

function runNpmOutdated(cwd) {
  return new Promise((resolve, reject) => {
    const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
    execFile(
      npmCommand,
      ["outdated", "--json"],
      { cwd, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (stdout && stdout.trim()) {
          // Outdated packages make npm exit 1, the JSON is still valid.
          // Registry failures also print JSON, but with an error key.
          // That is a failed check, never an up to date result.
          try {
            const data = JSON.parse(stdout);
            if (data && data.error) {
              reject(new Error(data.error.summary || "npm outdated failed"));
              return;
            }
          } catch (parseError) {
            reject(parseError);
            return;
          }
          resolve(stdout);
          return;
        }
        if (error) {
          reject(error);
          return;
        }
        resolve("{}");
      }
    );
  });
}

function parseVersion(version) {
  if (typeof version !== "string") {
    return null;
  }
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || null
  };
}

function getBump(current, latest) {
  const from = parseVersion(current);
  const to = parseVersion(latest);
  if (!from || !to) {
    return "nonSemver";
  }
  if (to.major !== from.major) {
    return "major";
  }
  if (to.minor !== from.minor) {
    return "minor";
  }
  if (to.patch !== from.patch) {
    return "patch";
  }
  if (from.prerelease !== to.prerelease) {
    return "nonSemver";
  }
  return null;
}

function readDependencyTypes(cwd) {
  const types = new Map();
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(cwd, "package.json"), "utf8")
    );
    for (const name of Object.keys(pkg.devDependencies || {})) {
      types.set(name, true);
    }
    for (const name of Object.keys(pkg.dependencies || {})) {
      types.set(name, false);
    }
  } catch (error) {
    // No readable package.json, everything counts as a dependency.
  }
  return types;
}

// Turns `npm outdated --json` output into a flat package list.
// npm returns an object keyed by name, or an array per name when the
// same package is installed in more than one place.
function parseOutdated(stdout, dependencyTypes) {
  const data = JSON.parse(stdout || "{}");
  if (data && data.error) {
    throw new Error(data.error.summary || "npm outdated failed");
  }
  const packages = [];
  for (const [moduleName, info] of Object.entries(data)) {
    const entries = Array.isArray(info) ? info : [info];
    for (const entry of entries) {
      const current = entry.current || null;
      const latest = entry.latest || null;
      if (!latest) {
        continue;
      }
      packages.push({
        moduleName,
        current,
        wanted: entry.wanted || null,
        latest,
        // No current version means the package is not installed at
        // all. That fails the gate even when wanted equals latest.
        bump: current ? getBump(current, latest) : "missing",
        devDependency: dependencyTypes.get(moduleName) === true
      });
    }
  }
  return packages;
}

function filterOutdated(packages, config = {}) {
  const {
    ignoreSemver = "",
    ignoreDevDependencies = false,
    ignoreDependencies = false,
    checkModuleswithName = "",
    ignoreModules = []
  } = config;

  return packages.filter((pkg) => {
    if (!pkg.bump) {
      return false;
    }
    if (checkModuleswithName && !pkg.moduleName.includes(checkModuleswithName)) {
      return false;
    }
    if ([].concat(ignoreModules).includes(pkg.moduleName)) {
      return false;
    }
    if ([].concat(ignoreSemver).includes(pkg.bump)) {
      return false;
    }
    if (ignoreDevDependencies && pkg.devDependency) {
      return false;
    }
    if (ignoreDependencies && !pkg.devDependency) {
      return false;
    }
    return true;
  });
}

async function checkDependencies(config = {}, options = {}) {
  const cwd = options.cwd || process.cwd();
  const run = options.run || runNpmOutdated;
  const log = options.log || console;
  const shouldExit = options.exit !== false;

  let exitCode = 0;
  let outdatedPackages = [];
  try {
    const stdout = await run(cwd);
    const packages = parseOutdated(stdout, readDependencyTypes(cwd));
    outdatedPackages = filterOutdated(packages, config);
    if (outdatedPackages.length > 0) {
      let message =
        "Please update all your packages, the following packages are out of date\n";
      for (const pkg of outdatedPackages) {
        message += `'${pkg.moduleName}' needs to be updated to ${pkg.latest}!!\n`;
      }
      log.error(message);
      exitCode = 1;
    } else {
      log.info("Your packages are up to date!!!\n");
    }
  } catch (error) {
    log.error(error && error.message ? error.message : error);
    exitCode = 1;
  }

  if (shouldExit) {
    // exitCode lets buffered output flush, process.exit can cut it.
    process.exitCode = exitCode;
  }
  return { exitCode, outdatedPackages };
}

module.exports = checkDependencies;
module.exports.checkDependencies = checkDependencies;
module.exports.parseOutdated = parseOutdated;
module.exports.filterOutdated = filterOutdated;
module.exports.getBump = getBump;
module.exports.runNpmOutdated = runNpmOutdated;
