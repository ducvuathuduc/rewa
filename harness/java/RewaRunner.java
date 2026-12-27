// REWA runner for Java and Kotlin: lists the public functions of the classes in
// a folder and calls them on Case lines. The protocol is described in
// src/adapters/lang/kit.ts and src/engine/harness-protocol.ts.
//
// Public static methods can be called, and public methods of a class with a
// public constructor without parameters (a new object for each Case).

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.Array;
import java.lang.reflect.Constructor;
import java.lang.reflect.Executable;
import java.lang.reflect.Field;
import java.lang.reflect.GenericArrayType;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Member;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.RecordComponent;
import java.lang.reflect.Type;
import java.lang.reflect.TypeVariable;
import java.lang.reflect.WildcardType;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.*;
import java.util.stream.Collectors;
import java.util.stream.Stream;

public final class RewaRunner {
  static final int STDOUT_CAP = 1_048_576;

  /** A value or function REWA cannot use, with the reason. */
  static final class Cannot extends RuntimeException {
    Cannot(String reason) {
      super(reason, null, false, false);
    }
  }

  // ---- JSON -----------------------------------------------------------------

  static final class Json {
    final String s;
    int i = 0;

    Json(String s) {
      this.s = s;
    }

    Object read() {
      space();
      char c = s.charAt(i);
      if (c == '{') {
        Map<String, Object> m = new LinkedHashMap<>();
        i++;
        for (space(); s.charAt(i) != '}'; space()) {
          if (s.charAt(i) == ',') {
            i++;
            space();
          }
          String k = text();
          space();
          i++; // :
          m.put(k, read());
        }
        i++;
        return m;
      }
      if (c == '[') {
        List<Object> l = new ArrayList<>();
        i++;
        for (space(); s.charAt(i) != ']'; space()) {
          if (s.charAt(i) == ',') i++;
          l.add(read());
        }
        i++;
        return l;
      }
      if (c == '"') return text();
      int from = i;
      while (i < s.length() && ",]} \t\r\n".indexOf(s.charAt(i)) < 0) i++;
      String w = s.substring(from, i);
      return switch (w) {
        case "true" -> true;
        case "false" -> false;
        case "null" -> null;
        default -> new BigDecimal(w);
      };
    }

    void space() {
      while (i < s.length() && s.charAt(i) <= ' ') i++;
    }

    String text() {
      StringBuilder b = new StringBuilder();
      for (i++; s.charAt(i) != '"'; i++) {
        char c = s.charAt(i);
        if (c != '\\') {
          b.append(c);
          continue;
        }
        c = s.charAt(++i);
        switch (c) {
          case 'n' -> b.append('\n');
          case 't' -> b.append('\t');
          case 'r' -> b.append('\r');
          case 'b' -> b.append('\b');
          case 'f' -> b.append('\f');
          case 'u' -> {
            b.append((char) Integer.parseInt(s.substring(i + 1, i + 5), 16));
            i += 4;
          }
          default -> b.append(c);
        }
      }
      i++;
      return b.toString();
    }
  }

  /** The classes an error extends, and whether the program declares it itself. */
  static String family(Class<?> of) {
    List<String> bases = new ArrayList<>();
    for (Class<?> c = of.getSuperclass(); c != null && c != Object.class; c = c.getSuperclass()) bases.add(quote(c.getSimpleName()));
    boolean library = of.getModule().isNamed() || of.getName().startsWith("kotlin.");
    return ",\"bases\":[" + String.join(",", bases) + "]" + (library ? "" : ",\"own\":true");
  }

  static String quote(String s) {
    StringBuilder b = new StringBuilder("\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"' || c == '\\') b.append('\\').append(c);
      else if (c < ' ' || c > '~') b.append(String.format("\\u%04x", (int) c));
      else b.append(c);
    }
    return b.append('"').toString();
  }

  // ---- Types ----------------------------------------------------------------

  static Class<?> raw(Type t) {
    if (t instanceof Class<?> c) return c;
    if (t instanceof ParameterizedType p) return raw(p.getRawType());
    if (t instanceof WildcardType w) return raw(w.getUpperBounds()[0]);
    if (t instanceof TypeVariable<?> v) return raw(v.getBounds()[0]);
    if (t instanceof GenericArrayType a) return Array.newInstance(raw(a.getGenericComponentType()), 0).getClass();
    return Object.class;
  }

  static Type member(Type t, int n) {
    return t instanceof ParameterizedType p && p.getActualTypeArguments().length > n ? p.getActualTypeArguments()[n] : Object.class;
  }

  static String integer(String min, String max) {
    return "{\"t\":\"int\",\"range\":{\"min\":\"" + min + "\",\"max\":\"" + max + "\"}}";
  }

  static final String ANY = "{\"t\":\"union\",\"of\":[{\"t\":\"null\"},{\"t\":\"bool\"},{\"t\":\"int\"},{\"t\":\"float\"},{\"t\":\"str\"}]}";

