// Rust port of vercel/ms (src/index.ts).
//
// Original license:
// The MIT License (MIT)
//
// Copyright (c) 2025 Vercel, Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

use std::fmt::Write as _;

const S: f64 = 1000.0;
const M: f64 = S * 60.0;
const H: f64 = M * 60.0;
const D: f64 = H * 24.0;
const W: f64 = D * 7.0;
const Y: f64 = D * 365.25;
const MO: f64 = Y / 12.0;

pub type JsError = (&'static str, String);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Options {
    pub long: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MsResult {
    Number(f64),
    String(String),
}

pub enum MsInput {
    Number(f64),
    String(String),
}

impl From<f64> for MsInput {
    fn from(v: f64) -> Self {
        MsInput::Number(v)
    }
}

impl From<&str> for MsInput {
    fn from(v: &str) -> Self {
        MsInput::String(v.to_string())
    }
}

impl From<String> for MsInput {
    fn from(v: String) -> Self {
        MsInput::String(v)
    }
}

/// A JavaScript value as produced by JSON.parse plus the driver's sentinel decoding.
/// Strings are kept as UTF-16 code units so length and escaping match JavaScript exactly.
#[derive(Clone, Debug, PartialEq)]
pub enum JsValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(Vec<u16>),
    BigInt(String),
    Array(Vec<JsValue>),
    Object(Vec<(Vec<u16>, JsValue)>),
}

fn units_eq_ascii(units: &[u16], text: &str) -> bool {
    let b = text.as_bytes();
    if units.len() != b.len() {
        return false;
    }
    units.iter().zip(b.iter()).all(|(&u, &c)| u == c as u16)
}

