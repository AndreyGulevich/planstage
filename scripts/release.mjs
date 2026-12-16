import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { requireUpgradeArchives, verifyUpgradeReport } from "../tests/helpers/upgrade-archives.mjs";
import { completeProfile } from "../tests/bench/compare.mjs";
import { suiteFiles } from "./test-suite.mjs";
import { isDeepStrictEqual } from "node:util";

const root = resolve(import.meta.dirname, "..");
const usage = "npm run release -- [--publish [--tag TAG]]";

function npm(...args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`npm ${args[0]} завершился с ошибкой (${result.signal ?? result.status})`);
  }
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function release(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const publish = args[0] === "--publish";
  const tag = args[2];
  if (args.length && (!publish || (args.length !== 1 &&
      !(args.length === 3 && args[1] === "--tag" && tag && !tag.startsWith("-"))))) {
    throw new Error(usage);
  }
  if (!process.env.npm_execpath) throw new Error(`Запустите ${usage}`);

  const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  if (lock.version !== version || lock.packages?.[""]?.version !== version) {
    throw new Error("Укажите одну версию в package.json и package-lock.json");
  }

  if (publish) {
    requireUpgradeArchives();
    process.env.PLANSTAGE_ACCEPT_UPGRADE = "1";
  }
  npm("ci", "--ignore-scripts");

  const destination = mkdtempSync(join(root, ".planstage-release-"));
  try {
    const profile = join(destination, "tests.json");
    npm("test", "--", "--output", profile);
    const report = JSON.parse(readFileSync(profile, "utf8"));
    if (!completeProfile(report) || !report.packageSHA256 ||
        !isDeepStrictEqual(report.files, suiteFiles(root))) {
      throw Error("Нет полного прогона на установленном архиве");
    }
    const external = report.cases.filter(row => row.file === "tests/e2e/core-planning-openspec.test.mjs" &&
      row.key.includes("OpenSpec validate --strict"));
    const checked = report.openspec && external.length && external.every(row => row.outcome === "PASS");
    console.log("Внешний OpenSpec", checked ? "пройден" : "не подтверждён");
    console.log("Chrome проверяется отдельно командой npm run test:browser");
    if (publish) verifyUpgradeReport(report, version);
    npm("pack", "--dry-run", "--ignore-scripts");
    npm("pack", "--ignore-scripts", "--pack-destination", destination);
    const filename = `${name}-${version}.tgz`;
    const packed = join(destination, filename);
    const archive = join(root, filename);
    const digest = sha256(packed);
    if (digest !== report.packageSHA256)
      throw Error("SHA-256 архива отличается от установленного при проверке");
    try {
      copyFileSync(packed, archive, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (sha256(archive) !== digest) {
        throw new Error(`Архив ${filename} уже существует с другой контрольной суммой`);
      }
    }
    console.log(`SHA-256 ${digest}  ${filename}`);

    if (publish) {
      const distTag = tag ?? (version.includes("-") ? "next" : "latest");
      if (sha256(packed) !== digest) throw Error("SHA-256 изменился перед публикацией");
      npm("publish", packed, "--ignore-scripts", "--registry=https://registry.npmjs.org/", `--tag=${distTag}`);
    }
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}

try {
  release(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