  /** The type as a CanonicalType; throws Cannot for one without a value form. */
  static String describe(Type t, int depth) {
    if (depth > 8) throw new Cannot("a type that contains itself");
    Class<?> c = raw(t);
    if (c == void.class || c == Void.class) return "{\"t\":\"null\"}";
    if (c == boolean.class || c == Boolean.class) return "{\"t\":\"bool\"}";
    if (c == byte.class || c == Byte.class) return integer("-128", "127");
    if (c == short.class || c == Short.class) return integer("-32768", "32767");
    if (c == int.class || c == Integer.class) return integer("-2147483648", "2147483647");
    if (c == long.class || c == Long.class) return integer("-9223372036854775808", "9223372036854775807");
    if (c == BigInteger.class) return "{\"t\":\"int\"}";
    if (c == float.class || c == Float.class || c == double.class || c == Double.class || c == Number.class) return "{\"t\":\"float\"}";
    if (CharSequence.class.isAssignableFrom(c) && c != CharSequence.class && c != String.class) throw new Cannot("type " + c.getSimpleName());
    if (c == String.class || c == CharSequence.class || c == char.class || c == Character.class || c.isEnum()) return "{\"t\":\"str\"}";
    if (c == BigDecimal.class) return "{\"t\":\"decimal\"}";
    if (c == byte[].class) return "{\"t\":\"bytes\"}";
    if (c == Instant.class || c == ZonedDateTime.class || c == OffsetDateTime.class || c == Date.class) return "{\"t\":\"datetime\"}";
    if (c == Optional.class) return "{\"t\":\"union\",\"of\":[" + describe(member(t, 0), depth + 1) + ",{\"t\":\"null\"}]}";
    if (c.isArray()) return "{\"t\":\"list\",\"of\":" + describe(t instanceof GenericArrayType a ? a.getGenericComponentType() : c.getComponentType(), depth + 1) + "}";
    if (Set.class.isAssignableFrom(c)) return "{\"t\":\"set\",\"of\":" + describe(member(t, 0), depth + 1) + "}";
    if (Map.class.isAssignableFrom(c)) return "{\"t\":\"map\",\"key\":" + describe(member(t, 0), depth + 1) + ",\"value\":" + describe(member(t, 1), depth + 1) + "}";
    if (Iterable.class.isAssignableFrom(c) && (c.getName().startsWith("java.") || c.getName().startsWith("kotlin."))) return "{\"t\":\"list\",\"of\":" + describe(member(t, 0), depth + 1) + "}";
    if (c == Object.class) return ANY;
    List<Part> parts = parts(c);
    if (parts != null) {
      LinkedHashSet<String> of = new LinkedHashSet<>();
      List<String> fields = new ArrayList<>();
      for (Part p : parts) {
        String type = describe(TUPLES.contains(c.getName()) ? member(t, fields.size()) : p.type, depth + 1);
        if (p.nullable) type = orNull(type);
        of.add(type);
        fields.add(TUPLES.contains(c.getName()) ? type : "{\"name\":" + quote(p.name) + ",\"type\":" + type + "}");
      }
      String value = of.size() == 1 ? of.iterator().next() : "{\"t\":\"union\",\"of\":[" + String.join(",", of) + "]}";
      if (TUPLES.contains(c.getName())) return "{\"t\":\"list\",\"of\":" + value + ",\"items\":[" + String.join(",", fields) + "]}";
      return "{\"t\":\"map\",\"key\":{\"t\":\"str\"},\"value\":" + value + ",\"object\":true,\"fields\":[" + String.join(",", fields) + "]}";
    }
    throw new Cannot("type " + c.getSimpleName() + " has no value form");
  }

  static String orNull(String type) {
    return type.equals(ANY) || type.endsWith(",{\"t\":\"null\"}]}") ? type : "{\"t\":\"union\",\"of\":[" + type + ",{\"t\":\"null\"}]}";
  }

  static boolean mutable(Type t) {
    Class<?> c = raw(t);
    return (c.isArray() || Collection.class.isAssignableFrom(c) || Map.class.isAssignableFrom(c));
  }

  // ---- Records, data classes and beans ----------------------------------------

  /** A named value of an object: how to read it, and how to set it when the constructor does not take it. */
  record Part(String name, Type type, boolean nullable, Member get, Member set) {
    Object of(Object o) throws ReflectiveOperationException {
      if (get instanceof Field f) return f.get(o);
      ((Method) get).setAccessible(true);
      return ((Method) get).invoke(o);
    }
  }

  static final Set<String> TUPLES = Set.of("kotlin.Pair", "kotlin.Triple");
  static final Map<Class<?>, List<Part>> PARTS = new HashMap<>();

  static boolean ours(Class<?> c) {
    return TUPLES.contains(c.getName()) || c.getClassLoader() == RewaRunner.class.getClassLoader() && !c.getName().startsWith("kotlin.") && !c.getName().startsWith("RewaRunner");
  }

  static Member getter(Class<?> c, String name, Class<?> type) {
    String title = Character.toUpperCase(name.charAt(0)) + name.substring(1);
    for (String n : List.of(name, "get" + title, "is" + title)) {
      try {
        Method m = c.getMethod(n);
        if (m.getReturnType() == type) return m;
      } catch (NoSuchMethodException e) {
        // the next spelling
      }
    }
    try {
      return c.getField(name);
    } catch (NoSuchFieldException e) {
      return null;
    }
  }

