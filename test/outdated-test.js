const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const outdated = require("../outdated");
const { spawnSync } = require("child_process");
const { parseOutdated, filterOutdated, getBump } = outdated;

// Fixture shaped like real `npm outdated --json` output. Tests never
// touch the registry, the runner is injected.
const fixture = JSON.stringify({
  lodash: {
    current: "4.17.20",
    wanted: "4.17.21",
    latest: "5.0.0",
    dependent: "fixture",
    location: "node_modules/lodash"
  },
  express: {
    current: "4.18.2",
    wanted: "4.19.2",
    latest: "4.19.2",
    dependent: "fixture",
    location: "node_modules/express"
  },
  mocha: {
    current: "10.0.0",
    wanted: "10.0.0",
    latest: "10.0.1",
    dependent: "fixture",
    location: "node_modules/mocha"
  },
  "@babel/core": {
    current: "7.0.0",
    wanted: "7.0.0",
    latest: "8.0.0",
    dependent: "fixture",
    location: "node_modules/@babel/core"
  }
});

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epu-test-"));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "fixture",
      version: "1.0.0",
      dependencies: { lodash: "^4.17.20", express: "^4.18.2" },
      devDependencies: { mocha: "^10.0.0", "@babel/core": "^7.0.0" }
    })
  );
  return dir;
}

const silentLog = { info() {}, error() {} };

describe("outdated.js", () => {
  describe("getBump", () => {
    it("classifies major, minor and patch", () => {
      assert.equal(getBump("1.2.3", "2.0.0"), "major");
      assert.equal(getBump("1.2.3", "1.3.0"), "minor");
      assert.equal(getBump("1.2.3", "1.2.4"), "patch");
    });

    it("returns null when versions match", () => {
      assert.equal(getBump("1.2.3", "1.2.3"), null);
    });

    it("returns nonSemver for versions it cannot parse", () => {
      assert.equal(getBump("latest", "1.0.0"), "nonSemver");
      assert.equal(getBump(null, "1.0.0"), "nonSemver");
    });
  });

  describe("parseOutdated", () => {
    it("marks dev dependencies from package.json", () => {
      const types = new Map([
        ["lodash", false],
        ["mocha", true]
      ]);
      const packages = parseOutdated(fixture, types);
      const byName = Object.fromEntries(packages.map((p) => [p.moduleName, p]));
      assert.equal(byName.lodash.devDependency, false);
      assert.equal(byName.mocha.devDependency, true);
      assert.equal(byName.lodash.bump, "major");
      assert.equal(byName.express.bump, "minor");
      assert.equal(byName.mocha.bump, "patch");
    });

    it("handles the array form npm uses for duplicate installs", () => {
      const stdout = JSON.stringify({
        lodash: [
          { current: "4.17.20", wanted: "4.17.21", latest: "5.0.0" },
          { current: "3.10.1", wanted: "3.10.1", latest: "5.0.0" }
        ]
      });
      const packages = parseOutdated(stdout, new Map());
      assert.equal(packages.length, 2);
    });

    it("handles empty output", () => {
      assert.deepEqual(parseOutdated("{}", new Map()), []);
      assert.deepEqual(parseOutdated("", new Map()), []);
    });
  });

  describe("filterOutdated", () => {
    const packages = parseOutdated(
      fixture,
      new Map([
        ["lodash", false],
        ["express", false],
        ["mocha", true],
        ["@babel/core", true]
      ])
    );
    const names = (list) => list.map((p) => p.moduleName).sort();

    it("keeps everything by default", () => {
      assert.deepEqual(names(filterOutdated(packages, {})), [
        "@babel/core",
        "express",
        "lodash",
        "mocha"
      ]);
    });

    it("honours ignoreSemver", () => {
      assert.deepEqual(
        names(filterOutdated(packages, { ignoreSemver: "major" })),
        ["express", "mocha"]
      );
      assert.deepEqual(
        names(filterOutdated(packages, { ignoreSemver: ["major", "minor"] })),
        ["mocha"]
      );
    });

    it("honours ignoreModules", () => {
      assert.deepEqual(
        names(filterOutdated(packages, { ignoreModules: ["lodash", "mocha"] })),
        ["@babel/core", "express"]
      );
    });

    it("honours ignoreDependencies and ignoreDevDependencies", () => {
      assert.deepEqual(
        names(filterOutdated(packages, { ignoreDependencies: true })),
        ["@babel/core", "mocha"]
      );
      assert.deepEqual(
        names(filterOutdated(packages, { ignoreDevDependencies: true })),
        ["express", "lodash"]
      );
    });

    it("honours checkModuleswithName", () => {
      assert.deepEqual(
        names(filterOutdated(packages, { checkModuleswithName: "@babel" })),
        ["@babel/core"]
      );
    });
  });

  describe("checkDependencies", () => {
    it("exits 1 and lists packages when something is outdated", async () => {
      const result = await outdated(
        {},
        { cwd: makeProject(), run: async () => fixture, exit: false, log: silentLog }
      );
      assert.equal(result.exitCode, 1);
      assert.equal(result.outdatedPackages.length, 4);
    });

    it("exits 0 when everything is up to date", async () => {
      const result = await outdated(
        {},
        { cwd: makeProject(), run: async () => "{}", exit: false, log: silentLog }
      );
      assert.equal(result.exitCode, 0);
      assert.deepEqual(result.outdatedPackages, []);
    });

    it("exits 0 when config ignores every outdated package", async () => {
      const result = await outdated(
        { ignoreSemver: ["major", "minor", "patch"] },
        { cwd: makeProject(), run: async () => fixture, exit: false, log: silentLog }
      );
      assert.equal(result.exitCode, 0);
    });

    it("fails when npm prints an error object instead of packages", async () => {
      const errorJson = JSON.stringify({
        error: { code: "ENOTFOUND", summary: "registry unreachable" }
      });
      assert.throws(() => parseOutdated(errorJson, new Map()), /registry unreachable/);
      const result = await outdated(
        {},
        { cwd: makeProject(), run: async () => errorJson, exit: false, log: silentLog }
      );
      assert.equal(result.exitCode, 1);
    });

    it("flags a package that is not installed at all", () => {
      const missing = JSON.stringify({
        lodash: { wanted: "4.17.21", latest: "4.17.21", dependent: "fixture" }
      });
      const packages = parseOutdated(missing, new Map());
      assert.equal(packages[0].bump, "missing");
      assert.equal(filterOutdated(packages, {}).length, 1);
    });

    it("sets the process exit code by default", () => {
      const script = [
        "const outdated = require(" + JSON.stringify(path.join(__dirname, "..", "outdated")) + ");",
        "outdated({}, { cwd: " + JSON.stringify(makeProject()) + ", run: async () => " + JSON.stringify(fixture) + " });"
      ].join("\n");
      const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
      assert.equal(child.status, 1);
      assert.match(child.stderr, /out of date/);
    });

    it("exits 1 when npm itself fails", async () => {
      const result = await outdated(
        {},
        {
          cwd: makeProject(),
          run: async () => {
            throw new Error("npm exploded");
          },
          exit: false,
          log: silentLog
        }
      );
      assert.equal(result.exitCode, 1);
    });
  });
});
