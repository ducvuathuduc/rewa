import 'package:sample/sample.dart';
import 'package:test/test.dart';

void main() {
  test('sample', () {
    expect(slug('Hello, World!'), 'hello-world');
    expect(slug('Port to Any Language', 9), 'port-to-a');
    expect(median([3, 1, 2]), 2);
    expect(median([4, 1, 3, 2]), 2.5);
    expect(wordCount('to be or not to be'), {'to': 2, 'be': 2, 'or': 1, 'not': 1});
    expect(parseRange('10-20').end, 20);
    expect(() => parseRange('20-10'), throwsRangeError);
    expect(() => parseRange('ten'), throwsFormatException);
    expect(total([Line(name: 'pen', quantity: 2, price: 1.5)], discount: 0.1), 2.7);
    expect(chunk(['a', 'b', 'c'], 2), [['a', 'b'], ['c']]);
    expect(initials('Ada Lovelace'), 'AL');
    expect(digitSum(-1234), 10);
  });
}
