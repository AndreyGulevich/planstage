import { createRequire } from 'node:module';
import { posix } from 'node:path';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function typescriptAnalyzer() {
  let ts;
  try {
    ts = createRequire(import.meta.url)('typescript');
  } catch (cause) {
    throw Error('Для измерения кода установите TypeScript рядом с PlanStage.', { cause });
  }
  return (side) => codeLines(ts, side);
}

function codeLines(ts, { path, data }) {
  const text = utf8.decode(data);
  if (text.includes('\0')) throw new Error('нулевой байт в исходном коде');
  const name = 'input' + posix.extname(path).toLowerCase();
  const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
  const program = ts.createProgram([name], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: () => file,
  });
  const [error] = program.getSyntacticDiagnostics(file);
  if (error) {
    const { line, character } = file.getLineAndCharacterOfPosition(error.start ?? 0);
    throw new Error(
      `${line + 1}:${character + 1}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`,
    );
  }

  // Git нумерует строки по LF. Учитываем только участки токенов, включая
  // текст JSX и шаблонные литералы, пропуская ведущие комментарии и JSDoc.
  const lines = new Set();
  let line = 1;
  let offset = 0;
  function visit(node) {
    if (ts.isJSDoc(node) || (ts.isJsxExpression(node) && !node.expression)) return;
    if (!ts.isToken(node)) {
      for (const child of node.getChildren(file)) visit(child);
      return;
    }
    const start = node.getStart(file);
    for (; offset < start; offset++) if (text[offset] === '\n') line++;
    for (; offset < node.end; offset++) {
      if (text[offset] === '\n') line++;
      else if (/\S/.test(text[offset])) lines.add(line);
    }
  }
  visit(file);
  return lines;
}
