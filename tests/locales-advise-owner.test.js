/**
 * locales-advise-owner 门禁：owner-mismatch 档与 missing 档的文案必须 9 语齐、占位符一致，
 * 且真的被两个运行时字典接走（漏接一个语言就是这里红，而不是用户看到半句中文）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ADVISE_OWNER, STAT_MISSING } from '../lib/locales-advise-owner.js'
import '../lib/locales-dict.js'
import '../lib/locales-dict2.js'
import { LANGS, dictionaries } from '../lib/i18n.js'

const HANAKANA = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/
const LATIN = ['en', 'fr', 'de', 'it', 'es']

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
}

test('both tables carry exactly the nine shipped languages', () => {
  assert.deepEqual(Object.keys(ADVISE_OWNER).sort(), [...LANGS].sort(), 'ADVISE_OWNER language set drifted')
  assert.deepEqual(Object.keys(STAT_MISSING).sort(), [...LANGS].sort(), 'STAT_MISSING language set drifted')
})

test('every line is non-empty and keeps the two-space report indent', () => {
  for (const lang of LANGS) {
    assert.ok(ADVISE_OWNER[lang].trim().length >= 20, `ADVISE_OWNER.${lang} is missing or too short`)
    assert.ok(ADVISE_OWNER[lang].startsWith('  '), `ADVISE_OWNER.${lang} lost the two-space indent`)
    assert.ok(STAT_MISSING[lang].trim().length >= 10, `STAT_MISSING.${lang} is missing or too short`)
  }
})

test('STAT_MISSING keeps exactly one {path} slot in every language', () => {
  for (const lang of LANGS) {
    assert.deepEqual(placeholders(STAT_MISSING[lang]), ['path'], `STAT_MISSING.${lang} placeholder drift`)
  }
})

test('no Chinese/Kana residue in Latin or Cyrillic languages', () => {
  for (const lang of [...LATIN, 'ru']) {
    assert.equal(HANAKANA.test(ADVISE_OWNER[lang]), false, `ADVISE_OWNER.${lang} is untranslated`)
    assert.equal(HANAKANA.test(STAT_MISSING[lang]), false, `STAT_MISSING.${lang} is untranslated`)
  }
})

test('the ru statMissing English leftover is gone', () => {
  assert.equal(/elsewhere/.test(STAT_MISSING.ru), false, 'ru wording still mixes in "elsewhere"')
  assert.match(STAT_MISSING.ru, /\{path\}/, 'ru wording lost {path}')
})

test('both tables are wired into every runtime dictionary', () => {
  for (const lang of LANGS) {
    assert.equal(dictionaries[lang].adviseOwner, ADVISE_OWNER[lang], `dictionaries.${lang}.adviseOwner is not the shared table entry`)
    assert.equal(dictionaries[lang].statMissing, STAT_MISSING[lang], `dictionaries.${lang}.statMissing is not the shared table entry`)
  }
})
