// The holder price on the site comes only from GET /v1/pricing, and only for our own token, so the site never says
// holders pay less while the API does not charge them less.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { holderPriceFrom, shortAddress, tokenLinks } from '../src/data/token.ts'

const CA = '0x1111111111111111111111111111111111111111'
const on = (token: string, minBalance: string) => ({ holder: { token, minBalance, discountPct: 50, header: 'x-holder' } })

test('holder price shows whole tokens when the API has it on for this token', () => {
  assert.deepEqual(holderPriceFrom(on(CA, '2000000000000000000000000'), CA, 18), { minTokens: '2,000,000', discountPct: 50 })
  assert.deepEqual(holderPriceFrom(on(CA.toUpperCase().replace('0X', '0x'), '2000000000000000000000000'), CA, 18), { minTokens: '2,000,000', discountPct: 50 })
})

test('no holder price while the API has it off, for another token, or before launch', () => {
  assert.equal(holderPriceFrom({ holder: null }, CA, 18), null)
  assert.equal(holderPriceFrom(null, CA, 18), null)
  assert.equal(holderPriceFrom(on('0x2222222222222222222222222222222222222222', '1'), CA, 18), null)
  assert.equal(holderPriceFrom(on(CA, '1'), '', 18), null, 'no CA on the site yet')
  assert.equal(holderPriceFrom(on(CA, 'lots'), CA, 18), null)
})

test('short address keeps 0x + 4 and the last 4; links use the address', () => {
  assert.equal(shortAddress('0x8e04abcdef0123456789abcdef0123456789681f'), '0x8e04…681f')
  for (const [, href] of tokenLinks(CA)) assert.ok(href.endsWith(CA), href)
})
