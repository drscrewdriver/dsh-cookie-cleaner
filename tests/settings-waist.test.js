/**
 * settings-waist 门禁：三代宿主的特性检测分派。断言点都落在「可观察的调用形状」上：
 * 传下去的 base 必须是解包后的值（活引用会 ValidationError，且宿主静默吞掉回调异常），
 * installSection 优先于 register，任何一条线缺方法都只降级、绝不 fatal。
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { installSettingsWaist } from '../lib/settings-waist.js'

const NS = 'cookie-cleaner'
const CONFIG = { __config: true }
const BASE_VALUE = { cookieMaxAgeDays: 30 }

let warnings
let originalWarn

beforeEach(() => {
  warnings = []
  originalWarn = console.warn
  console.warn = (...args) => warnings.push(args.map((a) => String(a)).join(' '))
})

afterEach(() => {
  console.warn = originalWarn
})

/** A ctx whose inject records the injected services and hands out a fake service. */
function makeCtx(service) {
  const calls = []
  const ctx = {
    inject(services, cb) {
      calls.push({ services, cb })
    },
    calls,
  }
  return { ctx, calls, fire: () => calls[0].cb({ settings: service }) }
}

test('registers for the settings service only, and on the plugin ctx', () => {
  const { ctx, calls } = makeCtx({})
  installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
  assert.equal(calls.length, 1, 'inject must be called exactly once')
  assert.deepEqual(calls[0].services, ['settings'])
  assert.equal(typeof calls[0].cb, 'function')
})

test('installSection line: passes the unwrapped base value and wires setSource to onSource', () => {
  const seen = []
  const sources = []
  let baseCalls = 0
  const service = {
    installSection(...args) {
      seen.push(args)
    },
  }
  const { ctx, fire } = makeCtx(service)
  installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => (baseCalls++, BASE_VALUE), onSource: (s) => sources.push(s) })

  assert.equal(baseCalls, 0, 'base must not be resolved before the service is known')
  fire()
  assert.equal(baseCalls, 1, 'base must be resolved exactly once, inside the inject callback')
  assert.equal(seen.length, 1, 'installSection must be called once')
  const [aIctx, aNs, aConfig, aBase, aHooks] = seen[0]
  assert.equal(aIctx, ctx)
  assert.equal(aNs, NS)
  assert.equal(aConfig, CONFIG)
  assert.deepEqual(aBase, BASE_VALUE, 'base must be unwrapped (a live getter fails the Host Config validation)')
  assert.equal(typeof aHooks.setSource, 'function')
  assert.equal(typeof aHooks.onChange, 'function')
  aHooks.setSource('user')
  assert.deepEqual(sources, ['user'], 'setSource must forward to onSource')
  assert.match(warnings.join('\n'), /installSection \(0\.1\.2\/0\.1\.5 line\)/)
})

test('register line: used when installSection is absent, still with the unwrapped base', () => {
  const seen = []
  const service = { register: (...args) => seen.push(args) }
  const { ctx, fire } = makeCtx(service)
  installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
  fire()
  assert.equal(seen.length, 1, 'register must be called once')
  const [aNs, aConfig, aOpts] = seen[0]
  assert.equal(aNs, NS)
  assert.equal(aConfig, CONFIG)
  assert.deepEqual(aOpts, { base: BASE_VALUE }, 'register must receive the unwrapped base value')
  assert.match(warnings.join('\n'), /register \(0\.1\.0\/0\.1\.1 line\)/)
})

test('installSection wins over register when both exist', () => {
  const order = []
  const service = {
    installSection: () => order.push('installSection'),
    register: () => order.push('register'),
  }
  const { ctx, fire } = makeCtx(service)
  installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
  fire()
  assert.deepEqual(order, ['installSection'])
})

test('a third-generation service with neither API degrades silently', () => {
  const { ctx, fire } = makeCtx({})
  assert.doesNotThrow(() => {
    installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
    fire()
  })
  assert.deepEqual(warnings, [], 'no warning on the modern line')
})

test('a throwing installSection is reported, never fatal, and does not fall through to register', () => {
  let registered = false
  const service = {
    installSection: () => {
      throw new Error('boom')
    },
    register: () => {
      registered = true
    },
  }
  const { ctx, fire } = makeCtx(service)
  assert.doesNotThrow(() => {
    installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
    fire()
  })
  assert.equal(registered, false, 'register must not be used as a fallback for a failing installSection')
  assert.match(warnings.join('\n'), /installSection FAILED:.*boom/s)
})

test('a throwing register is reported, never fatal', () => {
  const service = {
    register: () => {
      throw new Error('nope')
    },
  }
  const { ctx, fire } = makeCtx(service)
  assert.doesNotThrow(() => {
    installSettingsWaist(ctx, { ns: NS, Config: CONFIG, base: () => BASE_VALUE, onSource: () => {} })
    fire()
  })
  assert.match(warnings.join('\n'), /register FAILED:.*nope/s)
})
