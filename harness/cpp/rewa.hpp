// REWA runner for C++: the templates every wrapper needs. The protocol is
// described in src/adapters/lang/kit.ts and src/engine/harness-protocol.ts.
// C++ cannot list the names of a program, so src/adapters/lang/cpp-kit.ts reads
// them with a parser and adds one line per public function (`add`), struct
// (`Object`) and enum (`Names`). The types come from the compiler, here.
// main.cpp holds what needs no templates.

#pragma once

#include <array>
#include <charconv>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <functional>
#include <initializer_list>
#include <limits>
#include <memory>
#include <optional>
#include <ratio>
#include <span>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <typeinfo>
#include <utility>
#include <variant>
#include <vector>

namespace rewa {

// ---- main.cpp -------------------------------------------------------------------

/// A JSON value. Arguments are Canonical_Values (src/engine/canonical.ts) in this form.
struct Js {
  enum Kind { null, no, yes, number, text, list, object } kind = null;
  std::string str;
  std::vector<Js> items;
  std::vector<std::string> keys;
  std::string_view raw;

  const Js& operator[](std::string_view key) const;
  std::string_view tag() const { return (*this)["t"].str; }
  const Js& value() const { return (*this)["v"]; }
  bool nothing() const { return tag() == "null" || tag() == "undefined"; }
};

/// The input cannot be built in the type the function declares.
struct Unfit { std::string why; };
[[noreturn]] void unfit(const Js& v, std::string_view type);

void quote(std::string_view s, std::string& o);
void tagged(std::string_view tag, std::string_view v, std::string& o, bool name = false);
void write_number(double x, std::string& o);
void write_bytes(const unsigned char* at, std::size_t n, std::string& o);
std::string bytes(const Js& v);
double number(std::string_view text);
/// Digits of a whole number, also of one given as 5.0; "" for anything else.
std::string whole(const Js& v);
/// The number itself when a double holds it exactly.
std::optional<double> floating(const Js& v);
/// A name without what naming styles change.
std::string plain(std::string_view s);
std::string class_name(const std::type_info& type);
std::string threw(std::string_view name, std::string_view message);
/// Runs the function and says how it ended: `body` writes the value it returned.
std::string outcome(const std::function<std::string()>& body);
std::string union_of(std::vector<std::string> members);

struct Ran {
  std::string outcome;
  std::vector<std::pair<std::size_t, std::string>> changed;
};
/// Makes a function known to `list` and `run`. `line` is what `list` prints.
bool enlist(std::string symbol, std::string line, std::function<Ran(std::vector<Js>)> call);
/// The argument for a parameter the call leaves out.
Js undefined();

// ---- Types ----------------------------------------------------------------------

template <class C, class M> struct Field { const char* name; M C::*at; bool optional; };
template <class T> struct Object;
template <class T> struct Names;

template <class... T> struct Types {};
template <class T> inline constexpr bool is_span = false;
template <class E, std::size_t N> inline constexpr bool is_span<std::span<E, N>> = true;
template <class T> inline constexpr bool is_optional = false;
template <class T> inline constexpr bool is_optional<std::optional<T>> = true;

template <class T> concept Byte = std::is_same_v<std::remove_cv_t<T>, std::uint8_t> || std::is_same_v<std::remove_cv_t<T>, std::byte>;
template <class T> concept Integer = std::is_integral_v<T> && !std::is_same_v<T, bool> && !std::is_same_v<T, char> && requires(char* p, T n) { std::from_chars(p, p, n); std::to_chars(p, p, n); };
template <class T> concept Text = std::is_same_v<T, std::string> || std::is_same_v<T, std::string_view> || std::is_same_v<T, const char*>;
template <class T> concept Nothing = std::is_same_v<T, std::nullptr_t> || std::is_same_v<T, std::monostate> || std::is_same_v<T, std::nullopt_t>;
/// std::chrono::time_point.
template <class T> concept Moment = requires(T t) { typename T::clock; typename T::duration::period; t.time_since_epoch().count(); };
template <class T> concept Enum = requires { Names<T>::all; };
template <class T> concept Struct = requires { Object<T>::fields; };
/// A buffer (char*, uint8_t*) has no length, so only pointers to one value count.
template <class T> concept Pointer = std::is_pointer_v<T> && std::is_object_v<std::remove_pointer_t<T>> && !Byte<std::remove_pointer_t<T>> && !std::is_same_v<std::remove_cv_t<std::remove_pointer_t<T>>, char>;
/// A value that may be missing: T*, std::optional, std::unique_ptr and std::shared_ptr.
template <class T> concept Maybe = Pointer<T> || is_optional<T> || requires(T t) { typename T::element_type; t.get(); *t; };
template <class T> using Held = std::remove_cvref_t<decltype(*std::declval<T&>())>;
template <class T> concept Map = requires(T t) { typename T::key_type; typename T::mapped_type; t.begin(); };
template <class T> concept Set = !Map<T> && requires(T t) { typename T::key_type; t.begin(); };
template <class T> concept List = !Text<T> && !Set<T> && !Map<T> && requires(T t, typename T::value_type x) { t.push_back(std::move(x)); t.begin(); };
/// std::pair, std::tuple and std::array.
template <class T> concept Tuple = requires { std::tuple_size<T>::value; };
template <class... A> Types<A...> alternatives(const std::variant<A...>&);
/// std::variant, or a struct derived from one.
template <class T> concept Variant = requires(const T& t) { alternatives(t); };
/// std::expected.
template <class T> concept Expected = requires(const T& t) { typename T::error_type; typename T::value_type; t.has_value(); t.error(); };

template <class T> constexpr std::string_view name_of() {
  std::string_view s = __PRETTY_FUNCTION__;
  s.remove_prefix(s.find("T = ") + 4);
  return s.substr(0, s.find_first_of(";]"));
}

template <class T, class... In> constexpr std::string_view lacks();
template <class... T, class... In> constexpr std::string_view lacks_any(Types<T...>, Types<In...>) {
  std::string_view found;
  (void)((found = lacks<T, In...>(), found.empty()) && ...);
  return found;
}
template <class T> auto elements() { return []<std::size_t... I>(std::index_sequence<I...>) { return Types<std::tuple_element_t<I, T>...>{}; }(std::make_index_sequence<std::tuple_size_v<T>>{}); }
template <class C, class... M> Types<std::remove_cv_t<M>...> members(const std::tuple<Field<C, M>...>&);

/// The name of the first type inside T that has no value form, or "". `In`: the types around it.
template <class T, class... In> constexpr std::string_view lacks() {
  if constexpr ((std::is_same_v<T, In> || ...)) return {};
  else if constexpr (std::is_same_v<T, bool> || std::is_same_v<T, char> || Byte<T> || Integer<T> || std::is_floating_point_v<T> || Text<T> || Nothing<T> || Moment<T> || Enum<T>) return {};
  else if constexpr (Maybe<T>) return lacks<Held<T>, In...>();
  else if constexpr (Variant<T>) return lacks_any(decltype(alternatives(std::declval<const T&>())){}, Types<T, In...>{});
  else if constexpr (Map<T>) return lacks_any(Types<typename T::key_type, typename T::mapped_type>{}, Types<In...>{});
  else if constexpr (Set<T> || List<T> || is_span<T>) return lacks<typename T::value_type, In...>();
  else if constexpr (Tuple<T>) return lacks_any(decltype(elements<T>()){}, Types<In...>{});
  else if constexpr (Struct<T>) return lacks_any(decltype(members(Object<T>::fields)){}, Types<T, In...>{});
  else return name_of<T>();
}

/// A type that contains itself has no finite description.
struct Endless {};

template <class T, class... In> std::string type_of();
template <class T, class... In> void type_into(std::vector<std::string>& o);
template <class... T, class... In> std::vector<std::string> types_of(Types<T...>, Types<In...>) {
  std::vector<std::string> o;
  (o.push_back(type_of<T, In...>()), ...);
  return o;
}
template <class... T, class... In> void types_into(Types<T...>, Types<In...>, std::vector<std::string>& o) { (type_into<T, In...>(o), ...); }

template <class T, class... In> void type_into(std::vector<std::string>& o) {
  if constexpr (Maybe<T>) {
    type_into<Held<T>, In...>(o);
    o.push_back(R"({"t":"null"})");
  } else if constexpr (Variant<T>) {
    if constexpr ((std::is_same_v<T, In> || ...)) throw Endless{};
    else types_into(decltype(alternatives(std::declval<const T&>())){}, Types<T, In...>{}, o);
  } else o.push_back(type_of<T, In...>());
}

/// The CanonicalType (src/engine/types.ts) of T.
template <class T, class... In> std::string type_of() {
  if constexpr ((std::is_same_v<T, In> || ...)) throw Endless{};
  else if constexpr (std::is_same_v<T, bool>) return R"({"t":"bool"})";
  else if constexpr (std::is_same_v<T, std::byte>) return type_of<std::uint8_t>();
  else if constexpr (Integer<T>) return R"({"t":"int","range":{"min":")" + std::to_string(std::numeric_limits<T>::min()) + R"(","max":")" + std::to_string(std::numeric_limits<T>::max()) + R"("}})";
  else if constexpr (std::is_same_v<T, float>) return R"({"t":"float","single":true})";
  else if constexpr (std::is_floating_point_v<T>) return R"({"t":"float"})";
  else if constexpr (Text<T> || std::is_same_v<T, char>) return R"({"t":"str"})";
  else if constexpr (Nothing<T>) return R"({"t":"null"})";
  else if constexpr (Moment<T>) return R"({"t":"datetime"})";
  else if constexpr (Enum<T>) {
    std::string o = R"({"t":"str","values":[)";
    for (const auto& [value, name] : Names<T>::all) { if (o.back() != '[') o += ','; quote(name, o); }
    return o + "]}";
  } else if constexpr (Maybe<T> || Variant<T>) {
    std::vector<std::string> of;
    type_into<T, In...>(of);
    return union_of(std::move(of));
  } else if constexpr (Map<T>) return R"({"t":"map","key":)" + type_of<typename T::key_type, In...>() + R"(,"value":)" + type_of<typename T::mapped_type, In...>() + "}";
  else if constexpr (Set<T>) return R"({"t":"set","of":)" + type_of<typename T::key_type, In...>() + "}";
  else if constexpr (List<T> || is_span<T>) return Byte<typename T::value_type> ? R"({"t":"bytes"})" : R"({"t":"list","of":)" + type_of<typename T::value_type, In...>() + "}";
  else if constexpr (Tuple<T>) {
    const auto of = types_of(decltype(elements<T>()){}, Types<In...>{});
    std::string o = R"({"t":"list","of":)" + union_of(of) + R"(,"items":[)";
    for (const auto& t : of) { if (o.back() != '[') o += ','; o += t; }
    return o + "]}";
  } else {
    const auto of = types_of(decltype(members(Object<T>::fields)){}, Types<T, In...>{});
    std::string o = R"({"t":"map","key":{"t":"str"},"value":)" + union_of(of) + R"(,"object":true,"fields":[)";
    std::size_t i = 0;
    std::apply([&](const auto&... f) { ((o += i > 0 ? R"(,{"name":)" : R"({"name":)", quote(f.name, o), o += R"(,"type":)" + of[i++] + (f.optional ? R"(,"optional":true})" : "}")), ...); }, Object<T>::fields);
    return o + "]}";
  }
}

// ---- Reading --------------------------------------------------------------------

template <class T> T read(const Js& v);

template <class T> T read_enum(const Js& v) {
  if (v.tag() == "str") {
    for (const auto& [value, name] : Names<T>::all) if (v.value().str == name) return value;
    for (const auto& [value, name] : Names<T>::all) if (plain(v.value().str) == plain(name)) return value;
  } else if (const std::string text = whole(v); !text.empty()) {
    for (const auto& [value, name] : Names<T>::all) if (std::to_string(static_cast<std::underlying_type_t<T>>(value)) == text) return value;
  }
  unfit(v, name_of<T>());
}

template <class T> T read_struct(const Js& v) {
  if (v.tag() != "map") unfit(v, name_of<T>());
  std::vector<const Js*> left;
  for (const Js& entry : v.value().items) left.push_back(&entry);
  const auto take = [&](std::string_view field) -> const Js* {
    for (const bool exact : {true, false}) {
      for (auto at = left.begin(); at != left.end(); ++at) {
        const std::string& key = (*at)->items[0].value().str;
        if (!(exact ? key == field : plain(key) == plain(field))) continue;
        const Js* value = &(*at)->items[1];
        left.erase(at);
        return value;
      }
    }
    return nullptr;
  };
  const auto one = [&]<class C, class M>(const Field<C, M>& f) -> std::optional<std::remove_cv_t<M>> {
    const Js* value = take(f.name);
    using Own = std::remove_cv_t<M>;
    // false, 0 and empty stand for a property that was left out, in a member that is no std::optional.
    constexpr bool plain = std::is_arithmetic_v<Own> || requires(Own m) { m.clear(); };
    if (value == nullptr || ((f.optional || plain) && value->tag() == "undefined")) {
      if constexpr (Maybe<Own> || plain) { if (!f.optional) return Own{}; }
      if (f.optional) return std::nullopt;
      throw Unfit{std::string(Object<T>::name) + "." + f.name + " is not optional, and the value has no such property"};
    }
    try {
      return read<std::remove_cv_t<M>>(*value);
    } catch (Unfit& e) {
      throw Unfit{std::string(f.name) + ": " + e.why};
    }
  };
  return std::apply([&](const auto&... f) {
    // Braces keep the order of the fields.
    std::tuple values{one(f)...};
    // The property that says which variant of a tagged union this is has the name of the struct as its value.
    std::erase_if(left, [](const Js* entry) { return entry->items[1].tag() == "str" && plain(entry->items[1].value().str) == plain(Object<T>::name); });
    if (!left.empty()) throw Unfit{std::string(Object<T>::name) + " has no field for the property " + left[0]->items[0].value().str};
    return std::apply([&](auto&... value) {
      if constexpr (std::is_default_constructible_v<T> && (requires(T& t) { t.*(f.at) = std::move(*value); } && ...)) {
        T made{};
        ((value ? void(made.*(f.at) = std::move(*value)) : void()), ...);
        return made;
      } else {
        // A constructor, or const fields: every value is needed, in the order of the fields.
        if (!(value && ...)) throw Unfit{std::string(Object<T>::name) + " needs all of its fields"};
        return T{std::move(*value)...};
      }
    }, values);
  }, Object<T>::fields);
}

/// Whether the kind of the value is the one T is made for.
template <class T> bool natural(const Js& v) {
  const std::string_view t = v.tag();
  if constexpr (Nothing<T>) return v.nothing();
  else if constexpr (std::is_same_v<T, bool>) return t == "bool";
  else if constexpr (Integer<T>) return t == "int";
  else if constexpr (std::is_floating_point_v<T>) return t == "float";
  else if constexpr (Text<T> || Enum<T> || std::is_same_v<T, char>) return t == "str";
  else if constexpr (Map<T> || Struct<T>) return t == "map";
  else if constexpr (Set<T>) return t == "set";
  else return t == "list" || t == "bytes";
}

template <class T, class... A> T read_variant(const Js& v, Types<A...>) {
  std::optional<T> made;
  // The object of a tagged union first goes to the struct that its tag names.
  const auto named = [&]<class X>() {
    if constexpr (!Struct<X>) return false;
    else {
      if (v.tag() != "map") return false;
      for (const Js& entry : v.value().items) if (entry.items[1].tag() == "str" && plain(entry.items[1].value().str) == plain(Object<X>::name)) return true;
      return false;
    }
  };
  const auto attempt = [&]<class X>() {
    if (made) return;
    try { made.emplace(read<X>(v)); } catch (const Unfit&) {}
  };
  ((named.template operator()<A>() ? attempt.template operator()<A>() : void()), ...);
  ((natural<A>(v) ? attempt.template operator()<A>() : void()), ...);
  (attempt.template operator()<A>(), ...);
  if (!made) unfit(v, name_of<T>());
  return std::move(*made);
}

/// A value of type T. What a view or a pointer refers to is never freed: a runner lives for seconds.
template <class T> T read(const Js& v) {
  const std::string_view t = v.tag();
  if constexpr (std::is_same_v<T, bool>) {
    if (t == "bool") return v.value().kind == Js::yes;
  } else if constexpr (std::is_same_v<T, char>) {
    if (t == "str" && v.value().str.size() == 1) return v.value().str[0];
  } else if constexpr (std::is_same_v<T, std::byte>) {
    return std::byte{read<std::uint8_t>(v)};
  } else if constexpr (Integer<T>) {
    const std::string text = whole(v);
    T n{};
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), n);
    if (!text.empty() && error == std::errc{} && end == text.data() + text.size()) return n;
  } else if constexpr (std::is_floating_point_v<T>) {
    if (const auto x = floating(v); x && (std::isnan(*x) || std::isinf(*x) || (std::abs(*x) <= std::numeric_limits<T>::max() && static_cast<double>(static_cast<T>(*x)) == *x))) return static_cast<T>(*x);
  } else if constexpr (Text<T>) {
    if (t == "str" || t == "decimal") {
      if constexpr (std::is_same_v<T, std::string>) return v.value().str;
      else if constexpr (std::is_same_v<T, std::string_view>) return *new std::string(v.value().str);
      else if (v.value().str.find('\0') == std::string::npos) return (new std::string(v.value().str))->c_str();
    } else if constexpr (std::is_same_v<T, const char*>) { if (v.nothing()) return nullptr; }
  } else if constexpr (Nothing<T>) {
    if constexpr (std::is_same_v<T, std::nullopt_t>) { if (v.nothing()) return std::nullopt; }
    else if (v.nothing()) return T{};
  } else if constexpr (Moment<T>) {
    using D = typename T::duration;
    using Milli = std::ratio<D::period::num * 1000, D::period::den>;
    if (t == "datetime") {
      const auto ms = static_cast<long double>(number(v.value()["ms"].str));
      const long double n = ms * Milli::den / Milli::num;
      if (std::abs(n) < static_cast<long double>(std::numeric_limits<std::int64_t>::max())) return T(D(static_cast<typename D::rep>(n)));
    }
  } else if constexpr (Enum<T>) {
    return read_enum<T>(v);
  } else if constexpr (Maybe<T>) {
    if (v.nothing()) return T{};
    if constexpr (is_optional<T>) return T(read<Held<T>>(v));
    else return T(new Held<T>(read<Held<T>>(v)));
  } else if constexpr (Variant<T>) {
    return read_variant<T>(v, decltype(alternatives(std::declval<const T&>())){});
  } else if constexpr (is_span<T>) {
    auto& kept = *new std::vector<typename T::value_type>(read<std::vector<typename T::value_type>>(v));
    if constexpr (T::extent == std::dynamic_extent) return T(kept);
    else if (kept.size() == T::extent) return T(kept.data(), T::extent);
  } else if constexpr (Map<T>) {
    if (t == "map") {
      T made;
      for (const Js& entry : v.value().items) made.emplace(read<typename T::key_type>(entry.items[0]), read<typename T::mapped_type>(entry.items[1]));
      return made;
    }
  } else if constexpr (Set<T>) {
    if (t == "set" || t == "list") {
      T made;
      for (const Js& x : v.value().items) made.insert(read<typename T::key_type>(x));
      return made;
    }
  } else if constexpr (List<T>) {
    using X = typename T::value_type;
    T made;
    if constexpr (Byte<X>) {
      if (t == "bytes") { for (const char c : bytes(v)) made.push_back(static_cast<X>(c)); return made; }
    }
    if constexpr (Tuple<X>) {
      // A dictionary whose order matters, written as a list of pairs.
      if constexpr (std::tuple_size_v<X> == 2) {
        if (t == "map") { for (const Js& e : v.value().items) made.push_back(X{read<std::tuple_element_t<0, X>>(e.items[0]), read<std::tuple_element_t<1, X>>(e.items[1])}); return made; }
      }
    }
    if (t == "list" || t == "set") { for (const Js& x : v.value().items) made.push_back(read<X>(x)); return made; }
  } else if constexpr (Tuple<T>) {
    constexpr std::size_t n = std::tuple_size_v<T>;
    if (t == "bytes") {
      if constexpr (requires(T a) { requires Byte<typename T::value_type>; a.data(); }) {
        const std::string all = bytes(v);
        T made{};
        if (all.size() == n) { for (std::size_t i = 0; i < n; i++) made[i] = static_cast<typename T::value_type>(all[i]); return made; }
      }
    } else if (t == "list" && v.value().items.size() == n) {
      return [&]<std::size_t... I>(std::index_sequence<I...>) { return T{read<std::tuple_element_t<I, T>>(v.value().items[I])...}; }(std::make_index_sequence<n>{});
    }
  } else if constexpr (Struct<T>) {
    return read_struct<T>(v);
  }
  unfit(v, name_of<T>());
}