fn string_to_units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn units_to_string_lossy(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn is_js_whitespace(u: u16) -> bool {
    matches!(
        u,
        0x0009
            | 0x000A
            | 0x000B
            | 0x000C
            | 0x000D
            | 0x0020
            | 0x00A0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
            | 0xFEFF
    )
}

fn trim_js_units(mut units: &[u16]) -> &[u16] {
    while let Some((&first, rest)) = units.split_first() {
        if is_js_whitespace(first) {
            units = rest;
        } else {
            break;
        }
    }
    while let Some((&last, rest)) = units.split_last() {
        if is_js_whitespace(last) {
            units = rest;
        } else {
            break;
        }
    }
    units
}

fn js_truthy(v: &JsValue) -> bool {
    match v {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(b) => *b,
        JsValue::Number(n) => *n != 0.0 && !n.is_nan(),
        JsValue::String(u) => !u.is_empty(),
        JsValue::BigInt(s) => s.bytes().any(|b| b != b'-' && b != b'+' && b != b'0'),
        JsValue::Array(_) | JsValue::Object(_) => true,
    }
}

fn options_long(options: &JsValue) -> bool {
    match options {
        JsValue::Object(props) => {
            for (k, v) in props.iter().rev() {
                if units_eq_ascii(k, "long") {
                    return js_truthy(v);
                }
            }
            false
        }
        _ => false,
    }
}

fn array_index_value(key: &[u16]) -> Option<u32> {
    if key.is_empty() {
        return None;
    }
    if key.len() > 1 && key[0] == b'0' as u16 {
        return None;
    }
    let mut n: u64 = 0;
    for &u in key {
        if !(b'0' as u16..=b'9' as u16).contains(&u) {
            return None;
        }
        n = n * 10 + (u - b'0' as u16) as u64;
        if n > 4_294_967_294 {
            return None;
        }
    }
    Some(n as u32)
}

fn js_own_order(props: &[(Vec<u16>, JsValue)]) -> Vec<usize> {
    let mut indices: Vec<(u32, usize)> = Vec::new();
    let mut others: Vec<usize> = Vec::new();
    for (i, (k, _)) in props.iter().enumerate() {
        match array_index_value(k) {
            Some(n) => indices.push((n, i)),
            None => others.push(i),
        }
    }
    indices.sort_by_key(|&(n, _)| n);
    let mut out: Vec<usize> = indices.into_iter().map(|(_, i)| i).collect();
    out.extend(others);
    out
}

fn push_json_quoted(units: &[u16], out: &mut String) {
    out.push('"');
    let mut i = 0;
    while i < units.len() {
        let u = units[i];
        match u {
            0x22 => out.push_str("\\\""),
            0x5C => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x0C => out.push_str("\\f"),
            0x0A => out.push_str("\\n"),
            0x0D => out.push_str("\\r"),
            0x09 => out.push_str("\\t"),
            0x00..=0x1F => {
                let _ = write!(out, "\\u{:04x}", u);
            }
            0xD800..=0xDBFF => {
                if i + 1 < units.len() && (0xDC00..=0xDFFF).contains(&units[i + 1]) {
                    let hi = (u as u32) - 0xD800;
                    let lo = (units[i + 1] as u32) - 0xDC00;
                    if let Some(ch) = char::from_u32(0x10000 + (hi << 10) + lo) {
                        out.push(ch);
                    }
                    i += 1;
                } else {
                    let _ = write!(out, "\\u{:04x}", u);
                }
            }
            0xDC00..=0xDFFF => {
                let _ = write!(out, "\\u{:04x}", u);
            }
            _ => {
                if let Some(ch) = char::from_u32(u as u32) {
                    out.push(ch);
                }
            }
        }
        i += 1;
    }
    out.push('"');
}

fn quote_units(units: &[u16]) -> String {
    let mut out = String::with_capacity(units.len() + 2);
    push_json_quoted(units, &mut out);
    out
}

/// ECMAScript Number::toString for finite/infinite/NaN doubles.
pub fn js_number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == 0.0 {
        return "0".to_string();
    }
    if x < 0.0 {
        let mut out = String::from("-");
        out.push_str(&js_number_to_string(-x));
        return out;
    }
    if x.is_infinite() {
        return "Infinity".to_string();
    }

    let short = format!("{:e}", x);
    let (short_mant, _) = match short.split_once('e') {
        Some(v) => v,
        None => return short,
    };
    let short_k = short_mant.chars().filter(|c| c.is_ascii_digit()).count();
    if short_k == 0 {
        return short;
    }
    // Rust's shortest formatter does not break exact shortest-digit ties the
    // ECMAScript way (round-half-even). Re-round the exact double to the
    // minimal digit count using Rust's exact fixed-precision formatter, which
    // rounds half-even like the ECMAScript Number::toString algorithm.
    let sci = format!("{:.*e}", short_k - 1, x);
    let (mant, exp_part) = match sci.split_once('e') {
        Some(v) => v,
        None => return sci,
    };
    let exp: i32 = exp_part.parse().unwrap_or(0);
    let mut digits = String::with_capacity(mant.len());
    for ch in mant.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        }
    }
    while digits.len() > 1 && digits.ends_with('0') {
        digits.pop();
    }
    let k = digits.len() as i32;
    let n = exp + 1;

    if k <= n && n <= 21 {
        let mut out = digits;
        for _ in 0..(n - k) {
            out.push('0');
        }
        out
    } else if 0 < n && n <= 21 {
        let split = n as usize;
        format!("{}.{}", &digits[..split], &digits[split..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{}", "0".repeat((-n) as usize), digits)
    } else {
        let e = n - 1;
        let sign = if e >= 0 { "+" } else { "-" };
        if k == 1 {
            format!("{}e{}{}", digits, sign, e.abs())
        } else {
            format!("{}.{}e{}{}", &digits[..1], &digits[1..], sign, e.abs())
        }
    }
}

/// ECMAScript Math.round.
fn js_math_round(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() || x == 0.0 {
        return x;
    }
    if x > 0.0 && x < 0.5 {
        return 0.0;
    }
    if x < 0.0 && x >= -0.5 {
        return -0.0;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn format_number_internal(ms: f64, long: bool) -> String {
    let ms_abs = ms.abs();
    if !long {
        if ms_abs >= Y {
            return format!("{}y", js_number_to_string(js_math_round(ms / Y)));
        }
        if ms_abs >= MO {
            return format!("{}mo", js_number_to_string(js_math_round(ms / MO)));
        }
        if ms_abs >= W {
            return format!("{}w", js_number_to_string(js_math_round(ms / W)));
        }
        if ms_abs >= D {
            return format!("{}d", js_number_to_string(js_math_round(ms / D)));
        }
        if ms_abs >= H {
            return format!("{}h", js_number_to_string(js_math_round(ms / H)));
        }
        if ms_abs >= M {
            return format!("{}m", js_number_to_string(js_math_round(ms / M)));
        }
        if ms_abs >= S {
            return format!("{}s", js_number_to_string(js_math_round(ms / S)));
        }
        format!("{}ms", js_number_to_string(ms))
    } else {
        if ms_abs >= Y {
            return plural(ms, ms_abs, Y, "year");
        }
        if ms_abs >= MO {
            return plural(ms, ms_abs, MO, "month");
        }
        if ms_abs >= W {
            return plural(ms, ms_abs, W, "week");
        }
        if ms_abs >= D {
            return plural(ms, ms_abs, D, "day");
        }
        if ms_abs >= H {
            return plural(ms, ms_abs, H, "hour");
        }
        if ms_abs >= M {
            return plural(ms, ms_abs, M, "minute");
        }
        if ms_abs >= S {
            return plural(ms, ms_abs, S, "second");
        }
        format!("{} ms", js_number_to_string(ms))
    }
}

fn plural(ms: f64, ms_abs: f64, n: f64, name: &str) -> String {
    let is_plural = ms_abs >= n * 1.5;
    format!(
        "{} {}{}",
        js_number_to_string(js_math_round(ms / n)),
        name,
        if is_plural { "s" } else { "" }
    )
}

/// Match /^(?<value>-?\d*\.?\d+) *(?<unit>...)?$/i on ASCII bytes and return
/// (numeric text, lowercased unit or empty).
fn match_parse_regex(s: &[u8]) -> Option<(&[u8], Vec<u8>)> {
    let mut i = 0;
    if i < s.len() && s[i] == b'-' {
        i += 1;
    }
    let mut digits = 0usize;
    while i < s.len() && s[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < s.len() && s[i] == b'.' {
        i += 1;
        let mut frac = 0usize;
        while i < s.len() && s[i].is_ascii_digit() {
            i += 1;
            frac += 1;
            digits += 1;
        }
        if frac == 0 {
            return None;
        }
    }
    if digits == 0 {
        return None;
    }
    let value_end = i;
    while i < s.len() && s[i] == b' ' {
        i += 1;
    }
    let unit_bytes = &s[i..];
    let mut lower = Vec::with_capacity(unit_bytes.len());
    for &b in unit_bytes {
        if !b.is_ascii_alphabetic() {
            return None;
        }
        lower.push(b.to_ascii_lowercase());
    }
    Some((&s[..value_end], lower))
}

fn unit_multiplier(lower: &[u8]) -> Option<f64> {
    match lower {
        b"" => Some(1.0),
        b"years" | b"year" | b"yrs" | b"yr" | b"y" => Some(Y),
        b"months" | b"month" | b"mo" => Some(MO),
        b"weeks" | b"week" | b"w" => Some(W),
        b"days" | b"day" | b"d" => Some(D),
        b"hours" | b"hour" | b"hrs" | b"hr" | b"h" => Some(H),
        b"minutes" | b"minute" | b"mins" | b"min" | b"m" => Some(M),
        b"seconds" | b"second" | b"secs" | b"sec" | b"s" => Some(S),
        b"milliseconds" | b"millisecond" | b"msecs" | b"msec" | b"ms" => Some(1.0),
        _ => None,
    }
}

fn parse_length_error(units: &[u16]) -> JsError {
    (
        "Error",
        format!(
            "Value provided to ms.parse() must be a string with length between 1 and 99. value={}",
            quote_units(units)
        ),
    )
}

fn parse_units(units: &[u16]) -> Result<f64, JsError> {
    if units.is_empty() || units.len() > 100 {
        return Err(parse_length_error(units));
    }
    let mut bytes = Vec::with_capacity(units.len());
    for &u in units {
        if u >= 128 {
            return Ok(f64::NAN);
        }
        bytes.push(u as u8);
    }
    let (value, lower_unit) = match match_parse_regex(&bytes) {
        Some(v) => v,
        None => return Ok(f64::NAN),
    };
    let factor = match unit_multiplier(&lower_unit) {
        Some(f) => f,
        None => return Ok(f64::NAN),
    };
    let value_str = match std::str::from_utf8(value) {
        Ok(v) => v,
        Err(_) => return Ok(f64::NAN),
    };
    let n: f64 = match value_str.parse() {
        Ok(n) => n,
        Err(_) => return Ok(f64::NAN),
    };
    if lower_unit.is_empty()
        || matches!(
            lower_unit.as_slice(),
            b"milliseconds" | b"millisecond" | b"msecs" | b"msec" | b"ms"
        )
    {
        Ok(n)
    } else {
        Ok(n * factor)
    }
}

pub fn parse(str: &str) -> Result<f64, JsError> {
    let units: Vec<u16> = str.encode_utf16().collect();
    parse_units(&units)
}

pub fn parse_strict(value: &str) -> Result<f64, JsError> {
    parse(value)
}

pub fn format(ms: f64, options: Option<Options>) -> Result<String, JsError> {
    if !ms.is_finite() {
        return Err((
            "Error",
            "Value provided to ms.format() must be of type number.".to_string(),
        ));
    }
    let long = options.map(|o| o.long).unwrap_or(false);
    Ok(format_number_internal(ms, long))
}

pub fn ms<T: Into<MsInput>>(value: T, options: Option<Options>) -> Result<MsResult, JsError> {
    match value.into() {
        MsInput::String(s) => parse(&s).map(MsResult::Number),
        MsInput::Number(n) => format(n, options).map(MsResult::String),
    }
}

fn js_number_to_units(x: f64) -> Vec<u16> {
    if x.is_nan() {
        return string_to_units("NaN");
    }
    if x.is_infinite() {
        return string_to_units(if x < 0.0 { "-Infinity" } else { "Infinity" });
    }
    string_to_units(&js_number_to_string(x))
}

fn stringify_value(v: &JsValue) -> Result<String, JsError> {
    match v {
        JsValue::Undefined => Ok("null".to_string()),
        JsValue::Null => Ok("null".to_string()),
        JsValue::Bool(true) => Ok("true".to_string()),
        JsValue::Bool(false) => Ok("false".to_string()),
        JsValue::Number(n) => {
            if n.is_finite() {
                Ok(js_number_to_string(*n))
            } else {
                Ok("null".to_string())
            }
        }
        JsValue::String(units) => Ok(quote_units(units)),
        JsValue::BigInt(_) => Err((
            "TypeError",
            "Do not know how to serialize a BigInt".to_string(),
        )),
        JsValue::Array(items) => {
            let mut out = String::from("[");
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&stringify_value(item)?);
            }
            out.push(']');
            Ok(out)
        }
        JsValue::Object(props) => {
            let mut out = String::from("{");
            let mut first = true;
            for idx in js_own_order(props) {
                let (k, val) = &props[idx];
                if matches!(val, JsValue::Undefined) {
                    continue;
                }
                if !first {
                    out.push(',');
                }
                first = false;
                push_json_quoted(k, &mut out);
                out.push(':');
                out.push_str(&stringify_value(val)?);
            }
            out.push('}');
            Ok(out)
        }
    }
}

pub fn js_json_stringify(value: &JsValue) -> Result<Option<String>, JsError> {
    if matches!(value, JsValue::Undefined) {
        return Ok(None);
    }
    Ok(Some(stringify_value(value)?))
}

pub fn js_to_string_units(v: &JsValue) -> Vec<u16> {
    match v {
        JsValue::Undefined => string_to_units("undefined"),
        JsValue::Null => string_to_units("null"),
        JsValue::Bool(true) => string_to_units("true"),
        JsValue::Bool(false) => string_to_units("false"),
        JsValue::Number(n) => js_number_to_units(*n),
        JsValue::String(u) => u.clone(),
        JsValue::BigInt(s) => string_to_units(s),
        JsValue::Array(items) => {
            let mut units: Vec<u16> = Vec::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    units.push(b',' as u16);
                }
                if matches!(item, JsValue::Undefined | JsValue::Null) {
                    continue;
                }
                units.extend(js_to_string_units(item));
            }
            units
        }
        JsValue::Object(_) => string_to_units("[object Object]"),
    }
}

