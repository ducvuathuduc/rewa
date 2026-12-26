import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The sample library in Java; see tests/fixtures/kits/typescript/src/sample.ts. */
public final class Sample {
  private static final Pattern RANGE = Pattern.compile("([0-9]{1,9})-([0-9]{1,9})");

  private Sample() {}

  public record Line(String name, double quantity, double price) {}

  public record Range(long start, long end) {}

  public static class RangeError extends RuntimeException {
    public RangeError(String message) {
      super(message);
    }
  }

  public static String slug(String title, Double max) {
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < title.length(); i++) {
      char c = title.charAt(i);
      if (c >= 'A' && c <= 'Z') c = (char) (c + 32);
      if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) out.append(c);
      else if (out.length() > 0 && out.charAt(out.length() - 1) != '-') out.append('-');
    }
    if (max != null && out.length() > max) out.setLength((int) Math.max(0, Math.floor(max)));
    if (out.length() > 0 && out.charAt(out.length() - 1) == '-') out.setLength(out.length() - 1);
    return out.toString();
  }

  public static Double median(List<Double> values) {
    List<Double> sorted = new ArrayList<>(values.stream().filter(Double::isFinite).toList());
    // Not Double.compare: it orders -0.0 before 0.0.
    sorted.sort((a, b) -> a < b ? -1 : a > b ? 1 : 0);
    if (sorted.isEmpty()) return null;
    int mid = sorted.size() / 2;
    return sorted.size() % 2 == 1 ? sorted.get(mid) : (sorted.get(mid - 1) + sorted.get(mid)) / 2;
  }

  public static Map<String, Integer> wordCount(String text) {
    Map<String, Integer> counts = new LinkedHashMap<>();
    for (String word : text.split(" ")) if (!word.isEmpty()) counts.merge(word, 1, Integer::sum);
    return counts;
  }

  public static Range parseRange(String spec) {
    Matcher m = RANGE.matcher(spec);
    if (!m.matches()) throw new IllegalArgumentException("invalid range: " + spec);
    long start = Long.parseLong(m.group(1));
    long end = Long.parseLong(m.group(2));
    if (start > end) throw new RangeError("range ends before it starts: " + start + " > " + end);
    return new Range(start, end);
  }

  public static double total(List<Line> lines, Double discount) {
    double sum = 0;
    for (Line line : lines) sum += line.quantity() * line.price();
    return sum - sum * (discount == null ? 0 : discount);
  }

  public static List<List<String>> chunk(List<String> items, double size) {
    if (!(size >= 1)) throw new RangeError("size must be at least 1");
    double step = Math.floor(size);
    List<List<String>> out = new ArrayList<>();
    for (double i = 0; i < items.size(); i += step) out.add(items.subList((int) i, (int) Math.min(items.size(), i + step)));
    return out;
  }

  public static void rotate(List<Double> items) {
    if (!items.isEmpty()) items.add(items.remove(0));
  }

  public static String initials(String name) {
    if (name == null) return null;
    StringBuilder out = new StringBuilder();
    for (String word : name.split(" ")) if (!word.isEmpty()) out.appendCodePoint(word.codePointAt(0));
    return out.toString();
  }

  public static long digitSum(long n) {
    long sum = 0;
    for (char c : Long.toString(n).toCharArray()) if (c != '-') sum += c - '0';
    return sum;
  }
}
