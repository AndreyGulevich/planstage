import { closeSync, constants, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// В учебном проекте меняется только copy.json. Команды из плана не исполняются.
export function catalogChecks(root) {
  return {
    analysis: { paths: ['copy.json'], rules: [{ glob: 'copy.json', checks: ['C-01'] }] },
    runners: {
      'C-01': {
        version: '1',
        files: ['copy.json'],
        run() {
          const file = openSync(join(root, 'copy.json'), constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const copy = JSON.parse(readFileSync(file, 'utf8'))
            const passed = copy?.empty === 'Ничего не найдено'
            return {
              passed,
              observed: passed ? 'Подпись совпала' : 'Значение empty отличается от ожидаемого',
              selected: 1, executed: 1, skipped: 0, failed: passed ? 0 : 1
            }
          } finally {
            closeSync(file)
          }
        }
      }
    }
  }
}
