// REWA runner for C#: lists the public methods of the program it is compiled
// with and calls them on Case lines. The protocol is described in
// src/adapters/lang/kit.ts and src/engine/harness-protocol.ts.
//
// Public static methods can be called, and public methods of a class with a
// public constructor without parameters (a new object for each Case).

using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Numerics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Serialization;
using System.Text;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

public static class RewaRunner
{
    /// <summary>A value or function REWA cannot use, with the reason.</summary>
    sealed class Cannot(string reason) : Exception(reason);

    const int StdoutCap = 1_048_576;
    static readonly CultureInfo Plain = CultureInfo.InvariantCulture;

    // ---- JSON ----------------------------------------------------------------

    sealed class Json(string s)
    {
        int i;

        public object? Read()
        {
            Space();
            char c = s[i];
            if (c == '{')
            {
                var m = new Dictionary<string, object?>();
                i++;
                for (Space(); s[i] != '}'; Space())
                {
                    if (s[i] == ',') { i++; Space(); }
                    string k = Text();
                    Space();
                    i++; // :
                    m[k] = Read();
                }
                i++;
                return m;
            }
            if (c == '[')
            {
                var l = new List<object?>();
                i++;
                for (Space(); s[i] != ']'; Space())
                {
                    if (s[i] == ',') i++;
                    l.Add(Read());
                }
                i++;
                return l;
            }
            if (c == '"') return Text();
            int from = i;
            while (i < s.Length && ",]} \t\r\n".IndexOf(s[i]) < 0) i++;
            string w = s[from..i];
            return w switch { "true" => true, "false" => false, "null" => null, _ => double.Parse(w, Plain) };
        }

        void Space() { while (i < s.Length && s[i] <= ' ') i++; }

        string Text()
        {
            var b = new StringBuilder();
            for (i++; s[i] != '"'; i++)
            {
                char c = s[i];
                if (c != '\\') { b.Append(c); continue; }
                c = s[++i];
                if (c == 'u') { b.Append((char)int.Parse(s.AsSpan(i + 1, 4), NumberStyles.HexNumber, Plain)); i += 4; }
                else b.Append(c switch { 'n' => '\n', 't' => '\t', 'r' => '\r', 'b' => '\b', 'f' => '\f', _ => c });
            }
            i++;
            return b.ToString();
        }
    }