  /** The values an object of the program is made of, in constructor order, or null when it is not a plain holder of values. */
  static List<Part> parts(Class<?> c) {
    if (PARTS.containsKey(c)) return PARTS.get(c);
    PARTS.put(c, null);
    if (c.isInterface() || c.isEnum() || Modifier.isAbstract(c.getModifiers()) || !ours(c)) return null;
    List<Part> best = null;
    for (Constructor<?> k : c.getDeclaredConstructors()) {
      if (Modifier.isPrivate(k.getModifiers()) || k.isSynthetic() || k.getParameterCount() == 0 || best != null && best.size() >= k.getParameterCount()) continue;
      List<Part> found = new ArrayList<>();
      Type[] types = k.getGenericParameterTypes();
      for (int i = 0; i < k.getParameterCount(); i++) {
        String name = c.isRecord() ? c.getRecordComponents()[i].getName() : k.getParameters()[i].getName();
        Member get = getter(c, name, k.getParameterTypes()[i]);
        if (get != null) found.add(new Part(name, types[i], nullable(k, i), get, null));
      }
      if (found.size() == k.getParameterCount()) best = found;
    }
    if (best == null) {
      try {
        c.getDeclaredConstructor();
        best = new ArrayList<>();
        for (Field f : c.getDeclaredFields()) {
          if (Modifier.isStatic(f.getModifiers()) || f.isSynthetic()) continue;
          Member get = getter(c, f.getName(), f.getType());
          Member set = Modifier.isPublic(f.getModifiers()) ? f : null;
          if (set == null) set = c.getMethod("set" + Character.toUpperCase(f.getName().charAt(0)) + f.getName().substring(1), f.getType());
          if (get == null) return null;
          best.add(new Part(f.getName(), f.getGenericType(), marked(f.getAnnotations()), get, set));
        }
        if (best.isEmpty()) return null;
      } catch (NoSuchMethodException e) {
        return null;
      }
    }
    PARTS.put(c, best);
    return best;
  }

  static boolean marked(java.lang.annotation.Annotation[] on) {
    for (var a : on) if (a.annotationType().getSimpleName().equals("Nullable") || a.annotationType().getSimpleName().equals("CheckForNull")) return true;
    return false;
  }

  /** Whether a parameter takes null: by a @Nullable annotation, or by its Kotlin type. */
  static boolean nullable(Executable e, int i) {
    if (marked(e.getParameterAnnotations()[i]) || marked(e.getAnnotatedParameterTypes()[i].getAnnotations())) return true;
    try {
      Object f = kotlin(e);
      return f != null && (boolean) get(get(parameters(f, false).get(i), "kotlin.reflect.KParameter", "getType"), "kotlin.reflect.KType", "isMarkedNullable");
    } catch (ReflectiveOperationException | RuntimeException | LinkageError x) {
      return false;
    }
  }

  /** Whether a call may leave a parameter out: Kotlin has defaults, Java has none. */
  static boolean optional(Method m, int i) {
    try {
      Object f = kotlin(m);
      return f != null && (boolean) get(parameters(f, false).get(i), "kotlin.reflect.KParameter", "isOptional");
    } catch (ReflectiveOperationException | RuntimeException | LinkageError x) {
      return false;
    }
  }

  /** The parameters of a Kotlin function that stand for the object it is called on, or else those of the Java method, in its order. */
  static List<Object> parameters(Object f, boolean object) throws ReflectiveOperationException {
    List<Object> out = new ArrayList<>();
    for (Object p : (List<?>) get(f, "kotlin.reflect.KCallable", "getParameters")) if (get(p, "kotlin.reflect.KParameter", "getKind").toString().equals("INSTANCE") == object) out.add(p);
    return out;
  }

  /** A call as Kotlin makes it: an argument that is not given gets its default. */
  static Object callWithout(boolean[] leftOut, Method m, Object on, Object[] args) throws ReflectiveOperationException {
    Object f = kotlin(m);
    Map<Object, Object> given = new HashMap<>();
    // A static method of Java may be one of an object in Kotlin.
    for (Object p : parameters(f, true)) given.put(p, on != null ? on : get(get(get(p, "kotlin.reflect.KParameter", "getType"), "kotlin.reflect.KType", "getClassifier"), "kotlin.reflect.KClass", "getObjectInstance"));
    for (int i = 0; i < args.length; i++) if (!leftOut[i]) given.put(parameters(f, false).get(i), args[i]);
    Class<?> callable = Class.forName("kotlin.reflect.KCallable");
    Class.forName("kotlin.reflect.jvm.KCallablesJvm").getMethod("setAccessible", callable, boolean.class).invoke(null, f, true);
    try {
      return callable.getMethod("callBy", Map.class).invoke(f, given);
    } catch (InvocationTargetException e) {
      throw e.getCause() instanceof InvocationTargetException own ? own : e;
    }
  }

