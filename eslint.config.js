// @ts-check
import js from '@eslint/js'
import globals from 'globals'

/**
 * flat 配置：host 半正在从 JS 迁移到 TS（rc.2..rc.6）。
 * - `.js` 用 espree（默认）lint；`.ts`/`.tsx` 交给 `npm run typecheck`（tsc strict）——
 *   本仓用 TypeScript 7.0，typescript-eslint parser 尚不支持 TS 7，故不纳入 eslint。
 * - patch-model 的「零 IO / 零宿主依赖」边界：迁移期同时由本文件的 no-restricted-imports
 *   （命中 src/patch-model.js）与 `tests/patch-model-boundary.test.js`（扫描 .js/.ts 源码，
 *   禁止 node:fs|path|os|child_process|sqlite|http 及 ./patch-guard|patch-read|cli|index）双重把守。
 */
export default [
  {
    ignores: ['node_modules/', 'lib/', 'dist/', 'tests/fixtures/', 'src/**/*.ts', 'src/**/*.tsx'],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['tests/**/*.js'],
    rules: {
      // 测试里允许断言用的宽松模式
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    /**
     * 判定内核零 IO、零宿主依赖（仍是 .js 时由 eslint 把守；改名 .ts 后由边界测试把守）。
     */
    files: ['src/patch-model.js'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: ['node:fs', 'node:path', 'node:os', 'node:child_process', 'node:sqlite', 'node:http'],
        patterns: ['fs', 'path', 'os', '@deepseek-ai/*', './patch-guard.js', './patch-read.js', './cli.js', './index.js'],
      }],
    },
  },
]
