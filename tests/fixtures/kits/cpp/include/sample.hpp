// The sample library of tests/fixtures/kits in C++.

#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace sample {

struct Line {
  std::string name;
  double quantity;
  double price;
};

struct Range {
  std::int64_t start;
  std::int64_t end;
};

class RangeError : public std::runtime_error {
 public:
  using std::runtime_error::runtime_error;
};

std::string slug(std::string_view title, std::optional<double> max = std::nullopt);
std::optional<double> median(const std::vector<double>& values);
std::map<std::string, int> word_count(std::string_view text);
Range parse_range(const std::string& spec);
double total(const std::vector<Line>& lines, double discount = 0);
std::vector<std::vector<std::string>> chunk(const std::vector<std::string>& items, double size);
void rotate(std::vector<double>& items);
std::optional<std::string> initials(const std::optional<std::string>& name);
std::int64_t digit_sum(std::int64_t n);

}  // namespace sample