  static boolean nullableResult(Method m) {
    if (marked(m.getAnnotations()) || marked(m.getAnnotatedReturnType().getAnnotations())) return true;
    try {
      Object f = kotlin(m);
      return f != null && (boolean) get(get(f, "kotlin.reflect.KCallable", "getReturnType"), "kotlin.reflect.KType", "isMarkedNullable");
    } catch (ReflectiveOperationException | RuntimeException | LinkageError x) {
      return false;
    }
  }

  /** The Kotlin view of a function, when kotlin-reflect is on the class path. */
  static Object kotlin(Executable e) throws ReflectiveOperationException {
    Class<?> mapping;
    try {
      mapping = Class.forName("kotlin.reflect.jvm.ReflectJvmMapping");
    } catch (ClassNotFoundException x) {
      return null;
    }
    return mapping.getMethod("getKotlinFunction", e instanceof Method ? Method.class : Constructor.class).invoke(null, e);
  }

  static Object get(Object on, String type, String method) throws ReflectiveOperationException {
    return Class.forName(type).getMethod(method).invoke(on);
  }

  // ---- Values ---------------------------------------------------------------

  static String tag(Object w) {
    return (String) ((Map<?, ?>) w).get("t");
  }

  static Object payload(Object w) {
    return ((Map<?, ?>) w).get("v");
  }

  static double number(String v) {
    return switch (v) {
      case "nan" -> Double.NaN;
      case "inf" -> Double.POSITIVE_INFINITY;
      case "-inf" -> Double.NEGATIVE_INFINITY;
      default -> Double.parseDouble(v);
    };
  }

  static BigInteger whole(Object w, Class<?> c) {
    String v = (String) payload(w);
    if (tag(w).equals("int")) return new BigInteger(v);
    double d = number(v);
    if (Double.isNaN(d) || Double.isInfinite(d) || d != Math.rint(d) || (d == 0 && 1 / d < 0)) throw new Cannot("the number " + v + " does not fit " + c.getSimpleName());
    return new BigDecimal(d).toBigIntegerExact();
  }

  static Object decode(Object w, Type t) {
    Class<?> c = raw(t);
    String tag = tag(w);
    if (c == Optional.class) return tag.equals("null") || tag.equals("undefined") ? Optional.empty() : Optional.of(decode(w, member(t, 0)));
    if (tag.equals("null") || tag.equals("undefined")) {
      if (c.isPrimitive()) throw new Cannot("null does not fit " + c.getSimpleName());
      return null;
    }
    boolean num = tag.equals("int") || tag.equals("float");
    if (num) {
      if (c == Object.class) c = tag.equals("float") ? Double.class : new BigInteger((String) payload(w)).bitLength() < 32 ? Integer.class : Long.class;
      if (c == double.class || c == Double.class || c == Number.class) {
        double d = number((String) payload(w));
        if (tag.equals("int") && new BigDecimal(d).compareTo(new BigDecimal((String) payload(w))) != 0) throw new Cannot("the integer " + payload(w) + " does not fit double");
        return d;
      }
      if (c == float.class || c == Float.class) {
        double d = number((String) payload(w));
        if (!Double.isNaN(d) && (double) (float) d != d) throw new Cannot("the number " + payload(w) + " does not fit float");
        return (float) d;
      }
      if (c == BigDecimal.class) {
        double d = number((String) payload(w));
        if (Double.isNaN(d) || Double.isInfinite(d)) throw new Cannot("the number " + payload(w) + " does not fit BigDecimal");
        return new BigDecimal((String) payload(w));
      }
      BigInteger n = whole(w, c);
      try {
        if (c == int.class || c == Integer.class) return n.intValueExact();
        if (c == long.class || c == Long.class) return n.longValueExact();
        if (c == short.class || c == Short.class) return n.shortValueExact();
        if (c == byte.class || c == Byte.class) return n.byteValueExact();
        if (c == BigInteger.class) return n;
      } catch (ArithmeticException e) {
        throw new Cannot("the integer " + n + " does not fit " + c.getSimpleName());
      }
      throw new Cannot("a number does not fit " + c.getSimpleName());
    }
    switch (tag) {
      case "bool" -> {
        if (c == boolean.class || c.isAssignableFrom(Boolean.class)) return payload(w);
      }
      case "str" -> {
        String s = (String) payload(w);
        if (c == char.class || c == Character.class) {
          if (s.length() != 1) throw new Cannot("a string of " + s.length() + " characters does not fit char");
          return s.charAt(0);
        }
        if (c.isEnum()) {
          for (Object e : c.getEnumConstants()) if (((Enum<?>) e).name().equalsIgnoreCase(s) || e.toString().equals(s)) return e;
          throw new Cannot("no " + c.getSimpleName() + " named " + s);
        }
        if (c.isAssignableFrom(String.class)) return s;
      }
      case "decimal" -> {
        if (c == Object.class || c == BigDecimal.class) return new BigDecimal((String) payload(w));
        if (c == String.class) return payload(w);
      }
      case "bytes" -> {
        byte[] b = Base64.getDecoder().decode((String) payload(w));
        if (c.isAssignableFrom(byte[].class)) return b;
      }
      case "datetime" -> {
        Map<?, ?> v = (Map<?, ?>) payload(w);
        Instant at = Instant.ofEpochMilli(Long.parseLong((String) v.get("ms")));
        ZoneId zone = v.get("zone") == null ? ZoneOffset.UTC : ZoneId.of((String) v.get("zone"));
        if (c == Instant.class || c == Object.class) return at;
        if (c == ZonedDateTime.class) return at.atZone(zone);
        if (c == OffsetDateTime.class) return at.atZone(zone).toOffsetDateTime();
        if (c == Date.class) return Date.from(at);
      }
      case "list", "set" -> {
        List<?> items = (List<?>) payload(w);
        if (TUPLES.contains(c.getName())) {
          Constructor<?> k = c.getDeclaredConstructors()[0];
          if (k.getParameterCount() != items.size()) throw new Cannot(items.size() + " values do not fit " + c.getSimpleName());
          Object[] args = new Object[items.size()];
          for (int i = 0; i < args.length; i++) args[i] = decode(items.get(i), member(t, i));
          return create(c, k, args);
        }
        if (c.isArray()) {
          Type of = t instanceof GenericArrayType a ? a.getGenericComponentType() : c.getComponentType();
          Object out = Array.newInstance(raw(of), items.size());
          for (int i = 0; i < items.size(); i++) Array.set(out, i, decode(items.get(i), of));
          return out;
        }
        Collection<Object> out = collection(c, tag.equals("set"));
        for (Object x : items) out.add(decode(x, member(t, 0)));
        return out;
      }
      case "map" -> {
        List<?> entries = (List<?>) payload(w);
        if (!Map.class.isAssignableFrom(c) && parts(c) != null) return record(c, entries);
        Map<Object, Object> out = mapping(c);
        for (Object e : entries) out.put(decode(((List<?>) e).get(0), member(t, 0)), decode(((List<?>) e).get(1), member(t, 1)));
        return out;
      }
      default -> {
      }
    }
    throw new Cannot("a value of kind " + tag + " does not fit " + c.getSimpleName());
  }

