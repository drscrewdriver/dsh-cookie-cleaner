/**
 * locales-dict2 门禁：de / it / ru / es 四语由本模块独占装载，且与 zh 逐键、逐占位符一致。
 * 这里单独只导入 dict2 —— 若哪天把这四语挪回 dict.ts（或注册被打断），本文件立刻红。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../lib/locales-dict2.js'
import { zh, zhKeys, dictionaries } from '../lib/i18n.js'

/** Languages this module owns. */
const OWNED = ['de', 'it', 'ru', 'es']
/** Keys owned by the first module; must stay absent here to prove the split. */
const FOREIGN = ['en', 'ja', 'ko', 'fr']

const HANAKANA = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/

/** Collect the {name} placeholder set of a template. */
function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
}

test('locales-dict2 registers exactly de/it/ru/es and leaves the other four to dict.ts', () => {
  for (const lang of OWNED) {
    assert.ok(dictionaries[lang], `${lang} not registered by locales-dict2`)
  }
  for (const lang of FOREIGN) {
    assert.equal(dictionaries[lang], undefined, `${lang} must not be registered here (ownership split)`)
  }
})

test('every owned dict has exactly the zh key set — no key added or dropped', () => {
  for (const lang of OWNED) {
    assert.deepEqual(Object.keys(dictionaries[lang]).sort(), [...zhKeys].sort(), `${lang} key set drifted from zh`)
  }
})

test('every owned dict value is a non-empty string', () => {
  for (const lang of OWNED) {
    for (const key of zhKeys) {
      const value = dictionaries[lang][key]
      assert.equal(typeof value, 'string', `${lang}.${key} is not a string`)
      assert.ok(value.trim().length >= 2, `${lang}.${key} is empty or too short`)
    }
  }
})

test('placeholders match zh per key — no parameter lost in translation', () => {
  for (const lang of OWNED) {
    for (const key of zhKeys) {
      assert.deepEqual(placeholders(dictionaries[lang][key]), placeholders(zh[key]), `${lang}.${key} placeholder drift: ${dictionaries[lang][key]}`)
    }
  }
})

test('no untranslated CJK/Kana residue in any of the four languages', () => {
  for (const lang of OWNED) {
    for (const key of zhKeys) {
      assert.equal(HANAKANA.test(dictionaries[lang][key]), false, `${lang}.${key} still carries Chinese/Japanese: ${dictionaries[lang][key]}`)
    }
  }
})

test('the statMissing line comes from STAT_MISSING and keeps the {path} slot', () => {
  for (const lang of OWNED) {
    assert.deepEqual(placeholders(dictionaries[lang].statMissing), ['path'], `${lang}.statMissing lost the {path} slot`)
  }
  // Regression guard for the post-assignment ru fix in locales-advise-owner.ts.
  assert.equal(/elsewhere/.test(dictionaries.ru.statMissing), false, 'ru statMissing still contains the English leftover "elsewhere"')
})
