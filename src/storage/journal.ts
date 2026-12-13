import { transaction } from "./transactions.mjs";
import { live } from "./source.mjs";
import type { Source } from "./catalog.js";

export type Change = { path: string; before: string | null; after: string | null; binary?: boolean; modeFrom?: string };
type Result = { id: string; status: string; path: string; revision: string; files: string[] };
type Prepare<T> = (source: Source, date: string, load: (id: string) => string) => { files: Change[]; dirs: string[]; plan: T; backup?: string };

export type Pending = { files: Change[]; token?: string; rollback?: boolean };
export function originalSource(root: string, saved?: Pending): Source {
  const disk = live(root);
  const original = new Map(saved?.files.map(f => [f.path, f.before]));
  return {
    ...disk,
    exists: path => original.has(path) ? original.get(path) !== null : disk.exists(path),
    read: (path,binary) => original.has(path) ? original.get(path)! : disk.read(path,binary),
    files(dir) {
      const names = new Set<string>(disk.files(dir) ?? []);
      for (const [index, [path, before]] of [...original].entries()) {
        const i = path.lastIndexOf("/");
        if (path.slice(0, i) !== dir) continue;
        if (saved?.token) names.delete(".agent-plan-" + saved.token + "-" + index);
        if (before === null) names.delete(path.slice(i + 1));
        else names.add(path.slice(i + 1));
      }
      return [...names];
    },
  };
}

// Восстанавливаем вход для повторного расчёта операции. transaction сравнивает
// весь расчёт с журналом и проверяет каждую версию непосредственно перед записью.
export function transfer<T extends Result>(root: string, params: object, dry: boolean, build: Prepare<T>, verify: (plan: T) => void, checks?: { saved?: Pending; guard: (token?:string) => void; rollback: boolean }): T {
  function prepare(start: { head: string }, date: string, saved: Pending | undefined, load: (id: string) => string) {
    const source = originalSource(root, saved);
    return { baseSha: start.head, ...build(source, date, load) };
  }
  return transaction(root, params, dry, prepare, verify, checks);
}