  @SuppressWarnings("unchecked")
  static Collection<Object> collection(Class<?> c, boolean set) {
    if (c.isAssignableFrom(ArrayList.class) && !(set && c.isAssignableFrom(LinkedHashSet.class))) return new ArrayList<>();
    if (c.isAssignableFrom(LinkedHashSet.class)) return new LinkedHashSet<>();
    if (c.isAssignableFrom(ArrayDeque.class)) return new ArrayDeque<>();
    if (c.isAssignableFrom(TreeSet.class)) return new TreeSet<>();
    return (Collection<Object>) fresh(c, Collection.class);
  }

  @SuppressWarnings("unchecked")
  static Map<Object, Object> mapping(Class<?> c) {
    if (c.isAssignableFrom(LinkedHashMap.class)) return new LinkedHashMap<>();
    if (c.isAssignableFrom(TreeMap.class)) return new TreeMap<>();
    return (Map<Object, Object>) fresh(c, Map.class);
  }

  static Object fresh(Class<?> c, Class<?> kind) {
    try {
      if (kind.isAssignableFrom(c)) return c.getDeclaredConstructor().newInstance();
    } catch (ReflectiveOperationException e) {
      // falls through
    }
    throw new Cannot("a collection does not fit " + c.getSimpleName());
  }

  static String same(String name) {
    return name.replaceAll("[_-]", "").toLowerCase(Locale.ROOT);
  }

  static Object create(Class<?> c, Constructor<?> k, Object[] args) {
    try {
      k.setAccessible(true);
      return k.newInstance(args);
    } catch (InvocationTargetException e) {
      throw new Cannot("cannot create " + c.getSimpleName() + ": " + e.getCause());
    } catch (ReflectiveOperationException e) {
      throw new Cannot("cannot create " + c.getSimpleName() + ": " + e);
    }
  }

  static Object record(Class<?> c, List<?> entries) {
    Map<String, Object> by = new LinkedHashMap<>();
    for (Object e : entries) by.put(same(String.valueOf(payload(((List<?>) e).get(0)))), ((List<?>) e).get(1));
    List<Part> parts = parts(c);
    Object[] args = new Object[parts.size()];
    for (int i = 0; i < args.length; i++) {
      Object v = by.remove(same(parts.get(i).name));
      args[i] = decode(v == null ? Map.of("t", "null") : v, parts.get(i).type);
    }
    if (!by.isEmpty()) throw new Cannot(c.getSimpleName() + " has no property for " + by.keySet().iterator().next());
    for (Constructor<?> k : c.getDeclaredConstructors()) {
      if (parts.get(0).set == null && k.getParameterCount() == args.length && !k.isSynthetic()) return create(c, k, args);
    }
    try {
      Object o = create(c, c.getDeclaredConstructor(), new Object[0]);
      for (int i = 0; i < args.length; i++) {
        if (parts.get(i).set instanceof Field f) f.set(o, args[i]);
        else ((Method) parts.get(i).set).invoke(o, args[i]);
      }
      return o;
    } catch (ReflectiveOperationException e) {
      throw new Cannot("cannot create " + c.getSimpleName() + ": " + e);
    }
  }