fn js_str_to_number(units: &[u16]) -> f64 {
    let trimmed = trim_js_units(units);
    if trimmed.is_empty() {
        return 0.0;
    }
    let mut bytes = Vec::with_capacity(trimmed.len());
    for &u in trimmed {
        if u > 127 {
            return f64::NAN;
        }
        bytes.push(u as u8);
    }
    let b = bytes.as_slice();
    if b == b"Infinity" || b == b"+Infinity" {
        return f64::INFINITY;
    }
    if b == b"-Infinity" {
        return f64::NEG_INFINITY;
    }
    if b.len() >= 2 && b[0] == b'0' && matches!(b[1], b'x' | b'X' | b'b' | b'B' | b'o' | b'O') {
        let radix = match b[1] {
            b'x' | b'X' => 16u32,
            b'b' | b'B' => 2u32,
            _ => 8u32,
        };
        if b.len() == 2 {
            return f64::NAN;
        }
        let mut acc = 0.0f64;
        for &c in &b[2..] {
            let d = match c {
                b'0'..=b'9' => (c - b'0') as u32,
                b'a'..=b'f' => (c - b'a' + 10) as u32,
                b'A'..=b'F' => (c - b'A' + 10) as u32,
                _ => return f64::NAN,
            };
            if d >= radix {
                return f64::NAN;
            }
            acc = acc * (radix as f64) + (d as f64);
        }
        return acc;
    }
    // Decimal grammar check and Rust-parseable normalization.
    let mut i = 0usize;
    let mut neg = false;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        neg = b[i] == b'-';
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_end = i;
    let mut frac_start = i;
    let mut frac_end = i;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        frac_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_end = i;
    }
    if int_end == int_start && frac_end == frac_start {
        return f64::NAN;
    }
    let mut exp_part: Option<&[u8]> = None;
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        let exp_start = i;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let digit_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == digit_start {
            return f64::NAN;
        }
        exp_part = Some(&b[exp_start..i]);
    }
    if i != b.len() {
        return f64::NAN;
    }
    let mut norm = String::new();
    if neg {
        norm.push('-');
    }
    if int_end > int_start {
        norm.push_str(std::str::from_utf8(&b[int_start..int_end]).unwrap());
    } else {
        norm.push('0');
    }
    if frac_end > frac_start {
        norm.push('.');
        norm.push_str(std::str::from_utf8(&b[frac_start..frac_end]).unwrap());
    }
    if let Some(e) = exp_part {
        norm.push('e');
        norm.push_str(std::str::from_utf8(e).unwrap());
    }
    match norm.parse::<f64>() {
        Ok(v) => v,
        Err(_) => {
            if neg {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }
        }
    }
}

