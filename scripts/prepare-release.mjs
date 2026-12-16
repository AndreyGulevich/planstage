import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const usage = "node scripts/prepare-release.mjs VERSION [--dry-run]";
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/;

// Действующие привязки. История выпусков, архивы, отчёты и планы сюда не входят.
const pins = [
  "README.md",
  "README.ru.md",
  "docs/codex-desktop.ru.md",
  "docs/compatibility.md",
  "docs/core.ru.md",
  "docs/enterprise-transition.ru.md",
  "docs/migration.md",
  "docs/plan-delivery.md",
  "docs/plan-delivery.ru.md",
  "docs/reviewed-plan.ru.md",
  "examples/README.md",
  "examples/demo/catalog.json",
  "integrations/github-actions/check.yml",
  "integrations/gitlab-ci/check.yml",
  "tests/bench/workflow.mjs",
  "tests/e2e/composition-20.test.mjs",
  "tests/e2e/enterprise-boundary.test.mjs",
  "tests/e2e/public-upgrade.test.mjs",
  "tests/e2e/simple-coordination.test.mjs",
  "tests/e2e/standalone.test.mjs",
  "ui/index.html",
  "ui/workspace.js",
];

function git(cwd, args, { input, statuses = [0] } = {}) {
  const result = spawnSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (!statuses.includes(result.status)) throw new Error(result.stderr.trim() || `git ${args[0]}: ${result.signal ?? result.status}`);
  return result.stdout;
}

function releaseNotes(text, version) {
  const headings = [...text.matchAll(/^## ([^\r\n]+)$/gm)];
  const [unreleased, previous] = headings;
  if (headings.some((heading) => heading[1].split(/\s/)[0] === version)) {
    throw new Error(`В CHANGELOG.md уже есть раздел ${version}`);
  }
  if (unreleased?.[1] !== "Unreleased" || !text.slice(unreleased.index + unreleased[0].length, previous?.index).trim()) {
    throw new Error("Добавьте описание изменений в первый раздел ## Unreleased файла CHANGELOG.md");
  }
  return text.slice(0, unreleased.index) + `## ${version}` + text.slice(unreleased.index + unreleased[0].length);
}

function prepare([version, option, ...extra]) {
  if (version === "--help" && option === undefined) {
    console.log(usage);
    return;
  }
  if (!version || !versionPattern.test(version) || (option !== undefined && option !== "--dry-run") || extra.length) {
    throw new Error(usage);
  }
  const edits = new Map();
  function edit(file, update) {
    const before = readFileSync(join(root, file), "utf8");
    edits.set(file, [before, update(before)]);
  }

  const json = (value) => JSON.stringify(value, null, 2) + "\n";
  let current;
  edit("package.json", (text) => {
    const pkg = JSON.parse(text);
    current = pkg.version;
    if (typeof current !== "string" || !versionPattern.test(current)) throw new Error("Некорректная версия в package.json");
    if (current === version) throw new Error(`Версия ${version} уже установлена в package.json`);
    pkg.version = version;
    return json(pkg);
  });
  edit("package-lock.json", (text) => {
    const lock = JSON.parse(text);
    if (lock.version !== current || lock.packages?.[""]?.version !== current) {
      throw new Error("Версии корневого пакета в package.json и package-lock.json расходятся");
    }
    lock.version = version;
    lock.packages[""].version = version;
    return json(lock);
  });
  edit("CHANGELOG.md", (text) => releaseNotes(text, version));

  // Разрешаем суффикс имени архива .tgz, сохраняя более длинные номера SemVer.
  const exact = new RegExp(`(?<![\\w.])${current.replaceAll(".", "\\.")}(?![\\w+-]|\\.(?!tgz\\b)[\\w-])`, "g");
  for (const file of pins) {
    edit(file, (text) => {
      const updated = text.replace(exact, version);
      if (updated === text) throw new Error(`В ${file} отсутствует закреплённая версия ${current}`);
      return updated;
    });
  }

  const temp = mkdtempSync(join(tmpdir(), "planstage-version-"));
  try {
    for (const [file, [before, after]] of edits) {
      for (const [directory, content] of [["before", before], ["after", after]]) {
        const path = join(temp, directory, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    }
    const patch = git(temp, [
      "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv",
      "--src-prefix=a/", "--dst-prefix=b/", "--", "before", "after",
    ], { statuses: [1] });
    if (option === "--dry-run") {
      process.stdout.write(patch);
    } else {
      git(root, ["apply", "-p2", "--whitespace=nowarn", "-"], { input: patch });
      console.log(`Обновлены ${edits.size} файла (${current} → ${version})`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  prepare(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