  static String at(Instant i, ZoneId zone) {
    String z = zone == null || zone.normalized().equals(ZoneOffset.UTC) ? "" : ",\"zone\":" + quote(zone.getId());
    return "{\"t\":\"datetime\",\"v\":{\"ms\":\"" + i.toEpochMilli() + "\"" + z + "}}";
  }

  static String encode(Object v, int depth) {
    if (depth > 64) throw new Cannot("the result nests deeper than 64 levels");
    if (v == null) return "{\"t\":\"null\"}";
    if (v instanceof Optional<?> o) return encode(o.orElse(null), depth);
    if (v instanceof Boolean) return "{\"t\":\"bool\",\"v\":" + v + "}";
    if (v instanceof Byte || v instanceof Short || v instanceof Integer || v instanceof Long || v instanceof BigInteger) return "{\"t\":\"int\",\"v\":\"" + v + "\"}";
    if (v instanceof Float || v instanceof Double) {
      double d = ((Number) v).doubleValue();
      String s = Double.isNaN(d) ? "nan" : Double.isInfinite(d) ? (d > 0 ? "inf" : "-inf") : Double.toString(d).toLowerCase(Locale.ROOT);
      return "{\"t\":\"float\",\"v\":\"" + s + "\"}";
    }
    if (v instanceof CharSequence || v instanceof Character) return "{\"t\":\"str\",\"v\":" + quote(v.toString()) + "}";
    if (v instanceof Enum<?> e) return "{\"t\":\"str\",\"v\":" + quote(e.name()) + "}";
    if (v instanceof BigDecimal d) return "{\"t\":\"decimal\",\"v\":\"" + d.toPlainString() + "\"}";
    if (v instanceof byte[] b) return "{\"t\":\"bytes\",\"v\":\"" + Base64.getEncoder().encodeToString(b) + "\"}";
    if (v instanceof Instant i) return at(i, null);
    if (v instanceof Date d) return at(d.toInstant(), null);
    if (v instanceof ZonedDateTime z) return at(z.toInstant(), z.getZone());
    if (v instanceof OffsetDateTime o) return at(o.toInstant(), o.getOffset());
    List<String> parts = new ArrayList<>();
    if (v.getClass().isArray()) {
      for (int i = 0; i < Array.getLength(v); i++) parts.add(encode(Array.get(v, i), depth + 1));
      return "{\"t\":\"list\",\"v\":[" + String.join(",", parts) + "]}";
    }
    if (v instanceof Map<?, ?> m) {
      for (Map.Entry<?, ?> e : m.entrySet()) parts.add("[" + encode(e.getKey(), depth + 1) + "," + encode(e.getValue(), depth + 1) + "]");
      return "{\"t\":\"map\",\"v\":[" + String.join(",", parts) + "]}";
    }
    if (v instanceof Iterable<?> l) {
      for (Object x : l) parts.add(encode(x, depth + 1));
      return "{\"t\":\"" + (v instanceof Set ? "set" : "list") + "\",\"v\":[" + String.join(",", parts) + "]}";
    }
    List<Part> own = parts(v.getClass());
    if (own != null) {
      try {
        for (Part p : own) parts.add(TUPLES.contains(v.getClass().getName()) ? encode(p.of(v), depth + 1) : "[" + encode(p.name, depth + 1) + "," + encode(p.of(v), depth + 1) + "]");
      } catch (ReflectiveOperationException e) {
        throw new Cannot("cannot read " + v.getClass().getSimpleName() + ": " + e);
      }
      return TUPLES.contains(v.getClass().getName()) ? "{\"t\":\"list\",\"v\":[" + String.join(",", parts) + "]}" : "{\"t\":\"map\",\"v\":[" + String.join(",", parts) + "],\"object\":true}";
    }
    throw new Cannot("a result of type " + v.getClass().getSimpleName() + " has no value form; return a record, a data class, a map or public fields");
  }

  // ---- Functions ------------------------------------------------------------

  record Function(String owner, String symbol, Method method) {}

  /** Public classes with methods that no Case can call, and those methods. */
  static final Map<Class<?>, List<String>> LEFT_OUT = new LinkedHashMap<>();

