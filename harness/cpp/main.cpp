// The part of the C++ runner without templates: JSON, text forms of values, and
// the program itself. See rewa.hpp.
//
// Usage: runner <folder for the printed text> list|run

#include "rewa.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <map>

#include <fcntl.h>
#if __has_include(<unistd.h>)
#include <unistd.h>
#else
#include <io.h>
#include <process.h>
#endif
#ifndef _WIN32
#include <pthread.h>
#endif
#if __has_include(<cxxabi.h>)
#include <cxxabi.h>
#endif

namespace rewa {
namespace {

constexpr std::size_t STDOUT_CAP = 1'048'576;
constexpr std::string_view B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// ---- JSON -------------------------------------------------------------------------

struct Parser {
  std::string_view s;
  std::size_t i = 0;

  char peek() {
    while (i < s.size() && std::strchr(" \t\r\n", s[i]) != nullptr) i++;
    return i < s.size() ? s[i] : '\0';
  }
  unsigned hex() {
    unsigned n = 0xfffd;
    std::from_chars(s.data() + i, s.data() + i + 4, n, 16);
    i += 4;
    return n;
  }
  static void utf8(unsigned n, std::string& o) {
    if (n < 0x80) o += static_cast<char>(n);
    else {
      const int more = n < 0x800 ? 1 : n < 0x10000 ? 2 : 3;
      o += static_cast<char>((0xff00 >> (more + 1) & 0xff) | n >> 6 * more);
      for (int k = more - 1; k >= 0; k--) o += static_cast<char>(0x80 | (n >> 6 * k & 0x3f));
    }
  }
  std::string string() {
    std::string o;
    peek();
    for (i++; s[i] != '"'; ) {
      if (s[i] != '\\') { o += s[i++]; continue; }
      const char e = s[i + 1];
      i += 2;
      if (e == 'u') {
        unsigned n = hex();
        if (n >= 0xd800 && n < 0xdc00 && s.substr(i, 2) == "\\u") {
          const std::size_t back = i;
          i += 2;
          const unsigned low = hex();
          if (low >= 0xdc00 && low < 0xe000) n = 0x10000 + ((n - 0xd800) << 10) + (low - 0xdc00);
          else i = back;
        }
        // Half a surrogate pair is no text here: it becomes U+FFFD, as in any UTF-8 program.
        utf8(n >= 0xd800 && n < 0xe000 ? 0xfffd : n, o);
      } else o += e == 'n' ? '\n' : e == 't' ? '\t' : e == 'r' ? '\r' : e == 'b' ? '\b' : e == 'f' ? '\f' : e;
    }
    i++;
    return o;
  }
  Js value() {
    Js v;
    const char c = peek();
    const std::size_t from = i;
    if (c == '{' || c == '[') {
      v.kind = c == '{' ? Js::object : Js::list;
      const char close = c == '{' ? '}' : ']';
      for (i++; peek() != close; ) {
        if (c == '{') { v.keys.push_back(string()); peek(); i++; }
        v.items.push_back(value());
        if (peek() == ',') i++;
      }
      i++;
    } else if (c == '"') {
      v.kind = Js::text;
      v.str = string();
    } else {
      while (i < s.size() && std::strchr(",]} \t\r\n", s[i]) == nullptr) i++;
      v.str = s.substr(from, i - from);
      v.kind = c == 't' ? Js::yes : c == 'f' ? Js::no : c == 'n' ? Js::null : Js::number;
      if (v.str.empty()) throw std::runtime_error("malformed Case line");
    }
    v.raw = s.substr(from, i - from);
    return v;
  }
};

struct Function {
  std::string line;
  std::function<Ran(std::vector<Js>)> call;
};
/// By symbol. Filled before main by the wrappers.
std::map<std::string, Function, std::less<>>& table() {
  static std::map<std::string, Function, std::less<>> functions;
  return functions;
}

}  // namespace

const Js& Js::operator[](std::string_view key) const {
  static const Js none;
  for (std::size_t i = 0; i < keys.size(); i++) if (keys[i] == key) return items[i];
  return none;
}

Js undefined() { return Parser{R"({"t":"undefined"})"}.value(); }

void quote(std::string_view s, std::string& o) {
  o += '"';
  for (const char c : s) {
    if (c == '"' || c == '\\') (o += '\\') += c;
    else if (static_cast<unsigned char>(c) < 0x20) {
      char text[8];
      std::snprintf(text, sizeof text, "\\u%04x", c);
      o += text;
    } else o += c;
  }
  o += '"';
}

// ---- Values -----------------------------------------------------------------------

void tagged(std::string_view tag, std::string_view v, std::string& o, bool name) {
  o.append(R"({"t":")").append(tag).append(name ? R"(","name":true,"v":)" : R"(","v":)");
  quote(v, o);
  o += '}';
}

void write_number(double x, std::string& o) {
  char text[64];
  if (std::isnan(x)) return tagged("float", "nan", o);
  tagged("float", std::string_view(text, std::to_chars(text, text + sizeof text, x, std::chars_format::scientific).ptr - text), o);
}

void write_bytes(const unsigned char* at, std::size_t n, std::string& o) {
  std::string text;
  for (std::size_t i = 0; i < n; i += 3) {
    const unsigned group = at[i] << 16 | (i + 1 < n ? at[i + 1] : 0) << 8 | (i + 2 < n ? at[i + 2] : 0);
    for (std::size_t k = 0; k < 4; k++) text += k <= n - i ? B64[group >> (18 - 6 * k) & 63] : '=';
  }
  tagged("bytes", text, o);
}

std::string bytes(const Js& v) {
  std::string o;
  unsigned n = 0, bits = 0;
  for (const char c : v.value().str) {
    const std::size_t digit = B64.find(c);
    if (digit == std::string_view::npos) break;
    n = (n << 6 | static_cast<unsigned>(digit)) & 0xffffff;
    if ((bits += 6) >= 8) o += static_cast<char>(n >> (bits -= 8) & 0xff);
  }
  return o;
}

double number(std::string_view text) { return std::strtod(std::string(text).c_str(), nullptr); }

/// All digits of a whole double.
static std::string digits(double x) {
  char text[400];
  return std::string(text, std::to_chars(text, text + sizeof text, x, std::chars_format::fixed, 0).ptr);
}

std::string whole(const Js& v) {
  if (v.tag() == "int") return v.value().str;
  if (v.tag() != "float") return "";
  const double x = number(v.value().str);
  return std::isfinite(x) && x == std::trunc(x) && !(x == 0 && std::signbit(x)) ? digits(x) : "";
}

std::optional<double> floating(const Js& v) {
  if (v.tag() != "float" && v.tag() != "int") return std::nullopt;
  const double x = number(v.value().str);
  if (v.tag() == "int" && (!std::isfinite(x) || digits(x) != v.value().str)) return std::nullopt;
  return x;
}

std::string plain(std::string_view s) {
  std::string o;
  for (const char c : s) {
    if (c >= 'A' && c <= 'Z') o += static_cast<char>(c + 32);
    else if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || static_cast<unsigned char>(c) >= 0x80) o += c;
  }
  return o;
}

