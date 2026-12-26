// Rust port of compare-versions (https://github.com/omichelsen/compare-versions, commit a18f085).
// Copyright (c) 2015-2023 Ole Michelsen. MIT License; see the original LICENSE file.
//
// The original uses regular expressions; std has none, so the patterns are hand-written
// matchers with the same results (documented next to each one). Thrown JavaScript errors are
// `Err((constructor name, message))`.

/// A thrown JavaScript error: (constructor name, message).
pub type JsError = (&'static str, String);

/// A JavaScript value, for the `*_value` entry points that accept non-string arguments.
#[derive(Clone, Debug, PartialEq)]
pub enum JsValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    BigInt(String),
    String(String),
    Array(Vec<JsValue>),
    Object(Vec<(String, JsValue)>),
    Function,
}

impl JsValue {
    /// JavaScript `typeof`.
    pub fn type_of(&self) -> &'static str {
        match self {
            JsValue::Undefined => "undefined",
            JsValue::Bool(_) => "boolean",
            JsValue::Number(_) => "number",
            JsValue::BigInt(_) => "bigint",
            JsValue::String(_) => "string",
            JsValue::Function => "function",
            JsValue::Null | JsValue::Array(_) | JsValue::Object(_) => "object",
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            JsValue::String(s) => Some(s),
            _ => None,
        }
    }
}

fn error(msg: String) -> JsError {
    ("Error", msg)
}
fn type_error(msg: &str) -> JsError {
    ("TypeError", msg.to_string())
}

// ---------------------------------------------------------------------------
// JavaScript helpers: \s, trim, parseInt(s, 10), String(number), UTF-16 ordering.

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2028}' | '\u{2029}' | '\u{202f}'
            | '\u{205f}' | '\u{3000}' | '\u{feff}'
    ) || ('\u{2000}'..='\u{200a}').contains(&c)
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// parseInt(s, 10); None for NaN.
fn parse_int10(s: &str) -> Option<f64> {
    let s = s.trim_start_matches(is_js_space);
    let (neg, rest) = match s.as_bytes().first() {
        Some(b'-') => (true, &s[1..]),
        Some(b'+') => (false, &s[1..]),
        _ => (false, s),
    };
    let n = rest.bytes().take_while(u8::is_ascii_digit).count();
    if n == 0 {
        return None;
    }
    let v: f64 = rest[..n].parse().unwrap_or(f64::INFINITY);
    Some(if neg { -v } else { v })
}

