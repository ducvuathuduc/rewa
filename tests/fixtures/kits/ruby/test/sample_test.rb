# frozen_string_literal: true

require "minitest/autorun"
require "sample"

class SampleTest < Minitest::Test
  def test_sample
    assert_equal "hello-world", Sample.slug("Hello, World!", nil)
    assert_equal "port-to-a", Sample.slug("Port to Any Language", 9.0)
    assert_equal 2.0, Sample.median([3.0, 1.0, 2.0])
    assert_equal 2, Sample.word_count("to be or not to be")["to"]
    assert_equal({ start: 10, end: 20 }, Sample.parse_range("10-20"))
    assert_raises(Sample::RangeError) { Sample.parse_range("20-10") }
    assert_raises(ArgumentError) { Sample.parse_range("ten") }
    assert_equal 2.7, Sample.total([{ name: "pen", quantity: 2.0, price: 1.5 }], 0.1)
    assert_equal [%w[a b], %w[c]], Sample.chunk(["a", "b", "c"], 2.0)
    assert_equal "AL", Sample.initials("Ada Lovelace")
    assert_equal 10, Sample.digit_sum(-1234)
  end
end