fn js_to_number_raw(v: &JsValue) -> f64 {
    match v {
        JsValue::Undefined => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        JsValue::Number(n) => *n,
        JsValue::String(u) => js_str_to_number(u),
        JsValue::BigInt(s) => js_str_to_number(&string_to_units(s)),
        JsValue::Array(_) => js_str_to_number(&js_to_string_units(v)),
        JsValue::Object(_) => f64::NAN,
    }
}

type JsUnitsError = (&'static str, Vec<u16>);

fn fixed_error(ty: &'static str, message: &str) -> JsUnitsError {
    (ty, string_to_units(message))
}

fn bigint_syntax_error(raw: &[u16]) -> JsUnitsError {
    let mut message = string_to_units("Cannot convert ");
    message.extend_from_slice(raw);
    message.extend(string_to_units(" to a BigInt"));
    ("SyntaxError", message)
}

fn bigint_from_units(units: &[u16]) -> Result<String, JsUnitsError> {
    let trimmed = trim_js_units(units);
    let mut ascii = Vec::with_capacity(trimmed.len());
    for &u in trimmed {
        if u > 127 {
            return Err(bigint_syntax_error(units));
        }
        ascii.push(u as u8);
    }
    if ascii.is_empty() {
        return Ok("0".to_string());
    }
    let b = ascii.as_slice();
    if b.len() >= 2 && b[0] == b'0' && matches!(b[1], b'x' | b'X' | b'b' | b'B' | b'o' | b'O') {
        let radix = match b[1] {
            b'x' | b'X' => 16u32,
            b'b' | b'B' => 2u32,
            _ => 8u32,
        };
        if b.len() == 2 {
            return Err(bigint_syntax_error(units));
        }
        let mut nonzero = false;
        for &c in &b[2..] {
            let d = match c {
                b'0'..=b'9' => (c - b'0') as u32,
                b'a'..=b'f' => (c - b'a' + 10) as u32,
                b'A'..=b'F' => (c - b'A' + 10) as u32,
                _ => return Err(bigint_syntax_error(units)),
            };
            if d >= radix {
                return Err(bigint_syntax_error(units));
            }
            if d != 0 {
                nonzero = true;
            }
        }
        return Ok(if nonzero { "1".to_string() } else { "0".to_string() });
    }
    let mut i = 0usize;
    let mut neg = false;
    if b[i] == b'+' || b[i] == b'-' {
        neg = b[i] == b'-';
        i += 1;
    }
    if i == b.len() {
        return Err(bigint_syntax_error(units));
    }
    let digits_start = i;
    while i < b.len() {
        if !b[i].is_ascii_digit() {
            return Err(bigint_syntax_error(units));
        }
        i += 1;
    }
    let digits = &b[digits_start..];
    let stripped = digits.iter().skip_while(|&&c| c == b'0').copied().collect::<Vec<u8>>();
    if stripped.is_empty() {
        return Ok("0".to_string());
    }
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    out.push_str(std::str::from_utf8(&stripped).unwrap());
    Ok(out)
}

fn js_bigint_value(raw: &JsValue) -> Result<JsValue, JsUnitsError> {
    match raw {
        JsValue::String(units) => bigint_from_units(units).map(JsValue::BigInt),
        JsValue::Bool(b) => Ok(JsValue::BigInt(if *b { "1" } else { "0" }.to_string())),
        JsValue::Number(n) => {
            if !n.is_finite() || n.fract() != 0.0 {
                return Err(fixed_error(
                    "RangeError",
                    &format!(
                        "The number {} cannot be converted to a BigInt because it is not an integer",
                        js_number_to_string(*n)
                    ),
                ));
            }
            if *n == 0.0 {
                Ok(JsValue::BigInt("0".to_string()))
            } else {
                Ok(JsValue::BigInt(js_number_to_string(*n)))
            }
        }
        JsValue::Null => Err(fixed_error("TypeError", "Cannot convert null to a BigInt")),
        JsValue::Undefined => Err(fixed_error("TypeError", "Cannot convert undefined to a BigInt")),
        JsValue::BigInt(s) => Ok(JsValue::BigInt(s.clone())),
        JsValue::Array(_) | JsValue::Object(_) => {
            let units = js_to_string_units(raw);
            bigint_from_units(&units).map(JsValue::BigInt)
        }
    }
}

pub fn decode_js_value_units(v: JsValue) -> Result<JsValue, JsUnitsError> {
    match v {
        JsValue::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(decode_js_value_units(item)?);
            }
            Ok(JsValue::Array(out))
        }
        JsValue::Object(props) => {
            if props.len() == 1 {
                let (key, val) = &props[0];
                if units_eq_ascii(key, "$undefined") && matches!(val, JsValue::Bool(true)) {
                    return Ok(JsValue::Undefined);
                }
                if units_eq_ascii(key, "$num") {
                    if let JsValue::String(u) = val {
                        if units_eq_ascii(u, "-0") {
                            return Ok(JsValue::Number(-0.0));
                        }
                    }
                    return Ok(JsValue::Number(js_to_number_raw(val)));
                }
                if units_eq_ascii(key, "$bigint") {
                    return js_bigint_value(val);
                }
                if units_eq_ascii(key, "$error") {
                    return Ok(JsValue::Object(props));
                }
            }
            if let Some((_, v)) = props
                .iter()
                .find(|(k, _)| units_eq_ascii(k, "$bigtext"))
            {
                let _ = v;
                let target = props
                    .iter()
                    .find(|(k, _)| units_eq_ascii(k, "$v"))
                    .map(|(_, v)| v.clone())
                    .unwrap_or(JsValue::Undefined);
                return Ok(target);
            }
            let mut out = Vec::with_capacity(props.len());
            for (k, val) in props {
                out.push((k, decode_js_value_units(val)?));
            }
            Ok(JsValue::Object(out))
        }
        other => Ok(other),
    }
}