// ---- Writing --------------------------------------------------------------------

template <class T> void write(const T& v, std::string& o);

/// The text of a text or enum value.
template <class T> std::optional<std::string> label(const T& v) {
  if constexpr (std::is_same_v<T, std::string> || std::is_same_v<T, std::string_view>) return std::string(v);
  else if constexpr (std::is_same_v<T, const char*>) return std::string(v == nullptr ? "" : v);
  else {
    if constexpr (Enum<T>) for (const auto& [value, name] : Names<T>::all) if (value == v) return name;
    return std::nullopt;
  }
}

/// `variant`: the struct is one of several in a std::variant, and its name says which.
template <class T> void write_struct(const T& v, std::string& o, bool variant = false) {
  // A struct with a field for its tag says so itself.
  const auto tag = [](const auto& field) { const auto text = label(field); return text && plain(*text) == plain(Object<T>::name); };
  if (std::apply([&](const auto&... f) { return (tag(v.*(f.at)) || ...); }, Object<T>::fields)) variant = false;
  o += R"({"t":"map","object":true,"v":[)";
  bool some = variant;
  if (variant) { o += R"([{"t":"str","v":""},)"; tagged("str", Object<T>::name, o, true); o += ']'; }
  std::apply([&](const auto&... f) { ((o += some ? ",[" : "[", some = true, tagged("str", f.name, o), o += ',', write<std::remove_cvref_t<decltype(v.*(f.at))>>(v.*(f.at), o), o += ']'), ...); }, Object<T>::fields);
  o += "]}";
}

