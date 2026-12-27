'use strict'

const OWNER = Symbol('owner')
const STRICT = /^(\d{1,9})\.(\d{1,9})(?:-([a-z]+(?:\.[a-z]+)*))?$/
const LOOSE = /^[v=\s]*(\d{1,9})\.(\d{1,9})(?:-?([a-z]+(?:\.[a-z]+)*))?$/

// A class without a declared type, as many packages write it.
class Version {
  constructor (text, options) {
    if (text instanceof Version) text = text.raw
    if (typeof text !== 'string') throw new TypeError('a version is a text')
    const m = text.trim().match(options && options.loose ? LOOSE : STRICT)
    if (!m) throw new TypeError(`Invalid version: ${text}`)
    this.raw = text
    this.major = Number(m[1])
    this.minor = Number(m[2])
    this.tags = m[3] ? m[3].split('.') : []
    this.owner = OWNER
    this._bumps = 0
  }

  get label () {
    return `${this.major}.${this.minor}${this.tags.length ? '-' + this.tags.join('.') : ''}`
  }

  bump (part) {
    if (part !== 'major' && part !== 'minor') throw new Error(`unknown part: ${part}`)
    // The first step of a version with tags only removes them.
    if (this.tags.length === 0 || (part === 'major' && this.minor !== 0)) this[part]++
    if (part === 'major') this.minor = 0
    this.tags = []
    this._bumps++
    return this
  }

  compare (other) {
    if (!(other instanceof Version)) other = new Version(other)
    const by = Math.sign(this.major - other.major) || Math.sign(this.minor - other.minor)
    if (by !== 0 || this.tags.length === other.tags.length) return by
    return this.tags.length === 0 ? 1 : -1
  }

  meets (range) {
    return range.from.compare(this) <= 0
  }

  copy () {
    return new Version(this.label)
  }

  each (...names) {
    return names.map((n) => this[n])
  }
}

module.exports = Version