pub fn decode_js_value(v: JsValue) -> Result<JsValue, JsError> {
    decode_js_value_units(v).map_err(|(ty, msg)| (ty, units_to_string_lossy(&msg)))
}

fn parse_type_error_for(v: &JsValue) -> JsError {
    match js_json_stringify(v) {
        Ok(Some(s)) => (
            "Error",
            format!(
                "Value provided to ms.parse() must be a string with length between 1 and 99. value={}",
                s
            ),
        ),
        Ok(None) => (
            "Error",
            "Value provided to ms.parse() must be a string with length between 1 and 99. value=undefined"
                .to_string(),
        ),
        Err(e) => e,
    }
}

pub fn parse_value(v: &JsValue) -> Result<f64, JsError> {
    match v {
        JsValue::String(units) => parse_units(units),
        _ => Err(parse_type_error_for(v)),
    }
}

pub fn parse_strict_value(v: &JsValue) -> Result<f64, JsError> {
    parse_value(v)
}

pub fn format_value(ms: &JsValue, options: &JsValue) -> Result<String, JsError> {
    let long = options_long(options);
    match ms {
        JsValue::Number(n) if n.is_finite() => Ok(format_number_internal(*n, long)),
        _ => Err((
            "Error",
            "Value provided to ms.format() must be of type number.".to_string(),
        )),
    }
}

pub fn ms_value(value: &JsValue, options: &JsValue) -> Result<JsValue, JsError> {
    match value {
        JsValue::String(units) => parse_units(units).map(JsValue::Number),
        JsValue::Number(n) => {
            let long = options_long(options);
            if !n.is_finite() {
                return Err((
                    "Error",
                    "Value provided to ms.format() must be of type number.".to_string(),
                ));
            }
            Ok(JsValue::String(string_to_units(&format_number_internal(
                *n,
                long,
            ))))
        }
        _ => match js_json_stringify(value) {
            Ok(Some(s)) => Err((
                "Error",
                format!("Value provided to ms() must be a string or number. value={}", s),
            )),
            Ok(None) => Err((
                "Error",
                "Value provided to ms() must be a string or number. value=undefined".to_string(),
            )),
            Err(e) => Err(e),
        },
    }
}