  static List<Function> functions(Path classes) throws Exception {
    List<String> names;
    try (Stream<Path> files = Files.walk(classes)) {
      names = files.filter(p -> p.toString().endsWith(".class")).map(p -> classes.relativize(p).toString().replace('\\', '/').replace('/', '.').replaceAll("\\.class$", "")).sorted().collect(Collectors.toList());
    }
    List<Function> out = new ArrayList<>();
    for (String name : names) {
      if (name.startsWith("RewaRunner") || name.equals("module-info") || name.startsWith("META-INF")) continue;
      Class<?> c = Class.forName(name, false, RewaRunner.class.getClassLoader());
      if (!c.isAnonymousClass() && !c.isLocalClass() && !Throwable.class.isAssignableFrom(c)) {
        List<String> uncalled = uncalled(c);
        if (!uncalled.isEmpty()) LEFT_OUT.put(c, uncalled);
      }
      if (c.isAnonymousClass() || c.isLocalClass() || c.isInterface() || c.isEnum() || Modifier.isPrivate(c.getModifiers()) || Throwable.class.isAssignableFrom(c)) continue;
      Map<String, Integer> count = new HashMap<>();
      List<Method> usable = new ArrayList<>();
      for (Method m : c.getDeclaredMethods()) {
        if (!Modifier.isPublic(m.getModifiers()) || m.isSynthetic() || m.isBridge() || m.isVarArgs() && m.getName().equals("main") || m.getName().equals("main") || m.getName().contains("$") || m.getName().contains("-")) continue;
        boolean isStatic = Modifier.isStatic(m.getModifiers());
        if (!isStatic && (receiver(c) == null || inherited(m) || parts(c) != null)) continue;
        usable.add(m);
        count.merge(m.getName(), 1, Integer::sum);
      }
      usable.sort(Comparator.comparing(Method::getName).thenComparing(m -> Arrays.toString(m.getParameterTypes())));
      String owner = c.getSimpleName();
      for (Method m : usable) {
        String symbol = owner + "." + m.getName();
        if (count.get(m.getName()) > 1) symbol += Arrays.stream(m.getParameterTypes()).map(Class::getSimpleName).collect(Collectors.joining(",", "(", ")"));
        out.add(new Function(name, symbol, m));
      }
    }
    return out;
  }

  /** Public methods of a class that no Case can call; one that only reads or writes a value of the object is not among them. */
  static List<String> uncalled(Class<?> c) {
    if (!Modifier.isPublic(c.getModifiers()) || !c.isEnum() && !c.isInterface() && receiver(c) != null && parts(c) == null) return List.of();
    try {
      Object k = Class.forName("kotlin.jvm.JvmClassMappingKt").getMethod("getKotlinClass", Class.class).invoke(null, c);
      if (!"PUBLIC".equals(String.valueOf(get(k, "kotlin.reflect.KClass", "getVisibility")))) return List.of();
    } catch (ReflectiveOperationException | RuntimeException | LinkageError x) {
      // Java, or Kotlin without its reflection library
    }
    Set<String> plain = new HashSet<>(List.of("compareTo", "copy", "values", "valueOf", "getEntries", "main"));
    for (Field f : c.getDeclaredFields()) {
      String title = Character.toUpperCase(f.getName().charAt(0)) + f.getName().substring(1);
      plain.addAll(List.of(f.getName(), "get" + title, "is" + title, "set" + title));
    }
    TreeSet<String> out = new TreeSet<>();
    for (Method m : c.getDeclaredMethods()) {
      boolean isStatic = Modifier.isStatic(m.getModifiers());
      if (!Modifier.isPublic(m.getModifiers()) || m.isSynthetic() || m.isBridge() || Modifier.isAbstract(m.getModifiers()) || inherited(m) || m.getName().contains("$") || m.getName().contains("-")) continue;
      if (isStatic && !c.isEnum() && !c.isInterface() || plain.contains(m.getName()) || m.getName().matches("component\\d+")) continue;
      out.add(m.getName());
    }
    return List.copyOf(out);
  }

  static boolean inherited(Method m) {
    try {
      Object.class.getMethod(m.getName(), m.getParameterTypes());
      return true;
    } catch (NoSuchMethodException e) {
      return false;
    }
  }

  /** What an instance method is called on: a Kotlin object, or how to create one. */
  static Object receiver(Class<?> c) {
    try {
      Field f = c.getField("INSTANCE");
      if (Modifier.isStatic(f.getModifiers()) && f.getType() == c) return f;
    } catch (NoSuchFieldException e) {
      // not a Kotlin object
    }
    if (Modifier.isAbstract(c.getModifiers())) return null;
    try {
      return c.getConstructor();
    } catch (NoSuchMethodException e) {
      return null;
    }
  }

  static void list(List<Function> functions, PrintStream out) {
    for (Function f : functions) {
      StringBuilder b = new StringBuilder("{\"owner\":" + quote(f.owner) + ",\"name\":" + quote(f.method.getName()) + ",\"symbol\":" + quote(f.symbol) + ",\"params\":[");
      String error = null;
      Type[] types = f.method.getGenericParameterTypes();
      for (int i = 0; i < types.length; i++) {
        String type = ANY;
        try {
          type = describe(types[i], 0);
          if (nullable(f.method, i)) type = orNull(type);
        } catch (Cannot e) {
          error = "parameter " + f.method.getParameters()[i].getName() + ": " + e.getMessage();
        }
        b.append(i > 0 ? "," : "").append("{\"name\":").append(quote(f.method.getParameters()[i].getName())).append(",\"type\":").append(type).append(mutable(types[i]) ? ",\"mutable\":true" : "").append(optional(f.method, i) ? ",\"optional\":true}" : "}");
      }
      String returns = ANY;
      try {
        returns = describe(f.method.getGenericReturnType(), 0);
        if (nullableResult(f.method)) returns = orNull(returns);
      } catch (Cannot e) {
        error = "result: " + e.getMessage();
      }
      b.append("],\"returns\":").append(returns);
      if (error != null) b.append(",\"error\":").append(quote(error));
      out.println(b.append("}"));
    }
    LEFT_OUT.forEach((c, methods) -> out.println("{\"owner\":" + quote(c.getName()) + ",\"name\":" + quote(c.getSimpleName()) + ",\"symbol\":" + quote(c.getSimpleName()) + ",\"params\":[],\"returns\":" + ANY + ",\"whole\":true,\"error\":"
        + quote("REWA cannot create an object of this class, so its methods are not compared: " + String.join(", ", methods)) + "}"));
  }