template <class X, class T> void write_items(std::string_view tag, const T& v, std::string& o) {
  o.append(R"({"t":")").append(tag).append(R"(","v":[)");
  bool some = false;
  for (const auto& x : v) { if (some) o += ','; some = true; write<X>(x, o); }
  o += "]}";
}

template <class T> void write(const T& v, std::string& o) {
  if constexpr (std::is_same_v<T, bool>) o += v ? R"({"t":"bool","v":true})" : R"({"t":"bool","v":false})";
  else if constexpr (std::is_same_v<T, char>) tagged("str", std::string_view(&v, 1), o);
  else if constexpr (std::is_same_v<T, std::byte>) tagged("int", std::to_string(static_cast<int>(v)), o);
  else if constexpr (Integer<T>) {
    char text[48];
    tagged("int", std::string_view(text, std::to_chars(text, text + sizeof text, v).ptr - text), o);
  } else if constexpr (std::is_floating_point_v<T>) write_number(static_cast<double>(v), o);
  else if constexpr (std::is_same_v<T, const char*>) { if (v == nullptr) o += R"({"t":"null"})"; else tagged("str", v, o); }
  else if constexpr (Text<T>) tagged("str", v, o);
  else if constexpr (Nothing<T>) o += R"({"t":"null"})";
  else if constexpr (Moment<T>) {
    using P = typename T::duration::period;
    const long double ms = std::floor(static_cast<long double>(v.time_since_epoch().count()) * P::num * 1000 / P::den);
    o += R"({"t":"datetime","v":{"ms":")" + std::to_string(static_cast<long long>(ms)) + R"("}})";
  } else if constexpr (Enum<T>) {
    for (const auto& [value, name] : Names<T>::all) if (value == v) return tagged("str", name, o, true);
    tagged("int", std::to_string(static_cast<std::underlying_type_t<T>>(v)), o);
  } else if constexpr (Maybe<T>) { if (v) write<Held<T>>(*v, o); else o += R"({"t":"null"})"; }
  else if constexpr (Variant<T>) {
    [&]<class... A>(const std::variant<A...>& of) {
      std::visit([&]<class X>(const X& x) { if constexpr (Struct<X>) write_struct(x, o, true); else write<X>(x, o); }, of);
    }(v);
  } else if constexpr (Map<T>) {
    o += R"({"t":"map","v":[)";
    bool some = false;
    for (const auto& [key, x] : v) { o += some ? ",[" : "["; some = true; write<typename T::key_type>(key, o); o += ','; write<typename T::mapped_type>(x, o); o += ']'; }
    o += "]}";
  } else if constexpr (Set<T>) write_items<typename T::key_type>("set", v, o);
  else if constexpr (List<T> || is_span<T>) {
    if constexpr (Byte<typename T::value_type>) {
      std::string all;
      for (const auto x : v) all += static_cast<char>(x);
      write_bytes(reinterpret_cast<const unsigned char*>(all.data()), all.size(), o);
    } else write_items<typename T::value_type>("list", v, o);
  } else if constexpr (Tuple<T>) {
    if constexpr (requires { requires Byte<typename T::value_type>; v.data(); }) write_bytes(reinterpret_cast<const unsigned char*>(v.data()), v.size(), o);
    else {
      o += R"({"t":"list","v":[)";
      std::apply([&](const auto&... x) { bool some = false; ((o += some ? "," : "", some = true, write<std::remove_cvref_t<decltype(x)>>(x, o)), ...); }, v);
      o += "]}";
    }
  } else write_struct(v, o);
}

