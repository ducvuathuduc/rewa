// REWA runner for Dart: lists the public functions of a program and calls them
// on Case lines. The protocol is described in src/adapters/lang/kit.ts and
// src/engine/harness-protocol.ts.
//
//   dart main.dill list|run|records
//
// main.dart is written by the kit: it imports this file and every library of the
// program, and calls `run`. Callable: top-level functions, static methods, and
// methods of a class that is made without arguments. Mirrors find them. They do
// not tell `double` from `double?` and know nothing about a record, so types are
// read from the text of a function's runtime type.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:mirrors';
import 'dart:typed_data';

/// A value or function REWA cannot use, with the reason.
class Cannot implements Exception {
  Cannot(this.message);
  final String message;
}

const stdoutCap = 1048576;
const nothing = {'t': 'null'};
const anything = {
  't': 'union',
  'of': [
    nothing,
    {'t': 'bool'},
    {'t': 'int'},
    {'t': 'float'},
    {'t': 'str'},
  ],
};

// ---- Types ------------------------------------------------------------------

/// `name` is `(` for a record and `=>` for a function; `named` holds the named fields.
class Type_ {
  Type_(this.name, [this.args = const [], this.named = const {}]);
  final String name;
  final List<Type_> args;
  final Map<String, Type_> named;
  bool nullable = false;
}

/// Reads the text of a type: `Map<String, List<double?>>`, `(int, {String name})`, `(int, [double?]) => void`.
class TypeText {
  TypeText(this.text);
  final String text;
  int at = 0;
  final variables = <String>{};

  bool eat(String s) {
    if (!text.startsWith(s, at)) return false;
    at += s.length;
    return true;
  }

  String word() {
    final m = RegExp(r'[\w$]+').matchAsPrefix(text, at) ?? (throw Cannot('a type REWA cannot read: $text'));
    at = m.end;
    return m[0]!;
  }

  Type_ type() {
    final t = _plain();
    while (eat('?')) t.nullable = true;
    return t;
  }

  Type_ _plain() {
    if (eat('<')) {
      // The type parameters of a generic function stand for any type.
      do {
        variables.add(word());
        if (eat(' extends ')) type();
      } while (eat(', '));
      eat('>');
    }
    if (eat('(')) {
      final args = <Type_>[];
      final named = <String, Type_>{};
      var close = ')';
      while (!eat(')')) {
        if (eat('{')) close = '}';
        eat('[');
        eat('required ');
        final t = type();
        if (close == '}') {
          eat(' ');
          named[word()] = t;
        } else {
          args.add(t);
        }
        eat(']');
        eat('}');
        eat(', ');
      }
      if (eat(' => ')) return Type_('=>', [...args, type()], named);
      return args.length == 1 && named.isEmpty && args[0].name == '=>' ? args[0] : Type_('(', args, named);
    }
    final name = word();
    final args = <Type_>[];
    if (eat('<')) {
      while (!eat('>')) {
        args.add(type());
        eat(', ');
      }
    }
    return Type_(variables.contains(name) ? 'dynamic' : name, args);
  }
}

Type_ readType(String text) => TypeText(text).type();

/// The classes of the program by name.
final classes = <String, ClassMirror>{};

String nameOf(Symbol s) => MirrorSystem.getName(s);

/// The public fields an object of a class holds, those of its parents first.
Map<String, Type_> fieldsOf(ClassMirror c) => {
  if (c.superclass != null && classes.containsValue(c.superclass)) ...fieldsOf(c.superclass!),
  for (final f in inOrder(c.declarations.values.whereType<VariableMirror>()))
    if (!f.isStatic && !f.isPrivate) nameOf(f.simpleName): readType('${f.type.hasReflectedType ? f.type.reflectedType : 'dynamic'}')..nullable |= writtenNullable(f),
};

/// Whether the source declares a field with a `?`, which mirrors leave out.
bool writtenNullable(VariableMirror f) {
  final l = f.location;
  if (l == null) return false;
  final (before, _) = sourceAt(l);
  final declaration = before.substring(before.lastIndexOf(RegExp('[;{}]')) + 1);
  return RegExp(r'\?\s*(?:\w+\s*(?:=[^,]*)?,\s*)*$').hasMatch(declaration);
}

