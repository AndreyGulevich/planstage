import { rmSync } from "node:fs";
import { resolve } from "node:path";

// TypeScript не удаляет результаты компиляции исчезнувших исходников.
process.chdir(resolve(import.meta.dirname, ".."));
rmSync("dist", { recursive: true, force: true });
await import("typescript/bin/tsc");
