# frozen_string_literal: true

# The sample library in Ruby; see tests/fixtures/kits/typescript/src/sample.ts.
module Sample
  class RangeError < StandardError; end

  module_function

  # @param title [String]
  # @param max [Float, nil]
  # @return [String]
  def slug(title, max = nil)
    out = +""
    title.each_char do |ch|
      c = ch.match?(/\A[A-Z]\z/) ? ch.downcase : ch
      if c.match?(/\A[a-z0-9]\z/)
        out << c
      elsif !out.empty? && !out.end_with?("-")
        out << "-"
      end
    end
    out = out[0, max.clamp(0, out.length).floor] if max && out.length > max
    out.delete_suffix("-")
  end

  # @param values [Array<Float>]
  # @return [Float, nil]
  def median(values)
    # sort_by with the index keeps equal values (0.0 and -0.0) in order; sort does not.
    sorted = values.select(&:finite?).each_with_index.sort_by { |v, i| [v, i] }.map(&:first)
    return nil if sorted.empty?

    mid = sorted.length / 2
    sorted.length.odd? ? sorted[mid].to_f : (sorted[mid - 1] + sorted[mid]) / 2.0
  end

  # @param text [String]
  # @return [Hash{String => Integer}]
  def word_count(text)
    text.split(/ /).reject(&:empty?).tally
  end

  # @param spec [String]
  # @return [Hash]
  def parse_range(spec)
    m = /\A([0-9]{1,9})-([0-9]{1,9})\z/.match(spec) or raise ArgumentError, "invalid range: #{spec}"
    first, last = m.captures.map { |d| d.to_i(10) }
    raise RangeError, "range ends before it starts: #{first} > #{last}" if first > last

    { start: first, end: last }
  end

  # @param lines [Array<Hash>]
  # @param discount [Float]
  # @return [Float]
  def total(lines, discount = 0.0)
    sum = 0.0
    lines.each { |line| sum += line[:quantity].to_f * line[:price] }
    sum - sum * discount
  end

  # @param items [Array<String>]
  # @param size [Float]
  # @return [Array<Array<String>>]
  def chunk(items, size)
    raise RangeError, "size must be at least 1" unless size >= 1

    items.each_slice([size, [items.length, 1].max].min.floor).to_a
  end

  # @param items [Array<Float>]
  # @return [void]
  def rotate(items)
    items.rotate!
    nil
  end

  # @param name [String, nil]
  # @return [String, nil]
  def initials(name)
    name&.split(/ /)&.reject(&:empty?)&.map { |w| w[0] }&.join
  end

  # @param n [Integer]
  # @return [Integer]
  def digit_sum(n)
    n.abs.digits.sum
  end
end