// ---- Calls ----------------------------------------------------------------------

inline std::string named(std::string s) { return s.empty() || s.ends_with("Error") || s.ends_with("Exception") ? s : s + "Error"; }

/// Name and message of the error a std::expected holds.
template <class E> std::string fault(const E& e) {
  if constexpr (std::is_base_of_v<std::exception, E>) return threw(class_name(typeid(e)), e.what());
  else if constexpr (Text<E>) return threw("Error", *label(e));
  else if constexpr (Enum<E>) return threw(named(label(e).value_or("")), label(e).value_or(""));
  else if constexpr (Struct<E>) {
    std::string name(Object<E>::name), message;
    const auto one = [&](std::string_view field, const auto& value) {
      const auto text = label(value);
      if (text && (field == "name" || field == "kind" || field == "code" || field == "type")) name = *text;
      if (text && (field == "message" || field == "msg" || field == "text" || field == "reason" || field == "detail")) message = *text;
    };
    std::apply([&](const auto&... f) { (one(f.name, e.*(f.at)), ...); }, Object<E>::fields);
    return threw(named(name), message);
  } else if constexpr (requires { label(std::get<0>(e)); label(std::get<1>(e)); }) return threw(label(std::get<0>(e)).value_or("Error"), label(std::get<1>(e)).value_or(""));
  else if constexpr (requires { std::string(e.message()); }) return threw("Error", e.message());
  else return threw("Error", "");
}

