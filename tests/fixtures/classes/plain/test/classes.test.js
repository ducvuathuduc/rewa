const test = require('node:test')
const assert = require('node:assert')
const { Version, Basket } = require('..')

test('versions', () => {
  for (const [text, options, label] of [['1.2', undefined, '1.2'], ['v1.2beta', { loose: true }, '1.2-beta'], ['3.0-rc.a', { loose: false }, '3.0-rc.a']]) {
    const v = new Version(text, options)
    assert.equal(v.label, label)
    assert.equal(v.compare(label), 0)
  }
  assert.throws(() => new Version('one'))
  assert.equal(new Version('1.2-beta').bump('minor').label, '1.2')
  assert.equal(new Version('1.2').meets({ from: new Version('1.0') }), true)
})

test('a basket', () => {
  let basket
  test.beforeEach(() => { basket = new Basket(2) })
  basket.add('pear', 2)
  basket.add('fig')
  assert.equal(basket.count('pear'), 2)
  assert.equal(basket.drop(), 'fig')
})
