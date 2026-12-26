#include "sample.hpp"

#include <algorithm>
#include <cmath>

namespace sample {
namespace {

bool is_digit(char c) { return c >= '0' && c <= '9'; }

/// The words between single spaces; there may be empty ones.
std::vector<std::string> split(std::string_view text) {
  std::vector<std::string> words(1);
  for (const char c : text) {
    if (c == ' ') words.emplace_back();
    else words.back() += c;
  }
  return words;
}

std::optional<std::int64_t> number(const std::string& text) {
  if (text.empty() || text.size() > 9 || !std::all_of(text.begin(), text.end(), is_digit)) return std::nullopt;
  return std::stoll(text);
}

}  // namespace

std::string slug(std::string_view title, std::optional<double> max) {
  std::string out;
  for (char c : title) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
    if ((c >= 'a' && c <= 'z') || is_digit(c)) out += c;
    else if (!out.empty() && out.back() != '-') out += '-';
  }
  if (max && static_cast<double>(out.size()) > *max) out.resize(static_cast<std::size_t>(std::max(0.0, *max)));
  if (!out.empty() && out.back() == '-') out.pop_back();
  return out;
}

std::optional<double> median(const std::vector<double>& values) {
  std::vector<double> sorted;
  std::copy_if(values.begin(), values.end(), std::back_inserter(sorted), [](double v) { return std::isfinite(v); });
  // Stable, because -0 and 0 are equal here.
  std::stable_sort(sorted.begin(), sorted.end());
  if (sorted.empty()) return std::nullopt;
  const std::size_t mid = sorted.size() / 2;
  return sorted.size() % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

std::map<std::string, int> word_count(std::string_view text) {
  std::map<std::string, int> counts;
  for (const std::string& word : split(text)) {
    if (!word.empty()) counts[word]++;
  }
  return counts;
}

Range parse_range(const std::string& spec) {
  const std::size_t dash = spec.find('-');
  const auto start = number(spec.substr(0, dash));
  const auto end = dash == std::string::npos ? std::nullopt : number(spec.substr(dash + 1));
  if (!start || !end) throw std::invalid_argument("invalid range: " + spec);
  if (*start > *end) throw RangeError("range ends before it starts: " + std::to_string(*start) + " > " + std::to_string(*end));
  return {*start, *end};
}

double total(const std::vector<Line>& lines, double discount) {
  double sum = 0;
  for (const Line& line : lines) sum += line.quantity * line.price;
  return sum - sum * discount;
}

std::vector<std::vector<std::string>> chunk(const std::vector<std::string>& items, double size) {
  if (!(size >= 1)) throw RangeError("size must be at least 1");
  const double step = std::floor(size);
  const auto count = static_cast<double>(items.size());
  std::vector<std::vector<std::string>> out;
  for (double i = 0; i < count; i += step) {
    out.emplace_back(items.begin() + static_cast<std::ptrdiff_t>(i), items.begin() + static_cast<std::ptrdiff_t>(std::min(count, i + step)));
  }
  return out;
}

void rotate(std::vector<double>& items) {
  if (!items.empty()) std::rotate(items.begin(), items.begin() + 1, items.end());
}

std::optional<std::string> initials(const std::optional<std::string>& name) {
  if (!name) return std::nullopt;
  std::string out;
  for (const std::string& word : split(*name)) {
    // The first byte and the bytes that continue the same code point.
    for (std::size_t i = 0; i < word.size() && (i == 0 || (word[i] & 0xc0) == 0x80); i++) out += word[i];
  }
  return out;
}

std::int64_t digit_sum(std::int64_t n) {
  std::int64_t sum = 0;
  for (const char c : std::to_string(n)) {
    if (c != '-') sum += c - '0';
  }
  return sum;
}

}  // namespace sample
