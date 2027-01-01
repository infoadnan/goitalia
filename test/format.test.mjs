import test from 'node:test'
import assert from 'node:assert/strict'
import { shortOperator, isNight, isMetroCode } from '../src/util.js'

test('operator names are short and one-line', () => {
  assert.equal(shortOperator('OEBB Personenverkehr AG Kundenservice'), 'ÖBB')
  assert.equal(shortOperator('Trenitalia S.p.A.'), 'Trenitalia')
  assert.equal(shortOperator('Nuovo Trasporto Viaggiatori'), 'Italo')
  assert.equal(shortOperator('ATAC S.p.A.'), 'ATAC')
  assert.equal(shortOperator(''), '')
  const long = shortOperator('Società Consortile Trasporti Metropolitani Dell Area Vasta Centrale')
  assert.ok(long.length <= 20, long)
})
test('night lines and metro codes', () => {
  assert.equal(isNight('N041', 'BUS'), true); assert.equal(isNight('n1', 'BUS'), true)
  assert.equal(isNight('163', 'BUS'), false); assert.equal(isNight('N5', 'RAIL'), false)
  assert.equal(isMetroCode('MB'), true); assert.equal(isMetroCode('163'), false)
})
