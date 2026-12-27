// A class from the time before `class`.
function Basket (limit) {
  this.limit = limit || 3
  this._items = []
}

Basket.prototype.add = function (name, count) {
  if (this._items.length >= this.limit) throw new RangeError('the basket is full')
  this._items.push({ name: name, count: count === undefined ? 1 : count })
  return this
}

Basket.prototype.drop = function () {
  var last = this._items.pop()
  return last === undefined ? null : last.name
}

Basket.prototype.count = function (name) {
  return this._items.filter(function (i) { return i.name === name }).reduce(function (sum, i) { return sum + i.count }, 0)
}

exports.Basket = Basket
