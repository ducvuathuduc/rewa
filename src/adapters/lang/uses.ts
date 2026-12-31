// What the text of a function says about a value nobody declared a type for: is
// it counted with, cut like a text, walked through, or asked for a name? The
// same few signs exist in every language, so one reader does for all of them.
// It only orders guesses: learn.ts calls the original to see which one is right.

import { bodyOf, stringLiterals } from "./literals.js";

export type Kind = "number" | "int" | "text" | "bool" | "list" | "map";

type Signs = Record<Kind, number>;

export interface Use {
  /** How many signs there are for each kind. */
  signs: Signs;
  /** The same for its members, when the text treats all of them at once: `sum(x)`, `", ".join(x)`. */
  members: Signs;
  /** What the code takes when a member is missing: `x.get(name, 0)`. */
  spare?: string;
  /** It is a Map of JavaScript, not an object with any names. */
  keyed?: boolean;
  /** The text asks whether it is null. */
  orNull: boolean;
  /** Names that are read from it as from a record. */
  fields: Map<string, Field>;
  /** Expressions that stand for one of its members. */
  items: Place[];
  /** Names that are read from every member: array_column($rows, "price"). */
  columns: string[];
  /** Texts that it is compared with: `mode == "fast"`, `mode not in (None, "slow")`. */
  texts: string[];
  /** It goes on as a whole to where this text says nothing about it: into a library, a copy or another object. */
  handedOn?: boolean;
  /** It is read as a regular expression, or is a part of one. */
  pattern?: boolean;
}

export interface Field {
  place: Place;
  /** Written as a name (`:price`, `.price`) and not as a text. */
  symbol: boolean;
  /** The text asks whether it is there. */
  optional: boolean;
  /** What the code takes when it is missing. */
  spare?: string;
}