void unfit(const Js& v, std::string_view type) {
  const std::string_view t = v.tag();
  std::string shown;
  if (t == "str") quote(v.value().str.substr(0, 40), shown = "the text ");
  else if (t == "int" || t == "float" || t == "decimal") shown = v.value().str;
  else if (t == "bool") shown = v.value().kind == Js::yes ? "true" : "false";
  else if (v.nothing()) shown = t;
  else shown = t == "map" ? (v["object"].kind == Js::yes ? "an object" : "a map") : t == "bytes" ? "bytes" : "a " + std::string(t == "datetime" ? "date" : t);
  throw Unfit{shown + " does not fit " + std::string(type)};
}

std::string union_of(std::vector<std::string> members) {
  std::string of;
  std::vector<std::string> seen;
  for (const std::string& m : members) {
    bool known = false;
    for (const std::string& s : seen) known |= s == m;
    if (known) continue;
    if (!seen.empty()) of += ',';
    of += m;
    seen.push_back(m);
  }
  if (seen.empty()) return R"({"t":"null"})";
  return seen.size() == 1 ? seen[0] : R"({"t":"union","of":[)" + of + "]}";
}

// ---- Calls ------------------------------------------------------------------------

/// The name of a class without namespaces: out_of_range for std::out_of_range.
std::string class_name(const std::type_info& type) {
  std::string name = type.name();
#if __has_include(<cxxabi.h>)
  int status = 0;
  if (char* text = abi::__cxa_demangle(type.name(), nullptr, nullptr, &status); text != nullptr) {
    name = text;
    std::free(text);
  }
#endif
  name = name.substr(0, name.find('<'));
  const std::size_t at = name.find_last_of(": ");
  return at == std::string::npos ? name : name.substr(at + 1);
}

std::string threw(std::string_view name, std::string_view message) {
  std::string o = R"("kind":"throw","error":{"kind":)";
  quote(name.empty() ? "Error" : name, o);
  o += R"(,"message":)";
  quote(message, o);
  return o + "}";
}

