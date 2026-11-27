/**
 * patch-model 零 IO / 零宿主依赖边界守卫（迁移期跨 .js/.ts 生效）。
 *
 * 由来：宿主半（patch-guard）与 CLI（patch-read）共用这一份判定内核——任一侧能自己读盘，
 * 两套结论就会各说一套，用户看到的是「同一个按钮给了不同答案」。
 * eslint 的 no-restricted-imports 只在文件仍是 .js 时命中；改名 .ts 后（本仓 TS 7.0，
 * typescript-eslint 暂不支持）由本测试扫描源码文本兜底，违规一律 fail。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')

// 禁止出现在 patch-model 里的运行期依赖（含 `import type`，因为这是运行期边界而非类型边界）。
const FORBIDDEN_PATHS = ['node:fs', 'node:path', 'node:os', 'node:child_process', 'node:sqlite', 'node:http']
const FORBIDDEN_RELATIVES = ['./patch-guard', './patch-read', './cli', './index']

function readKernelSource() {
  const ts = path.join(ROOT, 'src', 'patch-model.ts')
  const js = path.join(ROOT, 'src', 'patch-model.js')
  if (fs.existsSync(ts)) return fs.readFileSync(ts, 'utf8')
  if (fs.existsSync(js)) return fs.readFileSync(js, 'utf8')
  assert.fail('src/patch-model.(ts|js) 均不存在')
}

test('patch-model 不引入任何 IO / 宿主依赖（零 IO 判定内核）', () => {
  const src = readKernelSource()
  for (const spec of FORBIDDEN_PATHS) {
    const re = new RegExp(`from\\s+['"]${spec.replace(':', ':')}['"]`)
    assert.ok(!re.test(src), `patch-model 不得 import '${spec}'（判定内核必须零 IO）`)
  }
  for (const rel of FORBIDDEN_RELATIVES) {
    const re = new RegExp(`from\\s+['"]${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.js)?['"]`)
    assert.ok(!re.test(src), `patch-model 不得 import '${rel}'（不得依赖外层守卫/入口）`)
  }
})