/** An expression and the text of the function it stands in. */
export interface Place {
  expr: string;
  scope: string;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** An expression that is not a part of a longer name or a member of something else. */
const alone = (expr: string): string => `(?<![\\w$@>:]|(?<!\\.)\\.)${esc(expr)}(?![\\w$(])`;
const count = (text: string, pattern: string, flags = "g"): number => [...text.matchAll(new RegExp(pattern, flags))].length;

/** Methods, by what they are methods of. `length` and `count` say nothing: texts and lists have them. */
const TEXT_METHODS =
  "split|rsplit|strip|lstrip|rstrip|lower|upper|replace|startswith|endswith|encode|isdigit|isalpha|isalnum|isnumeric|isspace|isupper|islower|title|capitalize|casefold|zfill|splitlines|partition|rpartition|ljust|rjust|center|expandtabs|swapcase|removeprefix|removesuffix|" +
  "downcase|upcase|gsub!?|sub!?|tr|start_with\\?|end_with\\?|chars|each_char|bytes|to_sym|match\\??|scan|chomp|chop|squeeze|unpack1?|hex|lines|ord|swapcase|each_line|force_encoding|unicode_normalize|" +
  "trim|trimStart|trimEnd|toLowerCase|toUpperCase|startsWith|endsWith|charAt|charCodeAt|codePointAt|padStart|padEnd|substring|substr|localeCompare|normalize|repeat|matchAll|replaceAll|search";
const LIST_METHODS =
  "append|extend|insert|sort|reverse|push|pop|unshift|shift|map|filter|reduce|forEach|each|each_with_index|each_with_object|each_slice|each_cons|inject|flatten|flat|flatMap|flat_map|compact|sum|first|last|join|collect|select|reject|sort_by|group_by|min_by|max_by|partition|zip|every|some|find|findIndex|splice|concat|sample|shuffle|uniq|take|drop|transpose|combination|tally|to_set";
const MAP_METHODS = "items|keys|values|setdefault|update|each_pair|transform_values|transform_keys|key\\?|has_key\\?|fetch|dig|merge|merge!|to_a|entries|has|set|popitem|delete_if|each_key|each_value";
const NUMBER_METHODS = "round|floor|ceil|abs|times|upto|downto|step|zero\\?|positive\\?|negative\\?|even\\?|odd\\?|divmod|fdiv|to_r|toFixed|toPrecision|is_integer|clamp|pred|succ|nan\\?";
const INT_METHODS = "times|upto|downto|even\\?|odd\\?|chr|bit_length|digits|gcd|lcm|pred|succ";

/** Functions, by what the argument at a place is. The place is counted from 0; -1 is any. */
const FUNCTIONS: readonly [Kind, RegExp, number][] = [
  ["text", /^(?:strlen|strtolower|strtoupper|trim|ltrim|rtrim|substr|substr_count|ucfirst|ucwords|lcfirst|strpos|stripos|strrpos|strrev|str_split|str_pad|str_repeat|str_contains|str_starts_with|str_ends_with|nl2br|htmlspecialchars|htmlentities|strip_tags|addslashes|json_decode|md5|sha1|crc32|strtotime|ctype_\w+|mb_\w+|iconv\w*|urlencode|urldecode|rawurlencode|base64_encode|base64_decode|parse_url|wordwrap|sprintf|strtr|strstr|strrchr|ucwords|similar_text|levenshtein|soundex|metaphone|unserialize|hash)$/, 0],
  ["text", /^(?:explode|preg_match|preg_match_all|preg_split|re\.(?:match|search|fullmatch|findall|finditer|split))$/, 1],
  ["text", /^(?:str_replace|str_ireplace|preg_replace|preg_replace_callback|re\.sub|re\.subn)$/, 2],
  ["text", /^(?:json\.loads|ord|int|float|Decimal|Integer|Float|Number|parseInt|parseFloat|JSON\.parse|JSON\.load|Date\.parse|DateTime\.parse|Time\.parse|datetime\.strptime|datetime\.fromisoformat|date\.fromisoformat|unicodedata\.\w+|html\.escape|shlex\.split|urlparse|encodeURIComponent|decodeURIComponent)$/, 0],
  ["number", /^(?:abs|round|floor|ceil|sqrt|intdiv|fmod|number_format|math\.\w+|Math\.\w+|pow|divmod|is_nan|cos|sin|log|log10|exp|Rational)$/, -1],
  ["int", /^(?:range|chr|bin|hex|oct|dechex|decbin|bindec|str_repeat_count|intdiv)$/, -1],
  ["list", /^(?:sum|sorted|enumerate|zip|any|all|reversed|array_sum|array_product|array_filter|array_values|array_slice|array_unique|array_reverse|array_merge|array_push|array_pop|array_shift|array_unshift|array_column|array_chunk|array_fill|usort|sort|rsort|uasort|end|reset|statistics\.\w+|Array\.from|Array\.isArray|Counter|deque|array_reduce)$/, 0],
  ["list", /^(?:array_map|implode|in_array|map|filter|reduce|functools\.reduce)$/, 1],
  ["list", /^join$/, 0],
  ["map", /^(?:json\.dumps|json_encode|JSON\.stringify)$/, 0],
  ["map", /^(?:array_keys|ksort|krsort|asort|arsort|array_flip|http_build_query|Object\.(?:keys|values|entries|assign)|array_walk)$/, 0],
  ["map", /^(?:array_key_exists)$/, 1],
];

/** What the members are when a function or a method takes them all. */
const OF_MEMBERS: readonly [Kind, RegExp][] = [
  ["text", /^(?:join|implode|preg_grep)$/],
  ["number", /^(?:sum|array_sum|array_product|fsum|mean|median|statistics\.\w+)$/],
  ["list", /^(?:flatten|flat|flat_map|flatMap|from_iterable|transpose|to_h|array_merge)$/],
];

/** Calls whose first argument is a regular expression. A text of JavaScript makes one of what `match` gets. */
const OF_PATTERN = /^(?:re\.(?:compile|search|match|fullmatch|sub|subn|split|findall|finditer)|RegExp)$/;
const OF_PATTERN_IN_SCRIPT = /^(?:match|matchAll|search)$/;

/** Methods after which a block still gets the same members. */
const SAME = /^(?:select|filter|reject|sort|sort_by|reverse|uniq|first|last|take|drop|compact|each_with_index|with_index|lazy|to_a|dup|slice|values|sorted|concat|toSorted|toReversed)$/;

/** Reads what stands between the bracket at `open` and the one that closes it, cut at the commas. */
export function argumentsAt(text: string, open: number): { args: string[]; end: number } {
  const args: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const end = closing(text, i);
      if (end < 0) continue;
      i = end;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (--depth > 0) continue;
      if (text.slice(from, i).trim() !== "") args.push(text.slice(from, i).trim());
      return { args, end: i };
    } else if (c === "," && depth === 1) {
      args.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  return { args, end: text.length };
}

/** The end of the text that starts at `i`, on the same line; -1 for a quote that is no text. */
function closing(text: string, i: number): number {
  for (let j = i + 1; j < text.length && text[j] !== "\n"; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === text[i]) return j;
  }
  return -1;
}

