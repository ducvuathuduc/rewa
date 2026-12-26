/// The sample library in Dart; see tests/fixtures/kits/typescript/src/sample.ts.
library;

import 'dart:math';

class Line {
  final String name;
  final double quantity;
  final double price;
  const Line({required this.name, required this.quantity, required this.price});
}

class Range {
  final int start;
  final int end;
  const Range(this.start, this.end);
}

String slug(String title, [double? max]) {
  final out = StringBuffer();
  var dash = true;
  for (var c in title.runes) {
    if (c >= 0x41 && c <= 0x5a) c += 32;
    if (c >= 0x61 && c <= 0x7a || c >= 0x30 && c <= 0x39) {
      out.writeCharCode(c);
      dash = false;
    } else if (!dash) {
      out.write('-');
      dash = true;
    }
  }
  var text = out.toString();
  if (max != null && text.length > max) text = text.substring(0, max > 0 ? max.floor() : 0);
  return text.endsWith('-') ? text.substring(0, text.length - 1) : text;
}

double? median(List<double> values) {
  // sort() is not stable, so equal values (0.0 and -0.0) keep their order by index.
  final sorted = values.where((v) => v.isFinite).indexed.toList()
    ..sort((a, b) => a.$2 < b.$2 ? -1 : (a.$2 > b.$2 ? 1 : a.$1 - b.$1));
  if (sorted.isEmpty) return null;
  final mid = sorted.length ~/ 2;
  return sorted.length.isOdd ? sorted[mid].$2 : (sorted[mid - 1].$2 + sorted[mid].$2) / 2;
}

Map<String, int> wordCount(String text) {
  final counts = <String, int>{};
  for (final word in text.split(' ')) {
    if (word.isNotEmpty) counts[word] = (counts[word] ?? 0) + 1;
  }
  return counts;
}

Range parseRange(String spec) {
  final m = RegExp(r'^([0-9]{1,9})-([0-9]{1,9})$').firstMatch(spec);
  if (m == null) throw FormatException('invalid range: $spec');
  final start = int.parse(m[1]!);
  final end = int.parse(m[2]!);
  if (start > end) throw RangeError('range ends before it starts: $start > $end');
  return Range(start, end);
}

double total(List<Line> lines, {double discount = 0}) {
  final sum = lines.fold(0.0, (sum, line) => sum + line.quantity * line.price);
  return sum - sum * discount;
}

List<List<String>> chunk(List<String> items, double size) {
  if (!(size >= 1)) throw RangeError('size must be at least 1');
  final step = min(size, items.length + 1).floor();
  return [for (var i = 0; i < items.length; i += step) items.sublist(i, min(i + step, items.length))];
}

void rotate(List<double> items) {
  if (items.isNotEmpty) items.add(items.removeAt(0));
}

String? initials(String? name) => name?.split(' ').where((w) => w.isNotEmpty).map((w) => String.fromCharCode(w.runes.first)).join();

int digitSum(int n) => n.toString().replaceFirst('-', '').codeUnits.fold(0, (sum, c) => sum + c - 0x30);