  static String call(Function f, Map<?, ?> line) throws Exception {
    Map<?, ?> env = (Map<?, ?>) line.get("env");
    TimeZone.setDefault(TimeZone.getTimeZone((String) env.get("zone")));
    Locale.setDefault(Locale.forLanguageTag((String) env.get("locale")));
    List<?> given = (List<?>) line.get("args");
    Type[] types = f.method.getGenericParameterTypes();
    Object[] args = new Object[types.length];
    boolean[] leftOut = new boolean[types.length];
    boolean all = true;
    try {
      if (given.size() != types.length) throw new Cannot(f.symbol + " takes " + types.length + " arguments, not " + given.size());
      for (int i = 0; i < types.length; i++) {
        String tag = tag(given.get(i));
        // A default stands for what is left out, and for null where the type has no null.
        leftOut[i] = (tag.equals("undefined") || tag.equals("null") && !nullable(f.method, i)) && optional(f.method, i);
        if (leftOut[i]) all = false;
        else args[i] = decode(given.get(i), types[i]);
      }
    } catch (Cannot e) {
      return "{\"v\":1,\"kind\":\"unbuildable\",\"reason\":" + quote(e.getMessage()) + "}";
    }
    f.method.setAccessible(true);
    int[] asked = ((List<?>) line.get("mutable")).stream().mapToInt(m -> ((BigDecimal) ((Map<?, ?>) m).get("position")).intValueExact()).toArray();
    // What the port writes for each argument before the call, to know one it leaves alone.
    String[] before = new String[args.length];
    for (int p : asked) before[p] = encode(args[p], 1);
    PrintStream console = System.out;
    ByteArrayOutputStream captured = new ByteArrayOutputStream();
    System.setOut(new PrintStream(captured, true, StandardCharsets.UTF_8));
    String outcome;
    try {
      Object on = null;
      if (!Modifier.isStatic(f.method.getModifiers())) {
        Object r = receiver(f.method.getDeclaringClass());
        on = r instanceof Field k ? k.get(null) : ((Constructor<?>) r).newInstance();
      }
      Object v = all ? f.method.invoke(on, args) : callWithout(leftOut, f.method, on, args);
      outcome = "\"kind\":\"return\",\"value\":" + encode(v, 1);
    } catch (InvocationTargetException e) {
      Throwable t = e.getCause();
      String kind = t.getClass().getSimpleName();
      outcome = "\"kind\":\"throw\",\"error\":{\"kind\":" + quote(kind.isEmpty() ? t.getClass().getName() : kind) + ",\"message\":" + quote(t.getMessage() == null ? "" : t.getMessage()) + family(t.getClass()) + "}";
    } finally {
      System.out.flush();
      System.setOut(console);
    }
    List<String> mutated = new ArrayList<>();
    for (int p : asked) {
      String after = encode(args[p], 1);
      mutated.add("{\"position\":" + p + ",\"value\":" + after + (after.equals(before[p]) ? ",\"same\":true" : "") + "}");
    }
    boolean over = captured.size() > STDOUT_CAP;
    String text = over ? "" : captured.toString(StandardCharsets.UTF_8);
    return "{\"v\":1," + outcome + ",\"stdout\":" + quote(text) + ",\"mutated\":[" + String.join(",", mutated) + "]" + (over ? ",\"stdoutOverflow\":true" : "") + "}";
  }

  public static void main(String[] argv) throws Exception {
    PrintStream out = new PrintStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), false, StandardCharsets.UTF_8);
    List<Function> functions = functions(Path.of(argv[0]));
    if (argv[1].equals("list")) {
      list(functions, out);
      out.flush();
      return;
    }
    Map<String, Function> by = new HashMap<>();
    for (Function f : functions) by.put(f.symbol, f);
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    for (String l = in.readLine(); l != null; l = in.readLine()) {
      if (l.isBlank()) continue;
      Map<?, ?> line = (Map<?, ?>) new Json(l).read();
      String symbol = (String) ((Map<?, ?>) line.get("unit")).get("symbol");
      Function f = by.get(symbol);
      if (f == null) throw new Cannot("no function " + symbol);
      out.print(call(f, line) + "\n");
      out.flush();
    }
    // Threads the program started must not keep the process alive.
    System.exit(0);
  }
}