/// String(n) for a JavaScript number.
fn number_to_string(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f == 0.0 {
        return "0".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if f < 0.0 {
        return format!("-{}", number_to_string(-f));
    }
    let e = format!("{:e}", f); // shortest round-trip digits: d[.ddd]e<exp>
    let (mant, exp) = e.split_once('e').unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let exp: i32 = exp.parse().unwrap();
    let k = digits.len() as i32;
    let n = exp + 1;
    if k <= n && n <= 21 {
        return digits + &"0".repeat((n - k) as usize);
    }
    if 0 < n && n <= 21 {
        return format!("{}.{}", &digits[..n as usize], &digits[n as usize..]);
    }
    if -6 < n && n <= 0 {
        return format!("0.{}{}", "0".repeat((-n) as usize), digits);
    }
    let sign = if n - 1 < 0 { '-' } else { '+' };
    let abs = (n - 1).abs();
    if k == 1 {
        format!("{}e{}{}", digits, sign, abs)
    } else {
        format!("{}.{}e{}{}", &digits[..1], &digits[1..], sign, abs)
    }
}

fn compare_utf16(a: &str, b: &str) -> i32 {
    match a.encode_utf16().cmp(b.encode_utf16()) {
        std::cmp::Ordering::Less => -1,
        std::cmp::Ordering::Equal => 0,
        std::cmp::Ordering::Greater => 1,
    }
}

// ---------------------------------------------------------------------------
// src/utils.ts

/// The five capture groups of `semver` (major, minor, patch, fourth, prerelease); None = unmatched.
type Groups = [Option<String>; 5];

fn is_wild_or_digits(s: &str) -> bool {
    matches!(s, "x" | "X" | "*") || (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

fn is_ident_list(s: &str) -> bool {
    // [\da-z\-]+(?:\.[\da-z\-]+)* with /i (ASCII only in non-unicode JavaScript regexps)
    !s.is_empty() && s.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

/// /^[v^~<>=]*?(\d+)(?:\.([x*]|\d+)(?:\.([x*]|\d+)(?:\.([x*]|\d+))?(?:-(PR))?(?:\+BUILD)?)?)?$/i
/// The prefix is the run of v V ^ ~ < > = before the first digit; segments are split on '.'
/// up to the first '-' or '+' after the patch segment.
fn semver_match(s: &str) -> Option<Groups> {
    let body = s.trim_start_matches(|c| matches!(c, 'v' | 'V' | '^' | '~' | '<' | '>' | '='));
    let major_len = body.bytes().take_while(u8::is_ascii_digit).count();
    if major_len == 0 {
        return None;
    }
    let mut g: Groups = [Some(body[..major_len].to_string()), None, None, None, None];
    let rest = &body[major_len..];
    if rest.is_empty() {
        return Some(g);
    }
    let rest = rest.strip_prefix('.')?;
    // Without a patch segment nothing may follow the minor segment.
    let seg_end = rest.find(['.', '-', '+']).unwrap_or(rest.len());
    let minor = &rest[..seg_end];
    if !is_wild_or_digits(minor) {
        return None;
    }
    g[1] = Some(minor.to_string());
    let rest = &rest[seg_end..];
    if rest.is_empty() {
        return Some(g);
    }
    let rest = rest.strip_prefix('.')?;
    let seg_end = rest.find(['.', '-', '+']).unwrap_or(rest.len());
    let patch = &rest[..seg_end];
    if !is_wild_or_digits(patch) {
        return None;
    }
    g[2] = Some(patch.to_string());
    let mut rest = &rest[seg_end..];
    if let Some(r) = rest.strip_prefix('.') {
        let seg_end = r.find(['.', '-', '+']).unwrap_or(r.len());
        let fourth = &r[..seg_end];
        if !is_wild_or_digits(fourth) {
            return None;
        }
        g[3] = Some(fourth.to_string());
        rest = &r[seg_end..];
    }
    if let Some(r) = rest.strip_prefix('-') {
        let end = r.find('+').unwrap_or(r.len());
        if !is_ident_list(&r[..end]) {
            return None;
        }
        g[4] = Some(r[..end].to_string());
        rest = &r[end..];
    }
    if let Some(r) = rest.strip_prefix('+') {
        if !is_ident_list(r) {
            return None;
        }
        rest = "";
    }
    if rest.is_empty() {
        Some(g)
    } else {
        None
    }
}

fn validate_and_parse(version: &JsValue) -> Result<Groups, JsError> {
    let s = version.as_str().ok_or_else(|| type_error("Invalid argument expected string"))?;
    semver_match(s).ok_or_else(|| error(format!("Invalid argument not valid semver ('{}' received)", s)))
}

fn is_wildcard(s: &str) -> bool {
    s == "*" || s == "x" || s == "X"
}

fn compare_strings(a: &str, b: &str) -> i32 {
    if is_wildcard(a) || is_wildcard(b) {
        return 0;
    }
    match (parse_int10(a), parse_int10(b)) {
        (Some(x), Some(y)) => {
            if x > y {
                1
            } else if x < y {
                -1
            } else {
                0
            }
        }
        // forceType: different typeof -> compare String(a) with String(b)
        (x, y) => {
            let sa = x.map(number_to_string).unwrap_or_else(|| a.to_string());
            let sb = y.map(number_to_string).unwrap_or_else(|| b.to_string());
            compare_utf16(&sa, &sb)
        }
    }
}

/// compareSegments: a missing or empty segment is "0" (`a[i] || '0'`).
fn compare_segments(a: &[Option<String>], b: &[Option<String>]) -> i32 {
    let get = |x: &[Option<String>], i: usize| -> String {
        match x.get(i) {
            Some(Some(s)) if !s.is_empty() => s.clone(),
            _ => "0".to_string(),
        }
    };
    for i in 0..a.len().max(b.len()) {
        let r = compare_strings(&get(a, i), &get(b, i));
        if r != 0 {
            return r;
        }
    }
    0
}

fn split_dots(s: &str) -> Vec<Option<String>> {
    s.split('.').map(|p| Some(p.to_string())).collect()
}

// ---------------------------------------------------------------------------
// src/compareVersions.ts and src/compare.ts

/// Compare two semver strings: 1, 0 or -1 (a JavaScript number).
pub fn compare_versions(v1: &str, v2: &str) -> Result<f64, JsError> {
    compare_versions_value(&JsValue::String(v1.into()), &JsValue::String(v2.into()))
}

/// compare_versions for any JavaScript values.
pub fn compare_versions_value(v1: &JsValue, v2: &JsValue) -> Result<f64, JsError> {
    let n1 = validate_and_parse(v1)?;
    let n2 = validate_and_parse(v2)?;
    let r = compare_segments(&n1[..4], &n2[..4]);
    if r != 0 {
        return Ok(r as f64);
    }
    match (&n1[4], &n2[4]) {
        (Some(p1), Some(p2)) => {
            let s1: Vec<&str> = p1.split('.').collect();
            let s2: Vec<&str> = p2.split('.').collect();
            for i in 0..s1.len().min(s2.len()) {
                let c = compare_segments(&[Some(s1[i].to_string())], &[Some(s2[i].to_string())]);
                if c != 0 {
                    return Ok(c as f64);
                }
            }
            // Math.sign(s1.length - s2.length)
            Ok(match s1.len().cmp(&s2.len()) {
                std::cmp::Ordering::Greater => 1.0,
                std::cmp::Ordering::Less => -1.0,
                std::cmp::Ordering::Equal => 0.0,
            })
        }
        (Some(_), None) => Ok(-1.0),
        (None, Some(_)) => Ok(1.0),
        (None, None) => Ok(0.0),
    }
}

/// Key order of operatorResMap in the original.
const ALLOWED_OPERATORS: [&str; 6] = [">", ">=", "=", "<=", "<", "!="];

/// Whether `v1 <operator> v2` holds; operator is one of > >= = < <= !=.
pub fn compare(v1: &str, v2: &str, operator: &str) -> Result<bool, JsError> {
    compare_value(&JsValue::String(v1.into()), &JsValue::String(v2.into()), &JsValue::String(operator.into()))
}

/// compare for any JavaScript values.
pub fn compare_value(v1: &JsValue, v2: &JsValue, operator: &JsValue) -> Result<bool, JsError> {
    let op = match operator {
        JsValue::String(s) => s.as_str(),
        other => {
            return Err(type_error(&format!("Invalid operator type, expected string but got {}", other.type_of())))
        }
    };
    if !ALLOWED_OPERATORS.contains(&op) {
        return Err(error(format!("Invalid operator, expected one of {}", ALLOWED_OPERATORS.join("|"))));
    }
    let res = compare_versions_value(v1, v2)? as i32;
    Ok(match op {
        ">" => res == 1,
        ">=" => res == 0 || res == 1,
        "=" => res == 0,
        "<=" => res == -1 || res == 0,
        "<" => res == -1,
        _ => res == -1 || res == 1,
    })
}

// ---------------------------------------------------------------------------
// src/satisfies.ts

/// range.replace(/([><=]+)\s+/g, '$1'): drop the whitespace after each run of > < =.
fn strip_operator_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        out.push(c);
        if matches!(c, '>' | '<' | '=') && !matches!(chars.peek(), Some('>' | '<' | '=')) {
            while matches!(chars.peek(), Some(&w) if is_js_space(w)) {
                chars.next();
            }
        }
    }
    out
}

/// .replace(/\s{2,}/g, ' ')
fn collapse_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if is_js_space(chars[i]) {
            let mut j = i;
            while j < chars.len() && is_js_space(chars[j]) {
                j += 1;
            }
            if j - i >= 2 {
                out.push(' ');
            } else {
                out.push(chars[i]);
            }
            i = j;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

/// Whether version matches an npm-style range (^, ~, x ranges, comparator sets, "a - b", "||").
pub fn satisfies(version: &str, range: &str) -> Result<bool, JsError> {
    satisfies_value(&JsValue::String(version.into()), &JsValue::String(range.into()))
}

/// satisfies for any JavaScript values.
pub fn satisfies_value(version: &JsValue, range: &JsValue) -> Result<bool, JsError> {
    let range = match range {
        JsValue::String(s) => strip_operator_space(s),
        JsValue::Undefined => return Err(type_error("Cannot read properties of undefined (reading 'replace')")),
        JsValue::Null => return Err(type_error("Cannot read properties of null (reading 'replace')")),
        _ => return Err(type_error("range.replace is not a function")),
    };

    if range.contains("||") {
        for r in range.split("||") {
            if satisfies_value(version, &JsValue::String(r.into()))? {
                return Ok(true);
            }
        }
        return Ok(false);
    } else if range.contains(" - ") {
        let mut parts = range.split(" - ");
        let a = parts.next().unwrap_or("");
        let b = parts.next().unwrap_or("");
        return satisfies_value(version, &JsValue::String(format!(">={} <={}", a, b)));
    } else if range.contains(' ') {
        for r in collapse_space(js_trim(&range)).split(' ') {
            if !satisfies_value(version, &JsValue::String(r.into()))? {
                return Ok(false);
            }
        }
        return Ok(true);
    }

    // if no range operator then "="
    let op_len = range.find(|c| !matches!(c, '<' | '>' | '=' | '~' | '^')).unwrap_or(range.len());
    let op = if op_len == 0 { "=" } else { &range[..op_len] };

    if op != "^" && op != "~" {
        return compare_value(version, &JsValue::String(range.clone()), &JsValue::String(op.into()));
    }

    let vg = validate_and_parse(version)?;
    let rg = validate_and_parse(&JsValue::String(range.clone()))?;
    let v: Vec<Option<String>> = vec![vg[0].clone(), vg[1].clone(), vg[2].clone()];
    let x = || Some("x".to_string());
    let r: Vec<Option<String>> = vec![rg[0].clone(), rg[1].clone().or_else(x), rg[2].clone().or_else(x)];
    let (vp, rp) = (&vg[4], &rg[4]);

    // Prerelease candidates must match the range's prerelease core.
    if let (Some(rp), Some(vp)) = (rp, vp) {
        if compare_segments(&v, &r) != 0 {
            return Ok(false);
        }
        if compare_segments(&split_dots(vp), &split_dots(rp)) == -1 {
            return Ok(false);
        }
    }

    // first non-zero number
    let non_zero = r.iter().position(|s| s.as_deref() != Some("0")).map(|i| i + 1).unwrap_or(0);
    let i = if op == "~" {
        2
    } else if non_zero != 0 {
        non_zero
    } else if rp.is_some() {
        3
    } else {
        1
    };
    if compare_segments(&v[..i], &r[..i]) != 0 {
        return Ok(false);
    }
    if compare_segments(&v[i..], &r[i..]) == -1 {
        return Ok(false);
    }
    Ok(true)
}

// ---------------------------------------------------------------------------
// src/validate.ts

/// Valid (loose) semver: starts with "v" or a digit; wildcards and a fourth segment are accepted.
pub fn validate(version: &str) -> bool {
    validate_value(&JsValue::String(version.into()))
}

/// validate for any JavaScript value; non-strings are not valid.
pub fn validate_value(version: &JsValue) -> bool {
    match version.as_str() {
        Some(s) => matches!(s.as_bytes().first(), Some(b'v' | b'0'..=b'9')) && semver_match(s).is_some(),
        None => false,
    }
}

fn is_numeric_ident(p: &str) -> bool {
    // 0|[1-9]\d*
    p == "0" || (!p.is_empty() && p.as_bytes()[0] != b'0' && p.bytes().all(|b| b.is_ascii_digit()))
}

fn is_prerelease_ident(p: &str) -> bool {
    // 0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*
    is_numeric_ident(p)
        || (!p.is_empty()
            && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && p.bytes().any(|b| b.is_ascii_alphabetic() || b == b'-'))
}

/// Strict semver 2.0.0 (the original's regex, written as a matcher).
pub fn validate_strict(version: &str) -> bool {
    let (rest, build) = match version.split_once('+') {
        Some((a, b)) => (a, Some(b)),
        None => (version, None),
    };
    if let Some(b) = build {
        if !b.split('.').all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')) {
            return false;
        }
    }
    let (core, pre) = match rest.split_once('-') {
        Some((a, b)) => (a, Some(b)),
        None => (rest, None),
    };
    let nums: Vec<&str> = core.split('.').collect();
    if nums.len() != 3 || !nums.iter().all(|p| is_numeric_ident(p)) {
        return false;
    }
    match pre {
        Some(p) => p.split('.').all(is_prerelease_ident),
        None => true,
    }
}

/// validate_strict for any JavaScript value; non-strings are not valid.
pub fn validate_strict_value(version: &JsValue) -> bool {
    version.as_str().map(validate_strict).unwrap_or(false)
}

/// `CompareOperator` is a TypeScript type-only export ('>' | '>=' | '=' | '<' | '<=' | '!=');
/// operators are passed as `&str`. It has no run-time value.
pub const COMPARE_OPERATORS: [&str; 6] = ALLOWED_OPERATORS;