template <class R> constexpr std::string_view lacks_result() {
  if constexpr (std::is_void_v<R>) return {};
  else if constexpr (Expected<R>) return lacks_result<std::remove_cv_t<typename R::value_type>>();
  else return lacks<R>();
}
template <class R> std::string type_of_result() {
  if constexpr (std::is_void_v<R>) return R"({"t":"null"})";
  else if constexpr (Expected<R>) return type_of_result<std::remove_cv_t<typename R::value_type>>();
  else return type_of<R>();
}

template <class R> std::string gave(const R& r) {
  std::string o = R"("kind":"return","value":)";
  if constexpr (Expected<R>) {
    if (!r.has_value()) return fault(r.error());
    if constexpr (std::is_void_v<typename R::value_type>) o += R"({"t":"null"})";
    else write<std::remove_cv_t<typename R::value_type>>(*r, o);
  } else write<R>(r, o);
  return o;
}

/// The function can change this argument for its caller.
template <class A> inline constexpr bool changes = [] {
  using T = std::remove_reference_t<A>;
  if constexpr (std::is_lvalue_reference_v<A> && !std::is_const_v<T>) return true;
  else if constexpr (Pointer<std::remove_cv_t<T>>) return !std::is_const_v<std::remove_pointer_t<T>>;
  else if constexpr (is_span<std::remove_cv_t<T>>) return !std::is_const_v<typename T::element_type>;
  else return false;
}();