    /// <summary>The classes an error extends, and whether the program declares it itself.</summary>
    static string Family(Type of)
    {
        var bases = new List<string>();
        for (Type? t = of.BaseType; t is not null && t != typeof(object); t = t.BaseType) bases.Add(Quote(t.Name));
        string from = of.Assembly.GetName().Name ?? "";
        bool library = from.StartsWith("System", StringComparison.Ordinal) || from.StartsWith("Microsoft.", StringComparison.Ordinal) || from == "mscorlib";
        return $",\"bases\":[{string.Join(",", bases)}]{(library ? "" : ",\"own\":true")}";
    }

    static string Quote(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c is '"' or '\\') b.Append('\\').Append(c);
            else if (c < ' ' || c > '~') b.Append("\\u").Append(((int)c).ToString("x4", Plain));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    // ---- Types ---------------------------------------------------------------

    const string Null = "{\"t\":\"null\"}";
    const string Any = "{\"t\":\"union\",\"of\":[{\"t\":\"null\"},{\"t\":\"bool\"},{\"t\":\"int\"},{\"t\":\"float\"},{\"t\":\"str\"}]}";

    static string Range(object min, object max) => $"{{\"t\":\"int\",\"range\":{{\"min\":\"{min}\",\"max\":\"{max}\"}}}}";

    static string Union(IEnumerable<string> of)
    {
        var once = of.Distinct().ToList();
        return once.Count switch { 0 => Null, 1 => once[0], _ => $"{{\"t\":\"union\",\"of\":[{string.Join(",", once)}]}}" };
    }

    /// <summary>The constructed form of a generic interface or class that the type is or implements.</summary>
    static Type? Generic(Type t, Type definition) =>
        new[] { t }.Concat(t.GetInterfaces()).FirstOrDefault(x => x.IsGenericType && x.GetGenericTypeDefinition() == definition);

    static NullabilityInfo? Arg(NullabilityInfo? n, int i) => n is not null && n.GenericTypeArguments.Length > i ? n.GenericTypeArguments[i] : null;

    /// <summary>The type as a CanonicalType; throws Cannot for one without a value form.</summary>
    static string Describe(Type t, NullabilityInfo? n, int depth)
    {
        if (depth > 8) throw new Cannot("a type that contains itself");
        if (Nullable.GetUnderlyingType(t) is { } inner) return Union([Describe(inner, null, depth + 1), Null]);
        string d = Bare(t, n, depth);
        return n?.ReadState == NullabilityState.Nullable && !t.IsValueType && d != Any ? Union([d, Null]) : d;
    }

    static string Bare(Type t, NullabilityInfo? n, int depth)
    {
        if (t == typeof(void) || t == typeof(Task) || t == typeof(ValueTask)) return Null;
        if (t == typeof(bool)) return "{\"t\":\"bool\"}";
        if (t == typeof(sbyte)) return Range(sbyte.MinValue, sbyte.MaxValue);
        if (t == typeof(byte)) return Range(byte.MinValue, byte.MaxValue);
        if (t == typeof(short)) return Range(short.MinValue, short.MaxValue);
        if (t == typeof(ushort)) return Range(ushort.MinValue, ushort.MaxValue);
        if (t == typeof(int)) return Range(int.MinValue, int.MaxValue);
        if (t == typeof(uint)) return Range(uint.MinValue, uint.MaxValue);
        if (t == typeof(long)) return Range(long.MinValue, long.MaxValue);
        if (t == typeof(ulong)) return Range(ulong.MinValue, ulong.MaxValue);
        if (t == typeof(BigInteger)) return "{\"t\":\"int\"}";
        if (t == typeof(double)) return "{\"t\":\"float\"}";
        if (t == typeof(float) || t == typeof(Half)) return "{\"t\":\"float\",\"single\":true}";
        if (t == typeof(decimal)) return "{\"t\":\"decimal\"}";
        if (t == typeof(string) || t == typeof(char) || t == typeof(Rune)) return "{\"t\":\"str\"}";
        if (t.IsEnum) return $"{{\"t\":\"str\",\"values\":[{string.Join(",", Enum.GetNames(t).Select(x => Quote(Label(t, x))))}]}}";
        if (t == typeof(byte[])) return "{\"t\":\"bytes\"}";
        if (t == typeof(DateTime) || t == typeof(DateTimeOffset)) return "{\"t\":\"datetime\"}";
        if (t == typeof(object)) return Any;
        if (t.IsGenericType && (t.GetGenericTypeDefinition() == typeof(Task<>) || t.GetGenericTypeDefinition() == typeof(ValueTask<>))) return Describe(t.GetGenericArguments()[0], Arg(n, 0), depth + 1);
        if (t.IsArray && t.GetArrayRank() == 1) return $"{{\"t\":\"list\",\"of\":{Describe(t.GetElementType()!, n?.ElementType, depth + 1)}}}";
        if ((Generic(t, typeof(ISet<>)) ?? Generic(t, typeof(IReadOnlySet<>))) is { } set) return $"{{\"t\":\"set\",\"of\":{Describe(set.GetGenericArguments()[0], Arg(n, 0), depth + 1)}}}";
        if ((Generic(t, typeof(IDictionary<,>)) ?? Generic(t, typeof(IReadOnlyDictionary<,>))) is { } map)
        {
            Type[] kv = map.GetGenericArguments();
            return $"{{\"t\":\"map\",\"key\":{Describe(kv[0], Arg(n, 0), depth + 1)},\"value\":{Describe(kv[1], Arg(n, 1), depth + 1)}}}";
        }
        if (typeof(ITuple).IsAssignableFrom(t) && t.IsGenericType)
        {
            var items = t.GetGenericArguments().Select((x, i) => Describe(x, Arg(n, i), depth + 1)).ToList();
            return $"{{\"t\":\"list\",\"of\":{Union(items)},\"items\":[{string.Join(",", items)}]}}";
        }
        if (Generic(t, typeof(IEnumerable<>)) is { } seq) return $"{{\"t\":\"list\",\"of\":{Describe(seq.GetGenericArguments()[0], Arg(n, 0), depth + 1)}}}";
        if (Members(t) is { } members)
        {
            var types = members.Select(m => Describe(m.Type, m.Nulls, depth + 1)).ToList();
            var fields = members.Select((m, i) => $"{{\"name\":{Quote(m.Name)},\"type\":{types[i]}}}");
            return $"{{\"t\":\"map\",\"key\":{{\"t\":\"str\"}},\"value\":{Union(types)},\"object\":true,\"fields\":[{string.Join(",", fields)}]}}";
        }
        throw new Cannot($"type {t.Name} has no value form");
    }

    /// <summary>The text an enum member stands for: its [EnumMember] or [JsonStringEnumMemberName] text, else its name.</summary>
    static string Label(Type t, string name)
    {
        FieldInfo? f = t.GetField(name);
        return f?.GetCustomAttribute<EnumMemberAttribute>()?.Value ?? f?.GetCustomAttribute<JsonStringEnumMemberNameAttribute>()?.Name ?? name;
    }

    sealed record Member(string Name, string Own, Type Type, NullabilityInfo Nulls, Func<object, object?> Get, Action<object, object?>? Set);

    static readonly NullabilityInfoContext Nulls = new();
    static readonly Dictionary<Type, List<Member>?> Known = [];

    /// <summary>Public properties and fields of a type of the program, named as in JSON: UnitPrice is unitPrice.</summary>
    static List<Member>? Members(Type t)
    {
        if (Known.TryGetValue(t, out var known)) return known;
        List<Member>? found = null;
        if (t.Assembly == typeof(RewaRunner).Assembly && !t.IsAbstract && !t.IsInterface && !typeof(Delegate).IsAssignableFrom(t) && !typeof(Exception).IsAssignableFrom(t))
        {
            string Name(MemberInfo m) => m.GetCustomAttribute<JsonPropertyNameAttribute>()?.Name ?? char.ToLowerInvariant(m.Name[0]) + m.Name[1..];
            found = [
                .. t.GetProperties(BindingFlags.Public | BindingFlags.Instance).Where(p => p.CanRead && p.GetIndexParameters().Length == 0)
                    .Select(p => new Member(Name(p), p.Name, p.PropertyType, Nulls.Create(p), p.GetValue, p.CanWrite ? p.SetValue : null)),
                .. t.GetFields(BindingFlags.Public | BindingFlags.Instance).Select(f => new Member(Name(f), f.Name, f.FieldType, Nulls.Create(f), f.GetValue, f.SetValue)),
            ];
            if (found.Count == 0) found = null;
        }
        return Known[t] = found;
    }

    static bool Mutable(Type t) =>
        t.IsByRef || (t != typeof(string) && typeof(IEnumerable).IsAssignableFrom(t)) || (!t.IsValueType && Members(t) is { } m && m.Any(x => x.Set is not null));

    // ---- Values --------------------------------------------------------------

    static string Tag(object? w) => (string)((Dictionary<string, object?>)w!)["t"]!;
    static object? Payload(object? w) => ((Dictionary<string, object?>)w!).GetValueOrDefault("v");
    static string Same(string s) => s.Replace("_", "").Replace("-", "").ToLowerInvariant();

    static double Number(string v) => v switch { "nan" => double.NaN, "inf" => double.PositiveInfinity, "-inf" => double.NegativeInfinity, _ => double.Parse(v, NumberStyles.Float, Plain) };

    static object Numeric(string tag, string v, Type t)
    {
        if (t == typeof(object)) return tag == "float" ? Number(v) : long.TryParse(v, NumberStyles.AllowLeadingSign, Plain, out long small) ? small : BigInteger.Parse(v, Plain);
        if (t == typeof(double) || t == typeof(float) || t == typeof(Half))
        {
            double d = Number(v);
            if (tag == "int" && new BigInteger(d) != BigInteger.Parse(v, Plain)) throw new Cannot($"the integer {v} does not fit {t.Name}");
            if (t == typeof(double)) return d;
            if (t == typeof(float)) return double.IsNaN(d) || (double)(float)d == d ? (float)d : throw new Cannot($"the number {v} does not fit float");
            return double.IsNaN(d) || (double)(Half)d == d ? (Half)d : throw new Cannot($"the number {v} does not fit Half");
        }
        if (t == typeof(decimal)) return decimal.TryParse(v, NumberStyles.Float, Plain, out decimal m) && (m != 0 || Number(v) == 0) ? m : throw new Cannot($"the number {v} does not fit decimal");
        BigInteger n;
        if (tag == "int") n = BigInteger.Parse(v, Plain);
        else
        {
            double d = Number(v);
            if (!double.IsInteger(d) || (d == 0 && double.IsNegative(d))) throw new Cannot($"the number {v} does not fit {t.Name}");
            n = new BigInteger(d);
        }
        try
        {
            if (t == typeof(int)) return checked((int)n);
            if (t == typeof(long)) return checked((long)n);
            if (t == typeof(uint)) return checked((uint)n);
            if (t == typeof(ulong)) return checked((ulong)n);
            if (t == typeof(short)) return checked((short)n);
            if (t == typeof(ushort)) return checked((ushort)n);
            if (t == typeof(byte)) return checked((byte)n);
            if (t == typeof(sbyte)) return checked((sbyte)n);
            if (t == typeof(BigInteger)) return n;
        }
        catch (OverflowException)
        {
            throw new Cannot($"the integer {v} does not fit {t.Name}");
        }
        throw new Cannot($"a number does not fit {t.Name}");
    }

    static object? Decode(object? w, Type t)
    {
        string tag = Tag(w);
        object? v = Payload(w);
        if (tag is "null" or "undefined") return !t.IsValueType || Nullable.GetUnderlyingType(t) is not null ? null : throw new Cannot($"null does not fit {t.Name}");
        t = Nullable.GetUnderlyingType(t) ?? t;
        switch (tag)
        {
            case "int" or "float":
                return Numeric(tag, (string)v!, t);
            case "bool" when t == typeof(bool) || t == typeof(object):
                return v;
            case "str":
                string s = (string)v!;
                if (t == typeof(string) || t == typeof(object)) return s;
                if (t == typeof(char)) return s.Length == 1 ? s[0] : throw new Cannot($"a string of {s.Length} characters does not fit char");
                if (t.IsEnum) return Enum.GetNames(t).FirstOrDefault(x => Label(t, x) == s || Same(x) == Same(s)) is { } name ? Enum.Parse(t, name) : throw new Cannot($"no {t.Name} named {s}");
                break;
            case "decimal":
                if (t == typeof(string)) return v;
                if (t == typeof(decimal) || t == typeof(object)) return decimal.TryParse((string)v!, NumberStyles.Float, Plain, out decimal m) ? m : throw new Cannot($"{v} does not fit decimal");
                break;
            case "bytes" when t.IsAssignableFrom(typeof(byte[])):
                return Convert.FromBase64String((string)v!);
            case "datetime":
                var at = DateTimeOffset.FromUnixTimeMilliseconds(long.Parse((string)((Dictionary<string, object?>)v!)["ms"]!, Plain));
                if (((Dictionary<string, object?>)v).GetValueOrDefault("zone") is string zone) at = TimeZoneInfo.ConvertTime(at, TimeZoneInfo.FindSystemTimeZoneById(zone));
                if (t == typeof(DateTimeOffset) || t == typeof(object)) return at;
                if (t == typeof(DateTime)) return at.UtcDateTime;
                break;
            case "list" or "set":
                return Items((List<object?>)v!, t);
            case "map":
                return Entries((List<object?>)v!, t);
        }
        throw new Cannot($"a value of kind {tag} does not fit {t.Name}");
    }

    static object Items(List<object?> items, Type t)
    {
        if (t.IsArray)
        {
            Type e = t.GetElementType()!;
            var a = Array.CreateInstance(e, items.Count);
            for (int i = 0; i < items.Count; i++) a.SetValue(Decode(items[i], e), i);
            return a;
        }
        if (typeof(ITuple).IsAssignableFrom(t) && t.IsGenericType)
        {
            Type[] of = t.GetGenericArguments();
            if (of.Length != items.Count) throw new Cannot($"{items.Count} values do not fit {t.Name}");
            return Activator.CreateInstance(t, items.Select((x, i) => Decode(x, of[i])).ToArray())!;
        }
        Type member = t == typeof(object) ? t : (Generic(t, typeof(IEnumerable<>)) ?? throw new Cannot($"a list does not fit {t.Name}")).GetGenericArguments()[0];
        var list = (IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(member))!;
        foreach (object? x in items) list.Add(Decode(x, member));
        if (t.IsInstanceOfType(list)) return list;
        foreach (Type made in new[] { typeof(HashSet<>).MakeGenericType(member), t })
        {
            if (!t.IsAssignableFrom(made) || made.IsAbstract) continue;
            if (made.GetConstructor([typeof(IEnumerable<>).MakeGenericType(member)]) is { } k) return k.Invoke([list]);
        }
        throw new Cannot($"a list does not fit {t.Name}");
    }

    /// <summary>The default of a parameter. For an enum that may be null, reflection only gives the number.</summary>
    static object? Default(ParameterInfo p) => p.DefaultValue is { } v && Nullable.GetUnderlyingType(p.ParameterType) is { IsEnum: true } e ? Enum.ToObject(e, v) : p.DefaultValue;

    static object Entries(List<object?> entries, Type t)
    {
        var pairs = entries.Select(e => (List<object?>)e!).ToList();
        Type? map = t == typeof(object) ? typeof(Dictionary<string, object?>) : Generic(t, typeof(IDictionary<,>)) ?? Generic(t, typeof(IReadOnlyDictionary<,>));
        if (map is not null)
        {
            Type[] kv = map.GetGenericArguments();
            Type made = typeof(Dictionary<,>).MakeGenericType(kv);
            if (!t.IsAssignableFrom(made)) made = !t.IsAbstract && t.GetConstructor(Type.EmptyTypes) is not null ? t : throw new Cannot($"a map does not fit {t.Name}");
            var d = (IDictionary)Activator.CreateInstance(made)!;
            foreach (var p in pairs) d[Decode(p[0], kv[0]) ?? throw new Cannot("null cannot be a key")] = Decode(p[1], kv[1]);
            return d;
        }
        List<Member> members = Members(t) ?? throw new Cannot($"a map does not fit {t.Name}");
        var given = new Dictionary<string, object?>();
        foreach (var p in pairs)
        {
            string key = Payload(p[0]) as string ?? "";
            Member m = members.FirstOrDefault(x => x.Name == key) ?? members.FirstOrDefault(x => Same(x.Own) == Same(key)) ?? throw new Cannot($"{t.Name} has no property for {key}");
            given[Same(m.Own)] = Decode(p[1], m.Type);
        }
        var constructor = t.GetConstructors().Where(k => k.GetParameters().All(p => members.Any(m => Same(m.Own) == Same(p.Name!)))).OrderByDescending(k => k.GetParameters().Length).FirstOrDefault();
        if (constructor is null && !t.IsValueType) throw new Cannot($"{t.Name} has no constructor that takes its properties");
        var args = (constructor?.GetParameters() ?? []).Select(p =>
            given.Remove(Same(p.Name!), out object? a) ? a : p.HasDefaultValue ? Default(p) : p.ParameterType.IsValueType && Nullable.GetUnderlyingType(p.ParameterType) is null ? throw new Cannot($"{t.Name} needs a value for {p.Name}") : null).ToArray();
        object made2 = constructor is null ? Activator.CreateInstance(t)! : constructor.Invoke(args);
        foreach (var (key, a) in given)
        {
            Member m = members.First(x => Same(x.Own) == key);
            (m.Set ?? throw new Cannot($"{t.Name}.{m.Own} cannot be set"))(made2, a);
        }
        return made2;
    }

    static string At(DateTimeOffset at) => $"{{\"t\":\"datetime\",\"v\":{{\"ms\":\"{at.ToUnixTimeMilliseconds()}\"}}}}";

    static string Encode(object? v, int depth)
    {
        if (depth > 64) throw new Cannot("the result nests deeper than 64 levels");
        switch (v)
        {
            case null: return Null;
            case bool b: return b ? "{\"t\":\"bool\",\"v\":true}" : "{\"t\":\"bool\",\"v\":false}";
            case sbyte or byte or short or ushort or int or uint or long or ulong or BigInteger: return $"{{\"t\":\"int\",\"v\":\"{((IFormattable)v).ToString("R", Plain)}\"}}";
            case double or float or Half:
                double d = v is Half h ? (double)h : Convert.ToDouble(v, Plain);
                string text = double.IsNaN(d) ? "nan" : double.IsInfinity(d) ? (d > 0 ? "inf" : "-inf") : d.ToString("R", Plain).ToLowerInvariant();
                return $"{{\"t\":\"float\",\"v\":\"{text}\"}}";
            case decimal m: return $"{{\"t\":\"decimal\",\"v\":\"{m.ToString(Plain)}\"}}";
            case string or char or Rune: return $"{{\"t\":\"str\",\"v\":{Quote(v.ToString()!)}}}";
            case Enum e: return $"{{\"t\":\"str\",\"v\":{Quote(Label(e.GetType(), e.ToString()))}}}";
            case byte[] bytes: return $"{{\"t\":\"bytes\",\"v\":\"{Convert.ToBase64String(bytes)}\"}}";
            case DateTime t: return At(new DateTimeOffset(t.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : t));
            case DateTimeOffset t: return At(t);
            case IDictionary map: return $"{{\"t\":\"map\",\"v\":[{string.Join(",", map.Cast<object>().Select(x => Pair(x, depth)))}]}}";
        }
        Type type = v.GetType();
        if (v is ITuple tuple && type.IsGenericType && Members(type) is null) return $"{{\"t\":\"list\",\"v\":[{string.Join(",", Enumerable.Range(0, tuple.Length).Select(i => Encode(tuple[i], depth + 1)))}]}}";
        if (v is IEnumerable items)
        {
            if (Generic(type, typeof(IReadOnlyDictionary<,>)) is not null) return $"{{\"t\":\"map\",\"v\":[{string.Join(",", items.Cast<object>().Select(x => Pair(x, depth)))}]}}";
            string kind = Generic(type, typeof(ISet<>)) is null && Generic(type, typeof(IReadOnlySet<>)) is null ? "list" : "set";
            return $"{{\"t\":\"{kind}\",\"v\":[{string.Join(",", items.Cast<object?>().Select(x => Encode(x, depth + 1)))}]}}";
        }
        if (Members(type) is { } members) return $"{{\"t\":\"map\",\"v\":[{string.Join(",", members.Select(m => $"[{Encode(m.Name, depth + 1)},{Encode(m.Get(v), depth + 1)}]"))}],\"object\":true}}";
        throw new Cannot($"a result of type {type.Name} has no value form; return a record, a dictionary or public properties");
    }

    static string Pair(object x, int depth) => x is DictionaryEntry e
        ? $"[{Encode(e.Key, depth + 1)},{Encode(e.Value, depth + 1)}]"
        : $"[{Encode(x.GetType().GetProperty("Key")!.GetValue(x), depth + 1)},{Encode(x.GetType().GetProperty("Value")!.GetValue(x), depth + 1)}]";

    // ---- Functions -----------------------------------------------------------

    sealed record Function(string Owner, string Symbol, MethodInfo Method);

    /// <summary>Public classes with methods that no Case can call, and those methods.</summary>
    static readonly List<(Type Type, string Methods)> LeftOut = [];

    static void Uncalled(Type t, bool create)
    {
        if (!(t.IsPublic || t.IsNestedPublic) || t.IsInterface || t.IsEnum || create && !t.IsGenericTypeDefinition) return;
        string[] names = t.GetMethods(BindingFlags.Public | BindingFlags.Static | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => !m.IsSpecialName && !m.Name.Contains('<') && !m.IsAbstract && (!m.IsStatic || t.IsGenericTypeDefinition) && m.GetBaseDefinition().DeclaringType == t && !m.IsDefined(typeof(CompilerGeneratedAttribute)))
            .Select(m => m.Name).Where(n => n is not ("Equals" or "CompareTo" or "Deconstruct" or "Main")).Distinct().Order(StringComparer.Ordinal).ToArray();
        if (names.Length > 0) LeftOut.Add((t, string.Join(", ", names)));
    }

    static List<Function> Functions()
    {
        var found = new List<Function>();
        foreach (Type t in typeof(RewaRunner).Assembly.GetTypes().OrderBy(t => t.FullName, StringComparer.Ordinal))
        {
            if (t == typeof(RewaRunner) || t.DeclaringType == typeof(RewaRunner) || t.Name.Contains('<') || t.IsNestedPrivate || t.IsInterface || t.IsEnum) continue;
            if (typeof(Exception).IsAssignableFrom(t) || typeof(Delegate).IsAssignableFrom(t) || t.IsDefined(typeof(CompilerGeneratedAttribute))) continue;
            bool create = !t.IsAbstract && t.IsClass && t.GetConstructor(Type.EmptyTypes) is not null;
            Uncalled(t, create);
            if (t.IsGenericTypeDefinition) continue;
            var usable = t.GetMethods(BindingFlags.Public | BindingFlags.Static | BindingFlags.Instance | BindingFlags.DeclaredOnly)
                .Where(m => !m.IsSpecialName && !m.Name.Contains('<') && m.Name != "Main" && (m.IsStatic || (create && m.GetBaseDefinition().DeclaringType == t)))
                .Where(m => !m.IsDefined(typeof(CompilerGeneratedAttribute))).OrderBy(m => m.Name, StringComparer.Ordinal).ToList();
            foreach (MethodInfo m in usable)
            {
                string symbol = $"{t.Name}.{m.Name}";
                if (usable.Count(x => x.Name == m.Name) > 1) symbol += $"({string.Join(",", m.GetParameters().Select(p => p.ParameterType.Name))})";
                found.Add(new(t.FullName!, symbol, m));
            }
        }
        return found;
    }

    static Type Bare(ParameterInfo p) => p.ParameterType.IsByRef ? p.ParameterType.GetElementType()! : p.ParameterType;

    static void List(List<Function> functions, TextWriter o)
    {
        foreach (Function f in functions)
        {
            string? error = f.Method.ContainsGenericParameters ? "a generic method has no fixed types" : null;
            string Shown(string what, Type t, NullabilityInfo? n)
            {
                try { return error is null ? Describe(t, n, 0) : Any; }
                catch (Cannot e) { error = $"{what}: {e.Message}"; return Any; }
            }
            var parameters = f.Method.GetParameters().Select(p =>
                $"{{\"name\":{Quote(p.Name ?? "arg")},\"type\":{Shown($"parameter {p.Name}", Bare(p), p.ParameterType.IsByRef ? null : Nulls.Create(p))}{(Mutable(p.ParameterType) ? ",\"mutable\":true" : "")}{(p.HasDefaultValue ? ",\"optional\":true" : "")}}}").ToList();
            string returns = Shown("result", f.Method.ReturnType, Nulls.Create(f.Method.ReturnParameter));
            o.Write($"{{\"owner\":{Quote(f.Owner)},\"name\":{Quote(f.Method.Name)},\"symbol\":{Quote(f.Symbol)},\"params\":[{string.Join(",", parameters)}],\"returns\":{returns}{(error is null ? "" : $",\"error\":{Quote(error)}")}}}\n");
        }
        foreach (var (t, methods) in LeftOut)
            o.Write($"{{\"owner\":{Quote(t.FullName!)},\"name\":{Quote(t.Name)},\"symbol\":{Quote(t.Name)},\"params\":[],\"returns\":{Any},\"whole\":true,\"error\":{Quote($"REWA cannot create an object of this class, so its methods are not compared: {methods}")}}}\n");
    }

    static object? Awaited(object? r)
    {
        if (r is not null && r.GetType() is { IsGenericType: true } g && g.GetGenericTypeDefinition() == typeof(ValueTask<>)) r = g.GetMethod("AsTask")!.Invoke(r, null);
        else if (r is ValueTask plain) r = plain.AsTask();
        if (r is not Task task) return r;
        task.GetAwaiter().GetResult();
        PropertyInfo? result = task.GetType().GetProperty("Result");
        return result is null || result.PropertyType.Name == "VoidTaskResult" ? null : result.GetValue(task);
    }

    static string Call(Function f, Dictionary<string, object?> line)
    {
        var env = (Dictionary<string, object?>)line["env"]!;
        CultureInfo.CurrentCulture = CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo((string)env["locale"]!);
        Environment.SetEnvironmentVariable("TZ", (string)env["zone"]!);
        TimeZoneInfo.ClearCachedData();
        var given = (List<object?>)line["args"]!;
        ParameterInfo[] parameters = f.Method.GetParameters();
        var args = new object?[parameters.Length];
        try
        {
            if (given.Count != args.Length) throw new Cannot($"{f.Symbol} takes {args.Length} arguments, not {given.Count}");
            for (int i = 0; i < args.Length; i++) args[i] = parameters[i].HasDefaultValue && (Tag(given[i]) == "undefined" || (Tag(given[i]) == "null" && parameters[i].ParameterType is { IsValueType: true } vt && Nullable.GetUnderlyingType(vt) is null)) ? Default(parameters[i]) : Decode(given[i], Bare(parameters[i]));
        }
        catch (Cannot e)
        {
            return $"{{\"v\":1,\"kind\":\"unbuildable\",\"reason\":{Quote(e.Message)}}}";
        }
        var asked = ((List<object?>)line["mutable"]!).Select(m => Convert.ToInt32(((Dictionary<string, object?>)m!)["position"], Plain)).ToList();
        // What the port writes for each argument before the call, to know one it leaves alone.
        var before = asked.ToDictionary(p => p, p => Encode(args[p], 1));
        TextWriter console = Console.Out;
        var captured = new StringWriter(Plain) { NewLine = "\n" };
        Console.SetOut(captured);
        string outcome;
        try
        {
            object? on = f.Method.IsStatic ? null : Activator.CreateInstance(f.Method.DeclaringType!);
            object? v = Awaited(f.Method.Invoke(on, BindingFlags.DoNotWrapExceptions, null, args, null));
            // Inside the try: a lazy sequence runs, and may throw, while it is read.
            outcome = $"\"kind\":\"return\",\"value\":{Encode(v, 1)}";
        }
        catch (Exception e) when (e is not Cannot)
        {
            outcome = $"\"kind\":\"throw\",\"error\":{{\"kind\":{Quote(e.GetType().Name)},\"message\":{Quote(e.Message)}{Family(e.GetType())}}}";
        }
        finally
        {
            Console.SetOut(console);
        }
        var mutated = asked.Select(p => (p, now: Encode(args[p], 1))).Select(x => $"{{\"position\":{x.p},\"value\":{x.now}{(x.now == before[x.p] ? ",\"same\":true" : "")}}}");
        string text = captured.ToString();
        bool over = Encoding.UTF8.GetByteCount(text) > StdoutCap;
        return $"{{\"v\":1,{outcome},\"stdout\":{Quote(over ? "" : text)},\"mutated\":[{string.Join(",", mutated)}]{(over ? ",\"stdoutOverflow\":true" : "")}}}";
    }

    static void Work(string mode)
    {
        using var o = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = false };
        List<Function> functions = Functions();
        if (mode == "list")
        {
            List(functions, o);
            return;
        }
        var by = functions.ToDictionary(f => f.Symbol);
        using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        for (string? l = input.ReadLine(); l is not null; l = input.ReadLine())
        {
            if (string.IsNullOrWhiteSpace(l)) continue;
            var line = (Dictionary<string, object?>)new Json(l).Read()!;
            string symbol = (string)((Dictionary<string, object?>)line["unit"]!)["symbol"]!;
            o.Write(Call(by.GetValueOrDefault(symbol) ?? throw new Cannot($"no method {symbol}"), line) + "\n");
            o.Flush();
        }
    }

    public static int Main(string[] argv)
    {
        int code = 0;
        // A large stack: a recursive port may go deep before it stops.
        var worker = new Thread(() =>
        {
            try { Work(argv[0]); }
            catch (Exception e) { Console.Error.WriteLine(e is Cannot ? e.Message : e.ToString()); code = 2; }
        }, 64 * 1024 * 1024);
        worker.Start();
        worker.Join();
        // Threads the program started must not keep the process alive.
        Environment.Exit(code);
        return code;
    }
}