std::string outcome(const std::function<std::string()>& body) {
  try {
    return body();
  } catch (const std::exception& e) {
    return threw(class_name(typeid(e)), e.what());
  } catch (const std::string& s) {
    return threw("Error", s);
  } catch (const char* s) {
    return threw("Error", s);
  } catch (...) {
    return threw("Error", "");
  }
}

bool enlist(std::string symbol, std::string line, std::function<Ran(std::vector<Js>)> call) {
  return table().emplace(std::move(symbol), Function{std::move(line), std::move(call)}).second;
}

// ---- Program ----------------------------------------------------------------------

namespace {

/// The answer to one Case, without the text the function printed.
struct Answer { std::string head, tail; };

Answer answer(const Js& given) {
  try {
    const std::string& symbol = given["unit"]["symbol"].str;
    const auto f = table().find(symbol);
    if (f == table().end() || !f->second.call) throw Unfit{"no function " + symbol};
    const std::vector<Js>& args = given["args"].items;
    const Ran ran = f->second.call(args);
    std::string tail = R"(,"mutated":[)";
    for (const Js& p : given["mutable"].items) {
      const std::string& position = p["position"].str;
      const std::size_t at = std::strtoul(position.c_str(), nullptr, 10);
      std::string_view value = at < args.size() ? args[at].raw : R"({"t":"undefined"})";
      for (const auto& c : ran.changed) if (c.first == at) value = c.second;
      if (tail.back() != '[') tail += ',';
      tail.append(R"({"position":)").append(position).append(R"(,"value":)").append(value).append("}");
    }
    return {ran.outcome, tail + "]"};
  } catch (const Unfit& e) {
    std::string reason;
    quote(e.why, reason);
    return {R"("kind":"unbuildable","reason":)" + reason, ""};
  }
}

/// Answers go to the real standard output, and whatever the functions print to a file.
int run(const std::string& folder) {
  const std::string path = folder + "/printed-" + std::to_string(getpid());
  std::fclose(std::fopen(path.c_str(), "wb"));
  std::FILE* printed = std::fopen(path.c_str(), "rb");
  const int real = dup(1);
  int flags = O_WRONLY | O_APPEND;
#ifdef _WIN32
  flags |= _O_BINARY;
#endif
  dup2(open(path.c_str(), flags), 1);
#ifdef _WIN32
  for (const int fd : {0, 1, real}) _setmode(fd, _O_BINARY);
#endif
  std::FILE* out = fdopen(real, "wb");
  long seen = 0;
  for (std::string line; std::getline(std::cin, line); ) {
    if (line.find_first_not_of(" \r") == std::string::npos) continue;
    const Js given = Parser{line}.value();
    const Answer a = answer(given);
    std::cout.flush();
    std::fflush(stdout);
    std::string text;
    char part[4096];
    std::fseek(printed, seen, SEEK_SET);
    while (const std::size_t n = std::fread(part, 1, sizeof part, printed)) text.append(part, n);
    seen += static_cast<long>(text.size());
    std::string o = R"({"v":1,)" + a.head;
    if (!a.tail.empty()) {
      o += R"(,"stdout":)";
      quote(text.size() > STDOUT_CAP ? "" : text, o);
      o += a.tail;
      if (text.size() > STDOUT_CAP) o += R"(,"stdoutOverflow":true)";
    }
    o += "}\n";
    if (std::fwrite(o.data(), 1, o.size(), out) != o.size() || std::fflush(out) != 0) return 2;
  }
  std::fclose(printed);
  return 0;
}

}  // namespace
}  // namespace rewa

int main(int argc, char** argv) {
  static std::string folder = argc > 1 ? argv[1] : ".";
  if (argc > 2 && std::string_view(argv[2]) == "list") {
    for (const auto& [symbol, f] : rewa::table()) std::cout << f.line << '\n';
    return 0;
  }
#ifdef _WIN32
  // The linker gives the main thread its stack (--stack in cpp-kit.ts).
  return rewa::run(folder);
#else
  // Node gives a deeply nested call about as much room as this.
  pthread_attr_t attributes;
  pthread_attr_init(&attributes);
  pthread_attr_setstacksize(&attributes, 256u << 20);
  pthread_t thread;
  static int code = 2;
  pthread_create(&thread, &attributes, [](void*) -> void* { code = rewa::run(folder); return nullptr; }, nullptr);
  pthread_join(thread, nullptr);
  return code;
#endif
}