/// Calls `f` with the first `n` arguments; the others have defaults.
template <std::size_t Needed, std::size_t N, class R, class... A, class F, class Kept> R call_with(F& f, Kept& kept, std::size_t n) {
  if constexpr (N > Needed) if (n < N) return call_with<Needed, N - 1, R, A...>(f, kept, n);
  return [&]<std::size_t... I>(std::index_sequence<I...>) -> R { return f(static_cast<std::tuple_element_t<I, std::tuple<A...>>&&>(*std::get<I>(kept))...); }(std::make_index_sequence<N>{});
}

/// One public function. `Needed`: how many of its parameters have no default. `head`: the start of its `list` line.
template <std::size_t Needed, class R, class... A, class F> bool add(const char* symbol, const char* head, std::initializer_list<const char*> names, R (*)(A...), F f) {
  std::string line = head;
  const auto described = [&](auto describe) { try { line += describe(); } catch (const Endless&) { line += "null"; } };
  line += R"(,"params":[)";
  std::size_t at = 0;
  ([&] {
    using T = std::remove_cvref_t<A>;
    line += at > 0 ? R"(,{"name":)" : R"({"name":)";
    quote(names.begin()[at], line);
    line += R"(,"type":)";
    if constexpr (!lacks<T>().empty()) line += "null";
    else described([&] {
      std::vector<std::string> of;
      type_into<T>(of);
      if (at >= Needed) of.push_back(R"({"t":"undefined"})");
      return union_of(std::move(of));
    });
    if (changes<A>) line += R"(,"mutable":true)";
    if (at >= Needed && at + 1 < sizeof...(A) && !Maybe<T> && !Variant<T>) line += R"(,"leavesOutTo":)" + std::to_string(sizeof...(A) - 1);
    line += '}';
    at++;
  }(), ...);
  line += R"(],"returns":)";
  // A function in C returns new text as char*.
  using Result = std::conditional_t<std::is_same_v<std::remove_cvref_t<R>, char*>, const char*, std::remove_cvref_t<R>>;
  constexpr std::string_view missing = [] {
    std::string_view found = lacks_any(Types<std::remove_cvref_t<A>...>{}, Types<>{});
    return found.empty() ? lacks_result<Result>() : found;
  }();
  if constexpr (!missing.empty()) {
    line += R"(null,"error":)";
    quote("the type " + std::string(missing) + " has no value form REWA knows; use numbers, text, std::optional, std::vector, maps, sets, tuples, std::variant, or a struct or enum class of these", line);
    return enlist(symbol, line + "}", nullptr);
  } else {
    described([] { return type_of_result<Result>(); });
    return enlist(symbol, line + "}", [f, names = std::vector<std::string>(names.begin(), names.end())](std::vector<Js> args) mutable {
      constexpr std::size_t N = sizeof...(A);
      if (args.size() > N) throw Unfit{"the function takes " + std::to_string(N) + " arguments, not " + std::to_string(args.size())};
      while (args.size() < N) args.push_back(undefined());
      // A default stands for what is left out, and for null where the type has no null.
      constexpr std::array<bool, N> nullable{(Maybe<std::remove_cvref_t<A>> || Variant<std::remove_cvref_t<A>>)...};
      std::size_t n = N;
      while (n > Needed && (args[n - 1].tag() == "undefined" || (!nullable[n - 1] && args[n - 1].tag() == "null"))) n--;
      std::tuple<std::optional<std::remove_cvref_t<A>>...> kept;
      const auto each = [&](auto one) { [&]<std::size_t... I>(std::index_sequence<I...>) { (one.template operator()<I, std::tuple_element_t<I, std::tuple<A...>>>(), ...); }(std::make_index_sequence<N>{}); };
      each([&]<std::size_t I, class P>() {
        if (I >= n) return;
        try { std::get<I>(kept).emplace(read<std::remove_cvref_t<P>>(args[I])); } catch (const Unfit& e) { throw Unfit{"parameter " + names[I] + ": " + e.why}; }
      });
      Ran ran;
      ran.outcome = outcome([&]() -> std::string {
        if constexpr (std::is_void_v<R>) {
          call_with<Needed, N, R, A...>(f, kept, n);
          return R"("kind":"return","value":{"t":"null"})";
        } else {
          R r = call_with<Needed, N, R, A...>(f, kept, n);
          return gave<Result>(r);
        }
      });
      each([&]<std::size_t I, class P>() {
        if constexpr (changes<P>) if (I < n) { std::string o; write<std::remove_cvref_t<P>>(*std::get<I>(kept), o); ran.changed.emplace_back(I, std::move(o)); }
      });
      return ran;
    });
  }
}

}  // namespace rewa
