#include "sample.hpp"

#undef NDEBUG
#include <cassert>

using namespace sample;

int main() {
  assert(slug("Hello, World!") == "hello-world");
  assert(slug("Port to Any Language", 9) == "port-to-a");
  assert(median({3, 1, 2}) == 2);
  assert(median({4, 1, 3, 2}) == 2.5);
  assert(word_count("to be or not to be")["be"] == 2);
  assert(parse_range("10-20").end == 20);
  assert(total({{"pen", 2, 1.5}}, 0.1) == 2.7);
  assert(chunk({"a", "b", "c"}, 2).size() == 2);
  assert(initials("Ada Lovelace") == "AL");
  assert(digit_sum(-1234) == 10);
  try {
    parse_range("20-10");
    assert(false);
  } catch (const RangeError&) {
  }
}