/** Whether a text shows the value: "#{x}", `${x}`, f"{x}" and "$x". */
function printed(scope: string, expr: string): boolean {
  for (const m of scope.matchAll(new RegExp(`(?<![\\w$])${esc(expr)}(?!\\w)`, "g"))) {
    const line = scope.slice(scope.lastIndexOf("\n", m.index) + 1, m.index);
    let quote: string | undefined;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\") i++;
      else if (quote === undefined ? /["'`]/.test(line[i]!) : line[i] === quote) quote = quote === undefined ? line[i] : undefined;
    }
    if (quote !== undefined && (expr.startsWith("$") ? quote === '"' : /\{\s*$/.test(line))) return true;
  }
  return false;
}

/** The call that the place `at` is an argument of. */
function callAround(text: string, at: number): { name: string; args: string[]; index: number } | undefined {
  let depth = 0;
  for (let i = at - 1; i >= 0 && at - i < 600; i--) {
    const c = text[i]!;
    if (")]}".includes(c)) depth++;
    else if ("([{".includes(c)) {
      if (depth-- > 0) continue;
      const name = c === "(" ? /([\w$][\w$.:]*[?!]?)\s*$/.exec(text.slice(Math.max(0, i - 80), i))?.[1] : undefined;
      if (name === undefined) return undefined;
      const { args } = argumentsAt(text, i);
      return { name, args, index: argumentsAt(`${text.slice(i, at)})`, 0).args.length - (/,\s*$/.test(text.slice(i, at)) || text.slice(i + 1, at).trim() === "" ? 0 : 1) };
    }
  }
  return undefined;
}

/** The parameters of a function without a name: `lambda x:`, `|x|`, `x =>`, `function ($x)` and `fn($x)`. */
function closure(text: string): { params: string[]; body: string } | undefined {
  const m =
    /^lambda\s+([^:]+):/.exec(text) ??
    /^(?:static\s+)?(?:async\s+)?(?:function|fn)\s*\w*\s*\(([^)]*)\)/.exec(text) ??
    /^(?:async\s+)?\(([^)]*)\)\s*=>/.exec(text) ??
    /^(?:async\s+)?([\w$]+)\s*=>/.exec(text) ??
    /^(?:\{|do\b)\s*\|([^|]*)\|/.exec(text);
  return m === null ? undefined : { params: m[1]!.split(",").map((p) => p.replace(/\s*[=:].*$/, "").replace(/^[&\s\w?\\]*(?=\$)/, "").trim()).filter(Boolean), body: text };
}

/** Which parameter of a function given to `name` is a member of the list: the second one when the first one collects. */
const memberAt = (name: string): number => (/(?:^|\.)(?:reduce|inject|array_reduce)$/.test(name) ? 1 : 0);

/** The names of the parameters of the function that a text starts with. */
export function parametersOf(definition: string): { name: string; given?: string }[] {
  const open = definition.indexOf("(");
  const line = definition.indexOf("\n");
  if (open < 0 || (line >= 0 && open > line)) return [];
  return argumentsAt(definition, open).args.map((p) => {
    const m = /^(?:[*&\s]|\.\.\.)*(?:[\w\\|?]+\s+)?(\$?[A-Za-z_][\w$]*)\s*(?::(?!:)\s*([^=]*))?(?:=\s*([\s\S]*))?$/.exec(p);
    // `limit: 10` in Ruby is a name and what it is when it is left out.
    const given = m?.[3] ?? (m?.[2] !== undefined && /^(?:["'[{\d-]|nil$|true$|false$)/.test(m[2].trim()) ? m[2] : undefined);
    return { name: m?.[1] ?? p, ...(given === undefined ? {} : { given: given.trim() }) };
  });
}

const none = (): Signs => ({ number: 0, int: 0, text: 0, bool: 0, list: 0, map: 0 });
export const noUse = (): Use => ({ signs: none(), members: none(), orNull: false, fields: new Map(), items: [], columns: [], texts: [] });

/** Adds what another place says about the same value. */
export function join(use: Use, more: Use): void {
  for (const kind of Object.keys(use.signs) as Kind[]) {
    use.signs[kind] += more.signs[kind];
    use.members[kind] += more.members[kind];
  }
  use.orNull ||= more.orNull;
  use.spare ??= more.spare;
  use.keyed ||= more.keyed ?? false;
  use.handedOn ||= more.handedOn ?? false;
  use.pattern ||= more.pattern ?? false;
  for (const [name, f] of more.fields) if (!use.fields.has(name)) use.fields.set(name, f);
  use.items.push(...more.items);
  use.columns.push(...more.columns);
  use.texts.push(...more.texts);
}

/** A value written out in the code: what stands after `??`, `||` and in `x.get(name, 0)`. */
const PLAIN = "(?:-?\\d[\\d_.]*|[\"'][^\"'\\n]*[\"']|\\[\\]|\\{\\}|true\\b|false\\b|True\\b|False\\b)";

/** The text around a function. */
export interface Program {
  text: string;
  /** JavaScript, where `x.name` reads a property. */
  script: boolean;
}

/** The text of the function behind a call, also of the constructor behind `new Range(x)` and `Range(x)`. */
function calledText(text: string, name: string): string | undefined {
  const last = name.split(".").at(-1)!;
  const at = /^[A-Z]/.test(last) ? new RegExp(`\\bclass\\s+${esc(last)}\\b`).exec(text)?.index : undefined;
  const made = at === undefined ? null : /^[ \t]*(constructor\s*\(|def\s+__init__\s*\(\s*\w+\s*,?)/m.exec(text.slice(at));
  if (at === undefined || made === null) return bodyOf(text, last);
  // The object itself is no argument of the call.
  const [first, ...rest] = text.slice(at + made.index).split("\n");
  const deep = first!.length - first!.trimStart().length;
  const end = rest.findIndex((l) => l.trim() !== "" && l.length - l.trimStart().length <= deep && !/^\s*[)\]}]/.test(l));
  return [first!.replace(/(__init__\s*\()\s*\w+\s*,?/, "$1"), ...rest.slice(0, end < 0 ? undefined : end)].join("\n");
}

/** Everything that a program says about the value of an expression in one of its functions. */
export function useOf(place: Place, program: Program, seen: Set<string> = new Set(), depth = 0): Use {
  const use = noUse();
  const key = `${place.expr}\0${place.scope.slice(0, 80)}`;
  if (seen.has(key) || depth > 6) return use;
  seen.add(key);
  const { scope, expr } = place;
  const E = alone(expr);
  const sign = (kind: Kind, n: number): void => void (use.signs[kind] += n);
  const also = (other: Place): void => join(use, useOf(other, program, seen, depth + 1));
  const item = (e: string, inside = scope): void => void (use.items.some((p) => p.expr === e && p.scope === inside) || e === expr || use.items.push({ expr: e, scope: inside }));

  // Arithmetic and comparisons.
  const num = "-?\\d[\\d_.]*";
  sign("number", count(scope, `${E}\\s*(?:\\*\\*?|/(?![/*])|-(?![->=]))\\s*[\\w$(@]|[\\w$)\\]]\\s*(?:\\*\\*?|(?<!/)/(?!/)|-)\\s*${E}|${E}\\s*(?:[<>]=?|[=!]==?)\\s*${num}|${num}\\s*(?:[<>]=?|[=!]==?)\\s*${E}|${E}\\s*\\+\\s*${num}|${num}\\s*\\+\\s*${E}|${E}\\s*[-+*/]=|(?:-|\\+)=\\s*${E}|${E}(?:\\+\\+|--)`));
  sign("int", count(scope, `${E}\\s*(?:%|//|<<|>>|&(?!&|\\.))\\s*[\\w$(]|\\[[^\\]\\n]*:\\s*${E}\\s*\\]|\\[\\s*${E}\\s*:[^\\]\\n]*\\]|\\brange\\([^)\\n]*${E}`));
  // Texts.
  const quoted = `(?:"[^"\\n]*"|'[^'\\n]*')`;
  sign("text", 2 * count(scope, `${E}\\s*(?:\\?\\.|&\\.|\\.|->)\\s*(?:${TEXT_METHODS})(?![\\w?!])`));
  sign("text", 2 * count(scope, `${E}\\s*[=!]==?\\s*${quoted}|${quoted}\\s*[=!]==?\\s*${E}|${E}\\s*=~|${E}\\s+(?:not\\s+)?in\\s*[\\[({]\\s*${quoted}|\\b(?:case|match|switch)\\b\\s*\\(?\\s*${E}\\s*\\)?\\s*[:{\\n][\\s\\S]{0,40}?\\b(?:case|when)\\s+${quoted}`));
  for (const m of scope.matchAll(new RegExp(`${E}\\s*[=!]==?\\s*(${quoted})|(${quoted})\\s*[=!]==?\\s*${E}|${E}\\s+(?:not\\s+)?in\\s*[\\[({]([^\\])}]*)`, "g"))) use.texts.push(...stringLiterals(m[1] ?? m[2] ?? m[3]!));
  sign("text", count(scope, `${quoted}\\s*[+.]\\s*${E}|${E}\\s*[+.]\\s*${quoted}|\\bin\\s+${E}\\s*(?::|\\)|and|or)(?=\\s*(?:#|$))`, "gm") > 0 ? 1 : 0);
  sign("text", printed(scope, expr) ? 1 : 0);
  // A key of a table that is written out with texts as keys: { "new": 1 }.get(x), LABELS[x].
  const label = program.script ? `(?:["']|[{,]\\s*\\w+)` : `["']`;
  sign("text", 2 * count(scope, `${label}\\s*(?::|=>)[^{}\\[\\]]*[}\\]]\\s*\\)?\\s*(?:\\.(?:get|fetch)\\(|\\[)\\s*${E}`));
  for (const m of scope.matchAll(new RegExp(`([$\\w]+)(?:\\[|\\.(?:get|fetch|has|key\\?|has_key\\?|include\\?)\\(|\\.hasOwnProperty\\()\\s*${E}|${E}\\s+(?:not\\s+)?in\\s+(\\w+)`, "g"))) {
    if (new RegExp(`(?<![\\w$])${esc(m[1] ?? m[2]!)}\\s*(?::[^=\\n]*)?=\\s*(?:new\\s+\\w+\\()?[\\[{(]+\\s*(?:["']${program.script ? "|\\w+\\s*:" : ""})`).test(program.text)) sign("text", 2);
  }
  // Yes or no.
  sign("bool", count(scope, `\\bempty\\(\\s*${E}\\s*\\)|\\b(?:if|elsif|elif|unless|while|not|and|or)\\s*\\(?\\s*!?\\s*${E}\\s*(?=\\)|:|\\n|&&|\\|\\||\\band\\b|\\bor\\b|\\belse\\b|\\bthen\\b)|!\\s*${E}|${E}\\s*\\?(?![.?:])|${E}\\s*[=!]==?\\s*(?:true|false|True|False)\\b|\\bif\\s+${E}\\s*(?:else\\b|$)`, "gm"));
  // Lists and maps.
  sign("list", count(scope, `${E}\\s*(?:\\?\\.|&\\.|\\.)\\s*(?:${LIST_METHODS})(?![\\w?!])|\\bfor\\b[^\\n:]{0,80}\\b(?:in|of)\\s+${E}|\\bforeach\\s*\\(\\s*${E}\\s+as\\b|[[(,]\\s*(?:\\*|\\.\\.\\.)${E}`));
  sign("map", 2 * count(scope, `${E}\\s*(?:\\?\\.|&\\.|\\.)\\s*(?:${MAP_METHODS})(?![\\w?!])|\\bforeach\\s*\\(\\s*${E}\\s+as\\s+\\$\\w+\\s*=>`));
  sign("number", count(scope, `${E}\\s*(?:\\?\\.|&\\.|\\.)\\s*(?:${NUMBER_METHODS})(?![\\w?!])`));
  sign("int", count(scope, `${E}\\s*(?:\\?\\.|&\\.|\\.)\\s*(?:${INT_METHODS})(?![\\w?!])`));
  // Null.
  use.orNull = new RegExp(`${E}\\s*(?:is\\s+(?:not\\s+)?None\\b|[=!]==?\\s*(?:null|nil|None|undefined)\\b|\\.nil\\?|\\?\\?|\\?\\.|&\\.)|\\b(?:null|nil|None)\\s*[=!]==?\\s*${E}|\\b(?:is_null|isset)\\s*\\(\\s*${E}\\s*\\)|(?:return|=)\\s*[^\\n]*${E}\\s*(?:\\|\\||\\bor\\b)`, "m").test(scope);

  // Names read from a record: x["name"], x[:name], x.get("name"), x.name in JavaScript.
  const reads = new RegExp(`${E}\\s*(?:\\?\\.)?(?:\\[\\s*(?:(["'])([^"'\\]\\n]+)\\1|:(\\w+))\\s*\\]|\\.(get|fetch|dig|key\\?|has_key\\?|pop)\\(\\s*(?:(["'])([^"'\\n]+)\\5|:(\\w+))${program.script ? "|\\.([A-Za-z_$][\\w$]*)(?!\\s*\\(|[\\w$])" : ""})`, "g");
  for (const m of scope.matchAll(reads)) {
    const name = m[2] ?? m[3] ?? m[6] ?? m[7] ?? m[8]!;
    if (m[8] !== undefined && /^(?:length|size|constructor|prototype)$/.test(name)) continue;
    const after = scope.slice(m.index + m[0].length);
    // `out["next"] = page` writes it.
    if (m[4] === undefined && /^\s*=(?![=~>])/.test(after)) continue;
    const symbol = (m[3] ?? m[7] ?? m[8]) !== undefined;
    const optional = m[4] !== undefined && m[4] !== "dig" && (m[4] !== "fetch" || /^\s*[,)]\s*[^\s)]/.test(after)) || /^\s*(?:\?\?|\?\.|\|\||&\.|\bor\b|\.nil\?|is\s+(?:not\s+)?None|[=!]==?\s*(?:null|nil|None|undefined))/.test(after);
    const spare = new RegExp(m[4] === undefined ? `^\\s*(?:\\?\\?|\\|\\||\\bor\\b)\\s*(${PLAIN})` : `^\\s*,\\s*(${PLAIN})`).exec(after)?.[1];
    const known = use.fields.get(name);
    if (known === undefined) use.fields.set(name, { place: { expr: m[4] === undefined ? m[0] : scope.slice(m.index, argumentsAt(scope, m.index + m[0].indexOf("(")).end + 1), scope }, symbol, optional, ...(spare === undefined ? {} : { spare }) });
    else {
      known.optional ||= optional;
      if (spare !== undefined) known.spare ??= spare;
    }
  }
  // x.get(name, 0) and x[name] ?? 0: what a member is.
  const spare = new RegExp(`${E}(?:\\.(?:get|fetch)\\(\\s*[\\w$.]+\\s*,\\s*|\\[\\s*[\\w$.]+\\s*\\]\\s*(?:\\?\\?|\\|\\|)\\s*)(${PLAIN})`).exec(scope)?.[1];
  if (spare !== undefined) {
    use.spare ??= spare;
    sign("map", 2);
  }
  for (const m of scope.matchAll(new RegExp(`(["'])(\\w+)\\1\\s+(?:not\\s+)?in\\s+${E}|\\b(?:isset|empty)\\s*\\(\\s*${E}\\[(["'])(\\w+)\\3|\\barray_key_exists\\s*\\(\\s*(["'])(\\w+)\\5\\s*,\\s*${E}|${E}\\.hasOwnProperty\\(\\s*(["'])(\\w+)\\7|\\bhasOwn\\(\\s*${E}\\s*,\\s*(["'])(\\w+)\\9`, "g"))) {
    const name = m[2] ?? m[4] ?? m[6] ?? m[8] ?? m[10]!;
    const known = use.fields.get(name);
    if (known === undefined) use.fields.set(name, { place: { expr: `${expr}["${name}"]`, scope }, symbol: false, optional: true });
    else known.optional = true;
  }
  // const { name, price } = x
  for (const m of scope.matchAll(new RegExp(`\\{([^{}\\n]*)\\}\\s*=\\s*${E}`, "g"))) {
    for (const part of m[1]!.split(",")) {
      const name = /^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([\w$]+))?\s*(?:(=)\s*(.*))?/.exec(part);
      const spare = new RegExp(`^${PLAIN}`).exec(name?.[4] ?? "")?.[0];
      if (name !== null && !use.fields.has(name[1]!)) use.fields.set(name[1]!, { place: { expr: name[2] ?? name[1]!, scope }, symbol: true, optional: name[3] !== undefined, ...(spare === undefined ? {} : { spare }) });
    }
  }

  // Members: the variable of a loop, the parameter of a function given with it, and x[0].
  const view = `(?:(?:sorted|reversed|list|set|tuple|iter|enumerate|zip|array_values|array_reverse|Array\\.from)\\(\\s*)*`;
  for (const m of scope.matchAll(new RegExp(`\\bfor\\s*\\(?\\s*(?:const|let|var)?\\s*\\(?([\\w$]+)(?:\\s*,\\s*\\(?([\\w$]+))?\\)?\\s+(?:in|of)\\s+(${view})${E}(\\.(?:items|each_pair|entries)\\(\\))?`, "g"))) {
    if (m[4] !== undefined && m[2] !== undefined) {
      sign("map", 2);
      item(m[2]);
    } else item(m[3]!.includes("enumerate") && m[2] !== undefined ? m[2] : m[1]!);
  }
  for (const m of scope.matchAll(new RegExp(`\\bforeach\\s*\\(\\s*${E}\\s+as\\s+(?:\\$\\w+\\s*=>\\s*)?&?(\\$\\w+)`, "g"))) item(m[1]!);
  for (const m of scope.matchAll(new RegExp(E, "g"))) {
    let at = m.index + m[0].length;
    // x.select { |y| … }.map { |z| … }
    for (;;) {
      const step = /^\s*(?:\?\.|&\.|\.)\s*([A-Za-z_]\w*[?!]?)/.exec(scope.slice(at, at + 200));
      if (step === null) break;
      const method = step[1]!;
      at += step[0].length;
      for (const [kind, called] of OF_MEMBERS) if (called.test(method)) use.members[kind] += 2;
      const given: string[] = [];
      if (scope[at] === "(") {
        const { args, end } = argumentsAt(scope, at);
        given.push(...args);
        at = end + 1;
      }
      const block = /^\s*(?=\{|do\b)/.exec(scope.slice(at, at + 40));
      if (block !== null) given.push(scope.slice(at + block[0].length, at + 4000));
      for (const g of given) {
        const f = closure(g.trim());
        if (f === undefined) {
          // `items.sum { it[:price] }` in Ruby.
          const alone = block !== null && g === given.at(-1) ? /^\{[^{}|]*?\b(it|_1)\b/.exec(g)?.[1] : undefined;
          if (alone !== undefined) item(alone);
          continue;
        }
        const pair = f.params.length > 1 && /^(?:each|each_pair|map|select|reject|filter_map|to_h|sum|any\?|all\?|find|count|min_by|max_by|sort_by|flat_map)$/.test(method) && block !== null;
        if (pair) sign("map", 2);
        const name = f.params[pair ? 1 : memberAt(method)];
        if (name !== undefined && !(pair && name.startsWith("("))) item(name);
        if (/^(?:sort|toSorted|max|min|usort)$/.test(method) && f.params[1] !== undefined) item(f.params[1]);
      }
      if (block !== null || !SAME.test(method)) break;
    }
    const call = callAround(scope, m.index);
    if (call === undefined) continue;
    const name = call.name.replace(/^.*?([A-Z]\w*\.\w+|re\.\w+|math\.\w+|json\.\w+|[\w$]+[?!]?)$/, "$1");
    if (call.index === 0 && (OF_PATTERN.test(name) || (program.script && OF_PATTERN_IN_SCRIPT.test(name)))) use.pattern = true;
    if (call.args[call.index] === expr) {
      for (const [kind, called, where] of FUNCTIONS) if (called.test(name) && (where === -1 || where === call.index)) sign(kind, 2);
      for (const [kind, called] of OF_MEMBERS) if (called.test(name)) use.members[kind] += 2;
      // `len(x)`, `count($x)`: a list more often than a text.
      if (/^(?:len|count|sizeof|max|min)$/.test(name) && call.args.length === 1) sign("list", 1);
      const defined = calledText(program.text, name);
      const param = defined === undefined ? undefined : parametersOf(defined)[call.index]?.name;
      if (param === undefined) use.handedOn = true;
      if (defined !== undefined && param !== undefined && defined !== scope) also({ expr: param, scope: defined });
    }
    if (call.args[call.index] === expr || new RegExp(`^${esc(expr)}(?:\\.values\\(\\)|\\[[^\\]]*\\])$`).test(call.args[call.index] ?? "")) {
      for (const a of call.args) {
        const f = closure(a.replace(/^\w+\s*=\s*/, ""));
        const member = f?.params[memberAt(name)];
        if (member !== undefined) item(member);
        if (/^(?:usort|uasort)$/.test(name) && f?.params[1] !== undefined) item(f.params[1]);
      }
      const column = /^array_column$/.test(name) ? /^(["'])(\w+)\1$/.exec(call.args[1] ?? "")?.[2] : undefined;
      if (column !== undefined) use.columns.push(column);
    }
  }
  for (const m of scope.matchAll(new RegExp(`${E}(?:\\[\\s*(?:-?\\d+|[ijkn]|\\$i|\\w*(?:idx|index)|len\\([^\\]]*|\\w+\\s*[-+]\\s*1)\\s*\\]|\\.(?:first|last)(?![\\w(]))`, "g"))) item(m[0]);

  // The same value under another name.
  for (const m of scope.matchAll(new RegExp(`(?:^|[\\s;{(])(?:const|let|var|my)?\\s*(\\$?[A-Za-z_]\\w*)\\s*:?=\\s*(?:(?:list|sorted|tuple|dict|copy|deepcopy|reversed|Array|array_values)\\(\\s*)?${E}\\s*(?=$|;|\\)|\\bor\\b|\\|\\||\\?\\?|\\?:|\\.(?:dup|copy\\(\\)|slice\\(\\)|clone)\\b)`, "gm"))) {
    if (m[1] !== expr) also({ expr: m[1]!, scope });
  }
  // What a constructor keeps for the methods: `this.name = name`, `self.name = name or ""`.
  for (const m of scope.matchAll(new RegExp(`(?<![\\w$.])((?:this|self)\\.[A-Za-z_$][\\w$]*)\\s*(?::[^=\\n]*)?=\\s*${E}\\s*(?=$|;|\\bor\\b|\\|\\||\\?\\?)`, "gm"))) also({ expr: m[1]!, scope: program.text });
  if (use.items.length > 0) sign("list", 1);
  // [].concat(...x) makes one list of many.
  use.members.list += 2 * count(scope, `\\bconcat(?:\\(\\s*\\.\\.\\.|\\.apply\\([^,\\n]*,\\s*)${E}`);
  if (new RegExp(`(?:\\.\\.\\.|\\*\\*)${E}|[\\w$)\\]](?:\\.\\w+|\\[[^\\]\\n]*\\])\\s*=\\s*${E}|${E}\\s*\\[\\s*[\\w$.]*[A-Za-z_$][\\w$.]*\\s*\\]|\\bin\\s+${E}|${E}\\.hasOwnProperty\\(\\s*[^"'\\s]`).test(scope)) use.handedOn = true;
  use.keyed = program.script && new RegExp(`${E}\\.(?:get|has|set|size|delete|clear)\\b`).test(scope);
  return use;
}

/** Methods that values with a form have in JavaScript. */
const OF_VALUES: ReadonlySet<string> = new Set([String, Array, Object, Number, Boolean, Map, Set, Date, RegExp, Function, Uint8Array, Promise].flatMap((c) => Object.getOwnPropertyNames(c.prototype)));

/**
 * What a parameter of JavaScript is when no plain value can stand for it: a function that the code calls, or an object
 * with methods of its own, such as the answer of a web server. Undefined when the code asks what it got, or gives the
 * name to something else.
 */
export function formlessIn({ expr, scope }: Place): "a function" | { methods: string[] } | undefined {
  const E = alone(expr);
  if (new RegExp(`${E}\\s*(?:=(?![=>])|instanceof\\b|\\|\\|=|\\?\\?=)`).test(scope)) return undefined;
  if (new RegExp(`(?<![\\w$.])${esc(expr)}\\s*(?:\\?\\.)?\\(|typeof\\s+${esc(expr)}\\s*[!=]==?\\s*["'\\x60]function`).test(scope)) return "a function";
  const called = new Set([...scope.matchAll(new RegExp(`${E}\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(`, "g"))].map((m) => m[1]!));
  // `if (x.format) x.format()` works with a value that has no such method.
  const methods = [...called].filter((m) => !OF_VALUES.has(m) && !new RegExp(`${E}\\s*(?:\\?\\.|\\.)\\s*${esc(m)}(?![\\w$]|\\s*\\()`).test(scope));
  return methods.length > 0 ? { methods } : undefined;
}
