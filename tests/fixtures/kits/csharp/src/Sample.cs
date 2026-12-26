using System.Text;
using System.Text.RegularExpressions;

namespace Rewa.Fixtures;

/// <summary>The sample library in C#; see tests/fixtures/kits/typescript/src/sample.ts.</summary>
public static partial class Sample
{
    public record Line(string Name, double Quantity, double Price);

    public record Range(long Start, long End);

    public class RangeError(string message) : Exception(message);

    [GeneratedRegex(@"\A([0-9]{1,9})-([0-9]{1,9})\z")]
    private static partial Regex RangePattern();

    public static string Slug(string title, double? max = null)
    {
        var o = new StringBuilder();
        foreach (char ch in title)
        {
            char c = ch is >= 'A' and <= 'Z' ? (char)(ch + 32) : ch;
            if (c is >= 'a' and <= 'z' or >= '0' and <= '9') o.Append(c);
            else if (o.Length > 0 && o[^1] != '-') o.Append('-');
        }
        if (max is { } m && o.Length > m) o.Length = (int)Math.Max(0, Math.Floor(m));
        if (o.Length > 0 && o[^1] == '-') o.Length--;
        return o.ToString();
    }

    public static double? Median(List<double> values)
    {
        // OrderBy is stable; List.Sort is not.
        var sorted = values.Where(double.IsFinite).OrderBy(v => v).ToList();
        if (sorted.Count == 0) return null;
        int mid = sorted.Count / 2;
        return sorted.Count % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    public static Dictionary<string, int> WordCount(string text)
    {
        var counts = new Dictionary<string, int>();
        foreach (string word in text.Split(' ')) if (word != "") counts[word] = counts.GetValueOrDefault(word) + 1;
        return counts;
    }

    public static Range ParseRange(string spec)
    {
        Match m = RangePattern().Match(spec);
        if (!m.Success) throw new FormatException($"invalid range: {spec}");
        long start = long.Parse(m.Groups[1].Value);
        long end = long.Parse(m.Groups[2].Value);
        if (start > end) throw new RangeError($"range ends before it starts: {start} > {end}");
        return new Range(start, end);
    }

    public static double Total(List<Line> lines, double discount = 0)
    {
        double sum = 0;
        foreach (Line line in lines) sum += line.Quantity * line.Price;
        return sum - sum * discount;
    }

    public static List<List<string>> Chunk(List<string> items, double size)
    {
        if (!(size >= 1)) throw new RangeError("size must be at least 1");
        double step = Math.Floor(size);
        var chunks = new List<List<string>>();
        for (double i = 0; i < items.Count; i += step) chunks.Add(items.Skip((int)i).Take((int)Math.Min(step, int.MaxValue)).ToList());
        return chunks;
    }

    public static void Rotate(List<double> items)
    {
        if (items.Count == 0) return;
        double first = items[0];
        items.RemoveAt(0);
        items.Add(first);
    }

    public static string? Initials(string? name)
    {
        if (name is null) return null;
        var o = new StringBuilder();
        foreach (string word in name.Split(' ')) if (word != "") o.Append(char.IsSurrogatePair(word, 0) ? word[..2] : word[..1]);
        return o.ToString();
    }

    public static long DigitSum(long n)
    {
        long sum = 0;
        foreach (char c in n.ToString()) if (c != '-') sum += c - '0';
        return sum;
    }
}