/// The source of a file up to the place where something is declared, and from there on.
(String, String) sourceAt(SourceLocation l) {
  final lines = sources[l.sourceUri] ??= File(rootOf[l.sourceUri.toString()] ?? l.sourceUri.toFilePath()).readAsLinesSync();
  final line = lines[l.line - 1];
  return ([...lines.take(l.line - 1), line.substring(0, l.column - 1)].join('\n'), [line.substring(l.column - 1), ...lines.skip(l.line)].join('\n'));
}

final sources = <Uri, List<String>>{};

/// Library address -> path of its file.
final rootOf = <String, String>{};

Iterable<T> inOrder<T extends DeclarationMirror>(Iterable<T> all) {
  int place(T d) => (d.location?.line ?? 0) * 10000 + (d.location?.column ?? 0);
  return all.toList()..sort((a, b) => place(a) - place(b));
}

Map<String, Object?> either(Iterable<Map<String, Object?>> of) {
  final once = {for (final m in of) jsonEncode(m): m}.values.toList();
  return once.length == 1 ? once[0] : {'t': 'union', 'of': once};
}

/// The CanonicalType of a type (src/engine/types.ts); `around` holds the classes it is part of.
Map<String, Object?> shape(Type_ t, [List<String> around = const []]) {
  if (around.contains(t.name)) throw Cannot('${t.name} contains itself');
  Map<String, Object?> of(Type_ x) => shape(x, classes.containsKey(t.name) && !t.nullable ? [...around, t.name] : around);
  Type_ arg(int i) => i < t.args.length ? t.args[i] : Type_('dynamic');
  if (t.nullable && t.name != 'dynamic' && t.name != 'Object') return either([of(Type_(t.name, t.args, t.named)), nothing]);
  switch (t.name) {
    case 'dynamic' || 'Object' || 'Comparable':
      return anything;
    case 'void' || 'Null' || 'Never':
      return nothing;
    case 'bool':
      return {'t': 'bool'};
    case 'int':
      return {
        't': 'int',
        'range': {'min': '-9223372036854775808', 'max': '9223372036854775807'},
      };
    case 'BigInt':
      return {'t': 'int'};
    case 'double' || 'num':
      return {'t': 'float'};
    case 'String' || 'Pattern':
      return {'t': 'str'};
    case 'DateTime':
      return {'t': 'datetime'};
    case 'Uint8List':
      return {'t': 'bytes'};
    case 'List' || 'Iterable':
      return {'t': 'list', 'of': of(arg(0))};
    case 'Set':
      return {'t': 'set', 'of': of(arg(0))};
    case 'Map':
      return {'t': 'map', 'key': of(arg(0)), 'value': of(arg(1))};
    case 'Future' || 'FutureOr':
      return of(arg(0));
    case '=>' || 'Function':
      throw Cannot('a function has no value form');
    case '(' when t.named.isEmpty:
      final items = t.args.map(of).toList();
      return {'t': 'list', 'of': items.isEmpty ? nothing : either(items), 'items': items};
  }
  final c = classes[t.name];
  if (c != null && c.isEnum) {
    return {
      't': 'str',
      'values': [for (final Enum e in c.getField(#values).reflectee as List) e.name],
    };
  }
  final fields = t.name == '(' ? {for (final (i, a) in t.args.indexed) '\$${i + 1}': a, ...t.named} : (c == null ? const <String, Type_>{} : fieldsOf(c));
  if (fields.isEmpty) throw Cannot('${t.name} has no public fields');
  final types = fields.map((name, type) => MapEntry(name, of(type)));
  return {
    't': 'map',
    'key': {'t': 'str'},
    'value': either(types.values),
    'object': true,
    'fields': [for (final e in types.entries) {'name': e.key, 'type': e.value}],
  };
}

/// Whether a type leaves its members to the caller.
bool open(Type_ t) => t.name == 'dynamic' || t.name == 'Object' || (t.name != '=>' && t.name != '(' && t.args.any(open));

// ---- Values -----------------------------------------------------------------

/// Makes a record of a shape such as `1|name` from its fields in order.
Map<String, Function> records = const {};
String recordKey(Type_ t) => '${t.args.length}|${t.named.keys.join(',')}';

String same(String s) => s.replaceAll(RegExp('[_-]'), '').toLowerCase();

double number(String v) => switch (v) { 'nan' => double.nan, 'inf' => double.infinity, '-inf' => double.negativeInfinity, _ => double.parse(v) };

/// The class List<double>, Set<String> or Map<String, int> of a parameter, or one made for the types.
ClassMirror collection(Type raw, Type_ t, TypeMirror? m, int count) {
  if (m is ClassMirror && m.originalDeclaration == reflectClass(raw)) return m;
  return reflectType(raw, [for (var i = 0; i < count; i++) i < t.args.length ? typeOf(t.args[i]) : dynamic]) as ClassMirror;
}

Type _of<T>() => T;
final Map<String, Type> _nullables = {'Object': _of<Object?>(), 'String': _of<String?>(), 'double': _of<double?>(), 'int': _of<int?>(), 'num': _of<num?>(), 'bool': _of<bool?>()};

Type typeOf(Type_ t) {
  if (t.nullable && t.name != 'dynamic') return _nullables[t.name] ?? (throw Cannot('a list of ${t.name}? inside another value'));
  Type of(Type raw) => reflectType(raw, [for (final a in t.args) typeOf(a)]).reflectedType;
  return switch (t.name) {
    'String' => String,
    'double' => double,
    'int' => int,
    'num' => num,
    'bool' => bool,
    'BigInt' => BigInt,
    'DateTime' => DateTime,
    'Uint8List' => Uint8List,
    'Object' => Object,
    'List' => of(List),
    'Set' => of(Set),
    'Map' => of(Map),
    _ => classes[t.name]?.reflectedType ?? dynamic,
  };
}

Object? decode(Map w, Type_ t, [TypeMirror? m]) {
  final v = w['v'];
  final any = t.name == 'dynamic' || t.name == 'Object' || t.name == 'Comparable';
  Type_ arg(int i) => i < t.args.length ? t.args[i] : Type_('dynamic');
  TypeMirror? member(int i) => m != null && i < m.typeArguments.length ? m.typeArguments[i] : null;
  switch (w['t']) {
    case 'null' || 'undefined':
      if (t.nullable || t.name == 'dynamic' || t.name == 'Null') return null;
      throw Cannot('null does not fit ${t.name}');
    case 'bool' when any || t.name == 'bool':
      return v;
    case 'int' || 'float':
      final whole = w['t'] == 'int' ? BigInt.parse(v) : null;
      final n = whole?.toDouble() ?? number(v);
      if (t.name == 'double') return n;
      if (t.name == 'BigInt' && (whole != null || n == n.truncateToDouble())) return whole ?? BigInt.from(n);
      if (any || t.name == 'num' || t.name == 'int') {
        // A number without a declared type is an int when it is whole, as Dart code would write it.
        if (whole != null && whole.isValidInt) return whole.toInt();
        if (whole == null && n.abs() < 9007199254740992 && n == n.truncateToDouble() && !(n == 0 && n.isNegative)) return n.toInt();
        if (t.name != 'int') return n;
      }
      throw Cannot('the number $v does not fit ${t.name}');
    case 'str' when any || t.name == 'String' || t.name == 'Pattern':
      return v;
    case 'str' when classes[t.name]?.isEnum ?? false:
      return (classes[t.name]!.getField(#values).reflectee as List).firstWhere((e) => same((e as Enum).name) == same(v), orElse: () => throw Cannot('$v names no value of ${t.name}'));
    case 'decimal' when any || t.name == 'String' || t.name == 'Pattern':
      return v;
    case 'bytes' when any || t.name == 'Uint8List' || t.name == 'List':
      return base64Decode(v);
    case 'datetime' when any || t.name == 'DateTime':
      return DateTime.fromMillisecondsSinceEpoch(int.parse(v['ms']), isUtc: true);
    case 'list' when t.name == '(' && t.named.isEmpty && (v as List).length == t.args.length:
      return record(t, [for (final (i, x) in v.indexed) decode(x, t.args[i])]);
    case 'list' when t.name == 'Uint8List':
      return Uint8List.fromList([for (final x in v) decode(x, Type_('int')) as int]);
    case 'list' || 'set' when any || t.name == 'List' || t.name == 'Iterable' || t.name == 'Set':
      final set = t.name == 'Set' || any && w['t'] == 'set';
      return collection(set ? Set : List, t, m, 1).newInstance(#from, [[for (final x in v) decode(x, arg(0), member(0))]]).reflectee;
    case 'map' when any || t.name == 'Map':
      final pairs = {for (final e in v) decode(e[0], arg(0), member(0)): decode(e[1], arg(1), member(1))};
      return collection(Map, t, m, 2).newInstance(#from, [pairs]).reflectee;
    case 'map' when t.name == '(' || classes.containsKey(t.name):
      return object(t, {for (final e in v) e[0]['v'] as String: e[1] as Map});
  }
  throw Cannot('a value of kind ${w['t']} does not fit ${t.name == '(' ? 'a record' : t.name}');
}

Object? record(Type_ t, List<Object?> values) => (records[recordKey(t)] ?? (throw Cannot('a record of the shape ${recordKey(t)}')))(values);

/// An object of a class, or a record with named fields, from the properties by name.
Object? object(Type_ t, Map<String, Map> given) {
  final c = classes[t.name];
  final fields = c == null ? {for (final (i, a) in t.args.indexed) '\$${i + 1}': a, ...t.named} : fieldsOf(c);
  final values = <String, Object?>{};
  for (final e in given.entries) {
    final name = fields.keys.firstWhere((f) => same(f) == same(e.key), orElse: () => throw Cannot('${c == null ? 'the record' : t.name} has no field for the property ${e.key}'));
    values[name] = decode(e.value, fields[name]!);
  }
  Object? value(String name) => values.containsKey(name) || (fields[name]?.nullable ?? false) ? values.remove(name) : throw Cannot('no property for the field $name of ${c == null ? 'the record' : t.name}');
  if (c == null) return record(t, fields.keys.map(value).toList());
  final made = maker(c) ?? (throw Cannot('${t.name} has no constructor without a name'));
  final positional = <Object?>[];
  final named = <Symbol, Object?>{};
  for (final p in made.parameters) {
    final name = nameOf(p.simpleName);
    if (p.isOptional && p.hasDefaultValue && !values.containsKey(name)) {
      if (!p.isNamed) positional.add(p.defaultValue!.reflectee);
    } else if (!fields.containsKey(name)) {
      throw Cannot('the constructor of ${t.name} takes $name, which is no field');
    } else {
      p.isNamed ? named[p.simpleName] = value(name) : positional.add(value(name));
    }
  }
  final o = c.newInstance(const Symbol(''), positional, named);
  for (final e in values.entries.toList()) o.setField(Symbol(e.key), e.value);
  return o.reflectee;
}

MethodMirror? maker(ClassMirror c) => c.declarations.values.whereType<MethodMirror>().where((m) => m.isConstructor && m.constructorName == const Symbol('')).firstOrNull;

Object encode(Object? v, [int depth = 1]) {
  if (depth > 64) throw Cannot('the result nests deeper than 64 levels');
  Object of(Object? x) => encode(x, depth + 1);
  switch (v) {
    case null:
      return nothing;
    case bool():
      return {'t': 'bool', 'v': v};
    case int() || BigInt():
      return {'t': 'int', 'v': '$v'};
    case double():
      return {'t': 'float', 'v': v.isNaN ? 'nan' : (v.isInfinite ? (v < 0 ? '-inf' : 'inf') : '$v')};
    case String():
      return {'t': 'str', 'v': v};
    case DateTime():
      return {
        't': 'datetime',
        'v': {'ms': '${v.millisecondsSinceEpoch}'},
      };
    case Uint8List():
      return {'t': 'bytes', 'v': base64Encode(v)};
    case Enum():
      return {'t': 'str', 'v': v.name, 'name': true};
    case Set():
      return {'t': 'set', 'v': v.map(of).toList()};
    case Iterable():
      return {'t': 'list', 'v': v.map(of).toList()};
    case Map():
      return {
        't': 'map',
        'v': [for (final e in v.entries) [of(e.key), of(e.value)]],
      };
    case Function():
      throw Cannot('a function has no value form');
  }
  final me = reflect(v);
  Iterable<String> names;
  if (v is Record) {
    final t = readType('${v.runtimeType}');
    final positional = [for (var i = 1; i <= t.args.length; i++) '\$$i'];
    if (t.named.isEmpty) return {'t': 'list', 'v': [for (final n in positional) of(me.getField(Symbol(n)).reflectee)]};
    names = [...positional, ...t.named.keys];
  } else {
    names = fieldsOf(me.type).keys;
    if (names.isEmpty) throw Cannot('a result of type ${v.runtimeType} has no value form; return a class with public fields or a record');
  }
  return {
    't': 'map',
    'v': [for (final n in names) [of(n), of(me.getField(Symbol(n)).reflectee)]],
    'object': true,
  };
}

// ---- Program ----------------------------------------------------------------

class Fn {
  Fn(this.owner, this.name, this.file, this.method, this.home);
  final String owner, name, file;
  final MethodMirror method;

  /// The library, class or new object the function is called on.
  final ObjectMirror Function() home;
  String symbol = '';
  bool get inExtension => method.owner is LibraryMirror && owner != '';
  late final Type_ type = inExtension ? throw Cannot('REWA cannot call a method of an extension; a function around it can be checked') : readType('${(home().getField(method.simpleName) as ClosureMirror).reflectee.runtimeType}');
  late final List<Type_> params = [
    for (final (i, p) in method.parameters.indexed) declared(p, p.isNamed ? type.named[nameOf(p.simpleName)]! : type.args[i]),
  ];

  /// Whether the class of a method has type parameters. They are dynamic here.
  late final bool generic = method.owner is ClassMirror && (method.owner as ClassMirror).typeVariables.isNotEmpty;

  /// A parameter runs as Object? when its class, or a class above it, gives its type through a type
  /// parameter: `Map<K, V>? m`, or `String s` for `E s`. The mirror still has the written class.
  Type_ declared(ParameterMirror p, Type_ t) {
    if (t.name != 'Object' || p.type is! ClassMirror || p.type.simpleName == #Object) return t;
    Type_ of(TypeMirror m) => Type_(m is ClassMirror ? nameOf(m.simpleName) : 'dynamic', [for (final a in m.typeArguments) of(a)]);
    return of(p.type)..nullable = RegExp('(\\?)?\\s+${nameOf(p.simpleName)}\\b').firstMatch(sourceAt(method.location!).$2)?[1] != null;
  }
}

List<Fn> functions(Map<String, String> files) {
  final libraries = currentMirrorSystem().libraries;
  final found = [for (final e in files.entries) (e.value, libraries.entries.firstWhere((l) => '${l.key}'.toLowerCase() == e.key.toLowerCase()).value)];
  for (final (_, l) in found) {
    for (final c in l.declarations.values.whereType<ClassMirror>()) classes[nameOf(c.simpleName)] = c;
  }
  final out = <Fn>[];
  for (final (file, l) in found) {
    for (final d in inOrder(l.declarations.values)) {
      if (d.isPrivate) continue;
      if (d is MethodMirror && d.isRegularMethod && d.simpleName != #main) {
        // A method of an extension is a function called Extension.method.
        final parts = nameOf(d.simpleName).split(RegExp('[.|]'));
        out.add(Fn(parts.length > 1 ? parts.first : '', parts.last, file, d, () => l));
      }
      if (d is! ClassMirror || d.isSubtypeOf(reflectType(Error)) || d.isSubtypeOf(reflectType(Exception))) continue;
      final made = maker(d);
      final makes = !d.isAbstract && !d.isEnum && (made?.parameters.every((p) => p.isOptional) ?? false);
      for (final m in inOrder(d.declarations.values.whereType<MethodMirror>())) {
        if (m.isPrivate || !m.isRegularMethod || m.isAbstract || m.isOperator || nameOf(m.simpleName) == 'toString') continue;
        if (m.isStatic) out.add(Fn(nameOf(d.simpleName), nameOf(m.simpleName), file, m, () => d));
        if (!m.isStatic && makes) out.add(Fn(nameOf(d.simpleName), nameOf(m.simpleName), file, m, () => d.newInstance(const Symbol(''), const [])));
      }
    }
  }
  final known = <String>{};
  for (final f in out) {
    f.symbol = f.owner == '' ? f.name : '${f.owner}.${f.name}';
    // Two files may each have a function of this name.
    if (!known.add(f.symbol)) known.add(f.symbol = '${f.file.split('/').last.replaceFirst('.dart', '')}.${f.symbol}');
  }
  return out;
}

Map<String, Object?> describe(Fn f) {
  String? error;
  Map<String, Object?>? read(String what, Type_ Function() type) {
    try {
      return shape(type());
    } on Cannot catch (e) {
      error ??= '$what: ${e.message}';
      return null;
    }
  }

  final params = <Map<String, Object?>>[];
  for (final (i, p) in f.method.parameters.indexed) {
    final name = nameOf(p.simpleName);
    final type = read('parameter $name', () => f.params[i]);
    params.add({
      'name': name,
      // A parameter with a default may be left out.
      'type': type != null && p.isOptional && p.hasDefaultValue ? either([type, nothing]) : type,
      if (type != null && RegExp('"t":"(list|set|map)"').hasMatch(jsonEncode(type))) 'mutable': true,
      if (type != null && open(f.params[i])) 'loose': true,
    });
  }
  final returns = read('result', () => f.type.args.last);
  return {'owner': f.owner, 'name': f.name, 'symbol': f.symbol, 'file': f.file, 'params': params, 'returns': returns, if (error != null) 'error': error};
}

/// The shapes of the records in parameters, which only compiled code can make.
Set<String> shapesIn(Iterable<Type_> types) {
  final out = <String>{};
  final seen = <String>{};
  void look(Type_ t) {
    if (t.name == '(') out.add(recordKey(t));
    [...t.args, ...t.named.values].forEach(look);
    final c = classes[t.name];
    if (c != null && !c.isEnum && seen.add(t.name)) fieldsOf(c).values.forEach(look);
  }

  types.forEach(look);
  return out;
}

/// Text the program writes to `stdout` itself, next to what it prints.
class Written implements Stdout {
  final text = StringBuffer();
  @override
  void write(Object? object) => text.write(object);
  @override
  void writeln([Object? object = '']) => text.writeln(object);
  @override
  void writeAll(Iterable<dynamic> objects, [String separator = '']) => text.writeAll(objects, separator);
  @override
  void writeCharCode(int charCode) => text.writeCharCode(charCode);
  @override
  void add(List<int> data) => text.write(utf8.decode(data, allowMalformed: true));
  @override
  Future<void> flush() async {}
  @override
  bool get hasTerminal => false;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// The classes an error extends or implements, and whether the program declares it itself.
Map<String, Object?> family(Object e) {
  final type = reflect(e).type;
  final bases = <String>{};
  for (ClassMirror? c = type; c != null && c.superclass != null; c = c.superclass) {
    if (c != type) bases.add(MirrorSystem.getName(c.simpleName));
    bases.addAll(c.superinterfaces.map((i) => MirrorSystem.getName(i.simpleName)));
  }
  final home = type.owner;
  return {
    'bases': [...bases],
    if (home is LibraryMirror && home.uri.scheme != 'dart') 'own': true,
  };
}

Map<String, Object?> thrown(Object e) {
  String? message;
  try {
    message = (e as dynamic).message as String?;
  } catch (_) {
    // Not every class has one.
  }
  final kind = e is Error || e is Exception ? '${e.runtimeType}'.replaceFirst('_', '') : 'Exception';
  return {'kind': kind, 'message': message ?? '$e', ...family(e)};
}

Future<Map<String, Object?>> call(Fn f, Map line) async {
  final given = line['args'] as List;
  final args = <Object?>[];
  final positional = <Object?>[];
  final named = <Symbol, Object?>{};
  try {
    if (given.length > f.params.length) throw Cannot('${f.symbol} takes ${f.params.length} arguments, not ${given.length}');
    for (final (i, p) in f.method.parameters.indexed) {
      final w = i < given.length ? given[i] as Map : const {'t': 'undefined'};
      final leftOut = w['t'] == 'undefined' || w['t'] == 'null' && !f.params[i].nullable;
      final value = leftOut && p.isOptional && p.hasDefaultValue ? p.defaultValue!.reflectee : decode(w, f.params[i], f.generic ? null : p.type);
      args.add(value);
      p.isNamed ? named[p.simpleName] = value : positional.add(value);
    }
  } on Cannot catch (e) {
    return {'v': 1, 'kind': 'unbuildable', 'reason': e.message};
  }
  // What the port writes for each argument before the call, to know one it leaves alone.
  final before = {for (final p in line['mutable']) p['position']: jsonEncode(encode(args[p['position']]))};
  final written = Written();
  Map<String, Object?> outcome;
  try {
    final value = await IOOverrides.runZoned(
      () => runZoned(() async {
        final r = f.home().invoke(f.method.simpleName, positional, named).reflectee;
        final done = r is Future ? await r : r;
        // A lazy Iterable runs here.
        return encode(done);
      }, zoneSpecification: ZoneSpecification(print: (self, parent, zone, text) => written.writeln(text))),
      stdout: () => written,
    );
    outcome = {'kind': 'return', 'value': value};
  } on Cannot {
    rethrow;
  } catch (e) {
    outcome = {'kind': 'throw', 'error': thrown(e)};
  }
  final text = '${written.text}';
  final over = utf8.encode(text).length > stdoutCap;
  return {
    'v': 1,
    ...outcome,
    'stdout': over ? '' : text,
    'mutated': [
      for (final p in line['mutable'])
        for (final now in [encode(args[p['position']])])
          {'position': p['position'], 'value': now, if (jsonEncode(now) == before[p['position']]) 'same': true}
    ],
    if (over) 'stdoutOverflow': true,
  };
}

/// `files`: the address of every library -> its file. `paths`: the same, on disk.
Future<void> run(List<String> args, Map<String, String> files, Map<String, String> paths, Map<String, Function> shapes) async {
  records = shapes;
  rootOf.addAll(paths);
  try {
    final found = functions(files);
    if (args[0] == 'list') {
      for (final f in found) stdout.writeln(jsonEncode(describe(f)));
    } else if (args[0] == 'records') {
      final readable = found.expand((f) {
        try {
          return f.params;
        } on Cannot {
          return const <Type_>[];
        }
      });
      stdout.writeln(jsonEncode(shapesIn(readable).toList()));
    } else {
      final by = {for (final f in found) f.symbol: f};
      await for (final l in stdin.transform(utf8.decoder).transform(const LineSplitter())) {
        if (l.trim().isEmpty) continue;
        final line = jsonDecode(l) as Map;
        final symbol = line['unit']['symbol'];
        stdout.writeln(jsonEncode(await call(by[symbol] ?? (throw Cannot('no function $symbol')), line)));
      }
    }
    await stdout.flush();
  } catch (e, trace) {
    stderr.writeln(e is Cannot ? e.message : '$e\n${'$trace'.split('\n').take(4).join('\n')}');
    exit(2);
  }
  // Timers and isolates of the program must not run after the last result.
  exit(0);
}
