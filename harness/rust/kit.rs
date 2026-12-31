// REWA runner for Rust, compiled into a copy of the program as `crate::__rewa`.
// The protocol is described in src/adapters/lang/kit.ts and
// src/engine/harness-protocol.ts. Rust has no reflection, so
// src/adapters/lang/rust-kit.ts reads the program with a parser and adds one
// wrapper per public function, the two conversions of every struct and enum
// they use, and the function `table` at the end of this file. Which conversion
// a wrapper needs is left to type inference.
//
// Written so that every edition from 2015 on compiles it.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, LinkedList, VecDeque};
use std::fmt::{Debug, Display};
use std::hash::{BuildHasher, Hash};
use std::io::{BufRead, Read as IoRead, Seek, SeekFrom, Write as IoWrite};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const STDOUT_CAP: usize = 1_048_576;

// ---- JSON ---------------------------------------------------------------------

enum Js { Null, Bool(bool), Num(String), Str(String), Arr(Vec<Js>), Obj(Vec<(String, Js)>) }

struct Parser<'a> { s: &'a [u8], i: usize }

impl<'a> Parser<'a> {
    fn space(&mut self) { while self.i < self.s.len() && (self.s[self.i] as char).is_ascii_whitespace() { self.i += 1; } }
    fn peek(&mut self) -> u8 { self.space(); if self.i < self.s.len() { self.s[self.i] } else { 0 } }
    fn value(&mut self) -> Js {
        match self.peek() {
            b'{' => {
                self.i += 1;
                let mut out = Vec::new();
                while self.peek() != b'}' {
                    let k = self.string();
                    self.peek();
                    self.i += 1; // :
                    out.push((k, self.value()));
                    if self.peek() == b',' { self.i += 1; }
                }
                self.i += 1;
                Js::Obj(out)
            }
            b'[' => {
                self.i += 1;
                let mut out = Vec::new();
                while self.peek() != b']' {
                    out.push(self.value());
                    if self.peek() == b',' { self.i += 1; }
                }
                self.i += 1;
                Js::Arr(out)
            }
            b'"' => Js::Str(self.string()),
            b't' => { self.i += 4; Js::Bool(true) }
            b'f' => { self.i += 5; Js::Bool(false) }
            b'n' => { self.i += 4; Js::Null }
            _ => {
                let from = self.i;
                while self.i < self.s.len() && !b",]} \r\n".contains(&self.s[self.i]) { self.i += 1; }
                if self.i == from { panic!("malformed Case line"); }
                Js::Num(String::from_utf8_lossy(&self.s[from..self.i]).into_owned())
            }
        }
    }
    fn hex(&mut self) -> u32 {
        let n = std::str::from_utf8(&self.s[self.i..self.i + 4]).ok().and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0xfffd);
        self.i += 4;
        n
    }
    fn string(&mut self) -> String {
        self.peek();
        self.i += 1;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let c = self.s[self.i];
            self.i += 1;
            if c == b'"' { return String::from_utf8_lossy(&out).into_owned(); }
            if c != b'\\' { out.push(c); continue; }
            let e = self.s[self.i];
            self.i += 1;
            let ch = match e {
                b'n' => '\n', b't' => '\t', b'r' => '\r', b'b' => '\u{8}', b'f' => '\u{c}',
                b'u' => {
                    let mut n = self.hex();
                    if n >= 0xd800 && n < 0xdc00 && self.s[self.i..].starts_with(b"\\u") {
                        let back = self.i;
                        self.i += 2;
                        let low = self.hex();
                        if low >= 0xdc00 && low < 0xe000 { n = 0x10000 + ((n - 0xd800) << 10) + (low - 0xdc00); } else { self.i = back; }
                    }
                    // Half a surrogate pair is no text here: it becomes U+FFFD, as in any UTF-8 program.
                    std::char::from_u32(n).unwrap_or('\u{fffd}')
                }
                other => other as char,
            };
            let mut b = [0u8; 4];
            out.extend_from_slice(ch.encode_utf8(&mut b).as_bytes());
        }
    }
}

impl Js {
    fn get(&self, name: &str) -> &Js {
        static NONE: Js = Js::Null;
        match *self { Js::Obj(ref o) => o.iter().find(|e| e.0 == name).map(|e| &e.1).unwrap_or(&NONE), _ => &NONE }
    }
    fn text(&self) -> String { match *self { Js::Str(ref s) | Js::Num(ref s) => s.clone(), _ => String::new() } }
    fn items(&self) -> &[Js] { match *self { Js::Arr(ref a) => a, _ => &[] } }
}

fn quote(s: &str, o: &mut String) {
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
}

// ---- Values -------------------------------------------------------------------

/// A Canonical_Value (src/engine/canonical.ts).
pub enum J {
    Null, Undefined, Bool(bool), Int(String), Float(String), Str(String), Bytes(Vec<u8>), Date(String), Decimal(String),
    List(Vec<J>), Set(Vec<J>), Map(Vec<(J, J)>, bool),
}

fn value(j: &Js) -> J {
    let v = j.get("v");
    let items = || v.items().iter().map(value).collect::<Vec<J>>();
    match j.get("t").text().as_str() {
        "undefined" => J::Undefined,
        "bool" => J::Bool(match *v { Js::Bool(b) => b, _ => false }),
        "int" => J::Int(v.text()),
        "float" => J::Float(v.text()),
        "str" => J::Str(v.text()),
        "bytes" => J::Bytes(unbase64(&v.text())),
        "datetime" => J::Date(v.get("ms").text()),
        "decimal" => J::Decimal(v.text()),
        "list" => J::List(items()),
        "set" => J::Set(items()),
        "map" => J::Map(v.items().iter().map(|e| (value(&e.items()[0]), value(&e.items()[1]))).collect(), match *j.get("object") { Js::Bool(b) => b, _ => false }),
        _ => J::Null,
    }
}

const B64: &'static [u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn unbase64(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut n, mut bits) = (0u32, 0);
    for c in s.bytes() {
        let d = match B64.iter().position(|b| *b == c) { Some(d) => d as u32, None => break };
        n = (n << 6 | d) & 0xffffff;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((n >> bits) as u8); }
    }
    out
}

fn base64(b: &[u8]) -> String {
    let mut out = String::new();
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 { out.push(if i <= c.len() { B64[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' }); }
    }
    out
}

fn float(text: &str) -> f64 {
    match text { "nan" => std::f64::NAN, "inf" => std::f64::INFINITY, "-inf" => std::f64::NEG_INFINITY, t => t.parse().unwrap_or(std::f64::NAN) }
}

fn shown(v: &J) -> String {
    match *v {
        J::Null => "null".to_string(),
        J::Undefined => "undefined".to_string(),
        J::Bool(b) => b.to_string(),
        J::Int(ref s) | J::Float(ref s) | J::Decimal(ref s) => s.clone(),
        J::Str(ref s) => format!("the text {:?}", s.chars().take(40).collect::<String>()),
        J::Bytes(_) => "bytes".to_string(),
        J::Date(_) => "a date".to_string(),
        J::List(_) => "a list".to_string(),
        J::Set(_) => "a set".to_string(),
        J::Map(_, true) => "an object".to_string(),
        J::Map(_, false) => "a map".to_string(),
    }
}

fn unfit<T>(v: &J, name: &str) -> Result<T, String> { Err(format!("{} does not fit {}", shown(v), name)) }

/// A name without what naming styles change.
fn plain(s: &str) -> String { s.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect() }

// ---- Reading ------------------------------------------------------------------

/// A type that can be built from a Canonical_Value. References are leaked: a runner lives for seconds.
pub trait Read: Sized {
    fn read(v: &J) -> Result<Self, String>;
    /// The value of a property that was left out, for a type that has one: false, 0 and empty stand for it in a field that is no Option.
    fn absent() -> Option<Self> { None }
    fn list(v: &J) -> Result<Vec<Self>, String> {
        match *v {
            J::List(ref xs) | J::Set(ref xs) => xs.iter().enumerate().map(|(i, x)| Self::read(x).map_err(|e| format!("item {}: {}", i, e))).collect(),
            _ => unfit(v, "a list"),
        }
    }
}

macro_rules! integers {
    ($($t:ident)*) => { $(
        impl Read for $t {
            fn read(v: &J) -> Result<Self, String> {
                let text = match *v {
                    J::Int(ref s) => s.clone(),
                    J::Float(ref s) => {
                        let x = float(s);
                        if !x.is_finite() || x.fract() != 0.0 || (x == 0.0 && x.is_sign_negative()) { return unfit(v, stringify!($t)); }
                        format!("{:.0}", x)
                    }
                    _ => return unfit(v, stringify!($t)),
                };
                text.parse::<$t>().or_else(|_| unfit(v, stringify!($t)))
            }
            fn absent() -> Option<Self> { Some(0) }
        }
        impl Write for $t {
            fn write(&self, o: &mut String) { o.push_str(&format!("{{\"t\":\"int\",\"v\":\"{}\"}}", self)); }
        }
    )* };
}
integers!(i8 i16 i32 i64 i128 isize u16 u32 u64 u128 usize);

impl Read for u8 {
    fn read(v: &J) -> Result<Self, String> { u16::read(v).and_then(|n| if n < 256 { Ok(n as u8) } else { unfit(v, "u8") }) }
    fn absent() -> Option<Self> { Some(0) }
    fn list(v: &J) -> Result<Vec<Self>, String> {
        match *v {
            J::Bytes(ref b) => Ok(b.clone()),
            J::List(ref xs) => xs.iter().map(Self::read).collect(),
            _ => unfit(v, "Vec<u8>"),
        }
    }
}
impl Write for u8 {
    fn write(&self, o: &mut String) { (*self as u16).write(o) }
    fn write_list(v: &[Self], o: &mut String) { o.push_str(&format!("{{\"t\":\"bytes\",\"v\":\"{}\"}}", base64(v))); }
}

impl Read for f64 {
    fn read(v: &J) -> Result<Self, String> {
        match *v {
            J::Float(ref s) => Ok(float(s)),
            J::Int(ref s) => { let x = float(s); if format!("{:.0}", x) == *s { Ok(x) } else { unfit(v, "f64") } }
            _ => unfit(v, "f64"),
        }
    }
    fn absent() -> Option<Self> { Some(0.0) }
}
impl Read for f32 {
    fn absent() -> Option<Self> { Some(0.0) }
    fn read(v: &J) -> Result<Self, String> { f64::read(v).and_then(|x| if x.is_nan() || (x as f32) as f64 == x { Ok(x as f32) } else { unfit(v, "f32") }) }
}
impl Read for bool { fn read(v: &J) -> Result<Self, String> { match *v { J::Bool(b) => Ok(b), _ => unfit(v, "bool") } } fn absent() -> Option<Self> { Some(false) } }
impl Read for () { fn read(v: &J) -> Result<Self, String> { match *v { J::Null | J::Undefined => Ok(()), _ => unfit(v, "()") } } }
impl Read for String { fn read(v: &J) -> Result<Self, String> { match *v { J::Str(ref s) | J::Decimal(ref s) => Ok(s.clone()), _ => unfit(v, "text") } } fn absent() -> Option<Self> { Some(String::new()) } }
impl Read for PathBuf { fn read(v: &J) -> Result<Self, String> { String::read(v).map(PathBuf::from) } }
impl Read for char {
    fn read(v: &J) -> Result<Self, String> {
        if let J::Str(ref s) = *v { let mut c = s.chars(); if let (Some(x), None) = (c.next(), c.next()) { return Ok(x); } }
        unfit(v, "char")
    }
}
impl Read for SystemTime {
    fn read(v: &J) -> Result<Self, String> {
        if let J::Date(ref ms) = *v {
            if let Ok(n) = ms.parse::<i64>() {
                let d = Duration::from_millis(n.wrapping_abs() as u64);
                if let Some(t) = if n < 0 { UNIX_EPOCH.checked_sub(d) } else { UNIX_EPOCH.checked_add(d) } { return Ok(t); }
            }
        }
        unfit(v, "SystemTime")
    }
}
impl<T: Read> Read for Option<T> {
    fn read(v: &J) -> Result<Self, String> {
        match *v { J::Undefined => Ok(None), J::Null => Ok(T::read(v).ok()), _ => T::read(v).map(Some) }
    }
    fn absent() -> Option<Self> { Some(None) }
}
impl<T: Read> Read for Vec<T> {
    fn read(v: &J) -> Result<Self, String> {
        match *v {
            // A dictionary whose order matters, written as a list of pairs.
            J::Map(ref m, _) => m.iter().map(|e| T::read(&J::List(vec![copy(&e.0), copy(&e.1)]))).collect::<Result<Vec<T>, String>>().or_else(|_| unfit(v, "Vec")),
            _ => T::list(v),
        }
    }
    fn absent() -> Option<Self> { Some(Vec::new()) }
}
impl<T: Read> Read for std::vec::IntoIter<T> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter()) } }
impl<T: Read> Read for VecDeque<T> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter().collect()) } }
impl<T: Read> Read for LinkedList<T> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter().collect()) } }
impl<T: Read, const N: usize> Read for [T; N] {
    fn read(v: &J) -> Result<Self, String> {
        let xs = Vec::<T>::read(v)?;
        let n = xs.len();
        let boxed: Result<Box<[T; N]>, Box<[T]>> = std::convert::TryFrom::try_from(xs.into_boxed_slice());
        boxed.map(|b| *b).map_err(|_| format!("a list of {} does not fit an array of {}", n, N))
    }
}
impl<T: Read + Eq + Hash, S: BuildHasher + Default> Read for HashSet<T, S> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
impl<T: Read + Ord> Read for BTreeSet<T> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
fn pairs<K: Read, V: Read>(v: &J) -> Result<Vec<(K, V)>, String> {
    match *v {
        J::Map(ref m, _) => m.iter().map(|e| Ok((K::read(&e.0)?, V::read(&e.1).map_err(|x| format!("{}: {}", shown(&e.0), x))?))).collect(),
        _ => unfit(v, "a map"),
    }
}
impl<K: Read + Eq + Hash, V: Read, S: BuildHasher + Default> Read for HashMap<K, V, S> { fn read(v: &J) -> Result<Self, String> { pairs(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
impl<K: Read + Ord, V: Read> Read for BTreeMap<K, V> { fn read(v: &J) -> Result<Self, String> { pairs(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
impl Read for &'static str { fn read(v: &J) -> Result<Self, String> { String::read(v).map(|s| &*Box::leak(s.into_boxed_str())) } fn absent() -> Option<Self> { Some("") } }
impl<T: Read> Read for &'static [T] { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| &*Box::leak(x.into_boxed_slice())) } fn absent() -> Option<Self> { Some(&[]) } }
impl<T: Read> Read for &'static T { fn read(v: &J) -> Result<Self, String> { T::read(v).map(|x| &*Box::leak(Box::new(x))) } fn absent() -> Option<Self> { T::absent().map(|x| &*Box::leak(Box::new(x))) } }
impl Read for &'static std::path::Path { fn read(v: &J) -> Result<Self, String> { PathBuf::read(v).map(|p| &**Box::leak(Box::new(p))) } }
impl<T: Read> Read for Box<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Box::new) } fn absent() -> Option<Self> { T::absent().map(Box::new) } }
impl<T: Read> Read for Rc<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Rc::new) } fn absent() -> Option<Self> { T::absent().map(Rc::new) } }
impl<T: Read> Read for Arc<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Arc::new) } fn absent() -> Option<Self> { T::absent().map(Arc::new) } }
impl<T: Read> Read for std::cell::RefCell<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Self::new) } fn absent() -> Option<Self> { T::absent().map(Self::new) } }
impl<T: Read> Read for std::cell::Cell<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Self::new) } fn absent() -> Option<Self> { T::absent().map(Self::new) } }
impl<T: Read> Read for std::sync::Mutex<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Self::new) } fn absent() -> Option<Self> { T::absent().map(Self::new) } }
impl<T: Read> Read for std::sync::RwLock<T> { fn read(v: &J) -> Result<Self, String> { T::read(v).map(Self::new) } fn absent() -> Option<Self> { T::absent().map(Self::new) } }
impl Read for Box<str> { fn read(v: &J) -> Result<Self, String> { String::read(v).map(|s| s.into_boxed_str()) } }
impl Read for Rc<str> { fn read(v: &J) -> Result<Self, String> { String::read(v).map(|s| s.into()) } }
impl Read for Arc<str> { fn read(v: &J) -> Result<Self, String> { String::read(v).map(|s| s.into()) } }
impl<T: Read> Read for Box<[T]> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_boxed_slice()) } }
impl Read for Cow<'static, str> { fn read(v: &J) -> Result<Self, String> { String::read(v).map(Cow::Owned) } }
impl<T: Read + Clone> Read for Cow<'static, [T]> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(Cow::Owned) } }

fn copy(v: &J) -> J {
    match *v {
        J::Null => J::Null,
        J::Undefined => J::Undefined,
        J::Bool(b) => J::Bool(b),
        J::Int(ref s) => J::Int(s.clone()),
        J::Float(ref s) => J::Float(s.clone()),
        J::Str(ref s) => J::Str(s.clone()),
        J::Bytes(ref b) => J::Bytes(b.clone()),
        J::Date(ref s) => J::Date(s.clone()),
        J::Decimal(ref s) => J::Decimal(s.clone()),
        J::List(ref xs) => J::List(xs.iter().map(copy).collect()),
        J::Set(ref xs) => J::Set(xs.iter().map(copy).collect()),
        J::Map(ref m, o) => J::Map(m.iter().map(|e| (copy(&e.0), copy(&e.1))).collect(), o),
    }
}

// A value of any kind, in the place of a type parameter that asks for nothing. Like the original's own values, 1 and 1.0 are one number, and NaN is not equal to itself.
// What is not there is no value of such a type: a port that expects it takes an Option.
impl Read for J { fn read(v: &J) -> Result<Self, String> { match *v { J::Undefined => unfit(v, "a type parameter"), _ => Ok(copy(v)) } } }
impl Default for J { fn default() -> Self { J::Null } }
impl Clone for J { fn clone(&self) -> Self { copy(self) } }
impl Debug for J { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str(&shown(self)) } }
impl PartialEq for J {
    fn eq(&self, other: &J) -> bool {
        match (self, other) {
            (&J::Null, &J::Null) | (&J::Undefined, &J::Undefined) => true,
            (&J::Bool(a), &J::Bool(b)) => a == b,
            (&J::Int(ref a), &J::Int(ref b)) | (&J::Str(ref a), &J::Str(ref b)) | (&J::Date(ref a), &J::Date(ref b)) | (&J::Decimal(ref a), &J::Decimal(ref b)) => a == b,
            (&J::Int(ref a), &J::Float(ref b)) | (&J::Float(ref a), &J::Int(ref b)) | (&J::Float(ref a), &J::Float(ref b)) => float(a) == float(b),
            (&J::Bytes(ref a), &J::Bytes(ref b)) => a == b,
            (&J::List(ref a), &J::List(ref b)) | (&J::Set(ref a), &J::Set(ref b)) => a == b,
            (&J::Map(ref a, _), &J::Map(ref b, _)) => a == b,
            _ => false,
        }
    }
}
impl Eq for J {}
impl Hash for J {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        match *self {
            J::Int(ref s) | J::Float(ref s) => { let x = float(s); (if x == 0.0 { 0 } else { x.to_bits() }).hash(h) }
            J::Str(ref s) | J::Date(ref s) | J::Decimal(ref s) => s.hash(h),
            J::Bool(b) => b.hash(h),
            J::Bytes(ref b) => b.hash(h),
            J::List(ref xs) | J::Set(ref xs) => xs.hash(h),
            J::Map(ref m, _) => m.hash(h),
            J::Null | J::Undefined => {}
        }
    }
}

/// The properties of an object on their way into a struct.
pub struct Fields<'a> { name: &'static str, left: Vec<(String, &'a J)> }

impl<'a> Fields<'a> {
    pub fn of(v: &'a J, name: &'static str) -> Result<Self, String> {
        match *v {
            J::Map(ref m, _) => Ok(Fields { name: name, left: m.iter().map(|e| (if let J::Str(ref k) = e.0 { k.clone() } else { shown(&e.0) }, &e.1)).collect() }),
            _ => unfit(v, name),
        }
    }
    /// The object of an enum variant: one of its properties holds the name of the variant.
    pub fn variant(v: &'a J, name: &'static str, variant: &str) -> Result<Self, String> {
        let mut f = Fields::of(v, name)?;
        match f.left.iter().position(|e| if let J::Str(ref s) = *e.1 { plain(s) == plain(variant) } else { false }) {
            Some(i) => { f.left.remove(i); Ok(f) }
            // Without a property for the name, the variant is the one that has just these properties: `end` refuses any other.
            None => Ok(f),
        }
    }
    pub fn take<T: Read>(&mut self, field: &str) -> Result<T, String> {
        let at = self.left.iter().position(|e| e.0 == field).or_else(|| self.left.iter().position(|e| plain(&e.0) == plain(field)));
        match at {
            Some(i) => {
                let e = self.left.remove(i);
                given(e.1).map_err(|x| format!("{}: {}", e.0, x))
            }
            None => T::absent().ok_or_else(|| self.lacks(field)),
        }
    }
    fn lacks(&self, field: &str) -> String { format!("{}.{} is not optional, and the value has no such property", self.name, field) }
    fn has(&self, field: &str) -> bool { self.left.iter().any(|e| plain(&e.0) == plain(field)) }
    /// The property, or `usual` when the value does not have it.
    pub fn take_or<T: Read>(&mut self, field: &str, usual: T) -> Result<T, String> {
        self.left.retain(|e| if let J::Undefined = *e.1 { plain(&e.0) != plain(field) } else { true });
        if self.has(field) { self.take(field) } else { Ok(usual) }
    }
    /// The property, which only an `Option` may lack.
    pub fn need<T: Read>(&mut self, field: &str) -> Result<T, String> { if self.has(field) { self.take(field) } else { T::read(&J::Undefined).map_err(|_| self.lacks(field)) } }
    /// A field whose type is no plain value: it is always as `usual`.
    pub fn never<T>(&mut self, field: &str, usual: T) -> Result<T, String> { if self.has(field) { Err(format!("REWA cannot make a value for {}.{}", self.name, field)) } else { Ok(usual) } }
    pub fn end<T>(self, made: T) -> Result<T, String> {
        match self.left.first() { Some(e) => Err(format!("{} has no field for the property {}", self.name, e.0)), None => Ok(made) }
    }
}

/// Which variant of an enum without data a value names, by its text or number.
pub fn variant(v: &J, name: &str, labels: &[(&str, String, i64)]) -> Result<usize, String> {
    let at = match *v {
        J::Str(ref s) => labels.iter().position(|l| l.0 == s || l.1 == *s).or_else(|| labels.iter().position(|l| plain(l.0) == plain(s) && !plain(s).is_empty())),
        J::Int(ref s) | J::Float(ref s) => labels.iter().position(|l| l.2 as f64 == float(s)),
        _ => None,
    };
    at.map(Ok).unwrap_or_else(|| Err(format!("{} names no variant of {}", shown(v), name)))
}
/// What a variant with one value holds: the value itself, or an object without the property that names the variant.
pub fn inner<T: Read>(v: &J, variant: &str) -> Result<T, String> {
    T::read(v).or_else(|e| match *v {
        J::Map(ref m, o) => {
            let named = |x: &J| if let J::Str(ref s) = *x { plain(s) == plain(variant) } else { false };
            if !m.iter().any(|e| named(&e.1)) { return Err(e); }
            T::read(&J::Map(m.iter().filter(|e| !named(&e.1)).map(|e| (copy(&e.0), copy(&e.1))).collect(), o))
        }
        _ => Err(e),
    })
}
/// The opposite: an object gets a property without a name that holds the variant.
pub fn outer<T: Write + ?Sized>(variant: &str, v: &T, o: &mut String) {
    let mut text = String::new();
    v.write(&mut text);
    if !text.starts_with(OBJECT) { return o.push_str(&text); }
    let mut w = Object::new(o);
    w.put("", &Name(variant.to_string()));
    w.end();
    if text.len() > OBJECT.len() + 2 { o.truncate(o.len() - 2); o.push(','); o.push_str(&text[OBJECT.len()..]); }
}
pub fn is_map(v: &J) -> bool { match *v { J::Map(..) => true, _ => false } }
pub fn is_null(v: &J) -> bool { match *v { J::Null | J::Undefined => true, _ => false } }

// ---- Writing ------------------------------------------------------------------

pub trait Write {
    fn write(&self, o: &mut String);
    fn write_list(v: &[Self], o: &mut String) where Self: Sized { many("list", v.iter(), o) }
}

fn many<'a, T: Write + 'a, I: Iterator<Item = &'a T>>(tag: &str, v: I, o: &mut String) {
    o.push_str("{\"t\":\"");
    o.push_str(tag);
    o.push_str("\",\"v\":[");
    for (i, x) in v.enumerate() { if i > 0 { o.push(','); } x.write(o); }
    o.push_str("]}");
}
fn entries<'a, K: Write + 'a, V: Write + 'a, I: Iterator<Item = (&'a K, &'a V)>>(v: I, o: &mut String) {
    o.push_str("{\"t\":\"map\",\"v\":[");
    for (i, (k, x)) in v.enumerate() { o.push_str(if i > 0 { ",[" } else { "[" }); k.write(o); o.push(','); x.write(o); o.push(']'); }
    o.push_str("]}");
}
/// A list of pairs that stands for an object whose order counts.
pub struct Pairs<'a, K: 'a, V: 'a>(pub &'a [(K, V)]);
impl<'a, K: Write, V: Write> Write for Pairs<'a, K, V> { fn write(&self, o: &mut String) { entries(self.0.iter().map(|e| (&e.0, &e.1)), o) } }
fn tagged(tag: &str, v: &str, o: &mut String) { o.push_str("{\"t\":\""); o.push_str(tag); o.push_str("\",\"v\":"); quote(v, o); o.push('}'); }

impl Write for f64 {
    fn write(&self, o: &mut String) {
        if self.is_nan() { tagged("float", "nan", o) } else if self.is_infinite() { tagged("float", if *self > 0.0 { "inf" } else { "-inf" }, o) } else { tagged("float", &format!("{:e}", self), o) }
    }
}
impl Write for f32 { fn write(&self, o: &mut String) { (*self as f64).write(o) } }
impl Write for bool { fn write(&self, o: &mut String) { o.push_str(if *self { "{\"t\":\"bool\",\"v\":true}" } else { "{\"t\":\"bool\",\"v\":false}" }); } }
impl Write for () { fn write(&self, o: &mut String) { o.push_str("{\"t\":\"null\"}"); } }
impl Write for str { fn write(&self, o: &mut String) { tagged("str", self, o) } }
impl Write for String { fn write(&self, o: &mut String) { tagged("str", self, o) } }
impl Write for char { fn write(&self, o: &mut String) { tagged("str", &self.to_string(), o) } }
impl Write for PathBuf { fn write(&self, o: &mut String) { tagged("str", &self.to_string_lossy(), o) } }
/// -1, 0 or 1, as a comparison function answers in most languages.
impl Write for std::cmp::Ordering { fn write(&self, o: &mut String) { (*self as i8).write(o) } }
impl Write for SystemTime {
    fn write(&self, o: &mut String) {
        let ms = match self.duration_since(UNIX_EPOCH) { Ok(d) => d.as_millis() as i128, Err(e) => { let d = e.duration(); -(d.as_millis() as i128) - if d.subsec_nanos() % 1_000_000 > 0 { 1 } else { 0 } } };
        o.push_str(&format!("{{\"t\":\"datetime\",\"v\":{{\"ms\":\"{}\"}}}}", ms));
    }
}
impl<T: Write> Write for Option<T> { fn write(&self, o: &mut String) { match *self { Some(ref x) => x.write(o), None => ().write(o) } } }
impl<T: Write> Write for [T] { fn write(&self, o: &mut String) { T::write_list(self, o) } }
impl<T: Write> Write for Vec<T> { fn write(&self, o: &mut String) { T::write_list(self, o) } }
impl<T: Write, const N: usize> Write for [T; N] { fn write(&self, o: &mut String) { T::write_list(&self[..], o) } }
impl<T: Write> Write for VecDeque<T> { fn write(&self, o: &mut String) { many("list", self.iter(), o) } }
impl<T: Write> Write for LinkedList<T> { fn write(&self, o: &mut String) { many("list", self.iter(), o) } }
impl<T: Write, S> Write for HashSet<T, S> { fn write(&self, o: &mut String) { many("set", self.iter(), o) } }
impl<T: Write> Write for BTreeSet<T> { fn write(&self, o: &mut String) { many("set", self.iter(), o) } }
impl<K: Write, V: Write, S> Write for HashMap<K, V, S> { fn write(&self, o: &mut String) { entries(self.iter(), o) } }
impl<K: Write, V: Write> Write for BTreeMap<K, V> { fn write(&self, o: &mut String) { entries(self.iter(), o) } }
impl<'a, T: Write + ?Sized> Write for &'a T { fn write(&self, o: &mut String) { (**self).write(o) } }
impl<'a, T: Write + ?Sized> Write for &'a mut T { fn write(&self, o: &mut String) { (**self).write(o) } }
impl<T: Write + ?Sized> Write for Box<T> { fn write(&self, o: &mut String) { (**self).write(o) } }
impl<T: Write + ?Sized> Write for Rc<T> { fn write(&self, o: &mut String) { (**self).write(o) } }
impl<T: Write + ?Sized> Write for Arc<T> { fn write(&self, o: &mut String) { (**self).write(o) } }
impl<T: Write + ?Sized> Write for std::cell::RefCell<T> { fn write(&self, o: &mut String) { self.borrow().write(o) } }
impl<T: Write + Copy> Write for std::cell::Cell<T> { fn write(&self, o: &mut String) { self.get().write(o) } }
impl<T: Write + ?Sized> Write for std::sync::Mutex<T> { fn write(&self, o: &mut String) { match self.lock() { Ok(x) => x.write(o), Err(e) => e.into_inner().write(o) } } }
impl<T: Write + ?Sized> Write for std::sync::RwLock<T> { fn write(&self, o: &mut String) { match self.read() { Ok(x) => x.write(o), Err(e) => e.into_inner().write(o) } } }
impl<'a, T: Write + ToOwned + ?Sized> Write for Cow<'a, T> { fn write(&self, o: &mut String) { (**self).write(o) } }

macro_rules! tuples {
    ($($n:expr => $($t:ident $i:tt)*;)*) => { $(
        impl<$($t: Read),*> Read for ($($t,)*) {
            fn read(v: &J) -> Result<Self, String> {
                match *v { J::List(ref xs) if xs.len() == $n => Ok(($($t::read(&xs[$i]).map_err(|e| format!("item {}: {}", $i, e))?,)*)), _ => unfit(v, concat!("a tuple of ", $n)) }
            }
        }
        impl<$($t: Write),*> Write for ($($t,)*) {
            fn write(&self, o: &mut String) {
                o.push_str("{\"t\":\"list\",\"v\":[");
                $( if $i > 0 { o.push(','); } self.$i.write(o); )*
                o.push_str("]}");
            }
        }
    )* };
}
tuples! {
    1 => A 0;
    2 => A 0 B 1;
    3 => A 0 B 1 C 2;
    4 => A 0 B 1 C 2 D 3;
    5 => A 0 B 1 C 2 D 3 E 4;
    6 => A 0 B 1 C 2 D 3 E 4 F 5;
}

impl Write for J {
    fn write(&self, o: &mut String) {
        match *self {
            J::Null => ().write(o),
            J::Undefined => o.push_str("{\"t\":\"undefined\"}"),
            J::Bool(b) => b.write(o),
            J::Int(ref s) => tagged("int", s, o),
            J::Float(ref s) => tagged("float", s, o),
            J::Str(ref s) => tagged("str", s, o),
            J::Bytes(ref b) => u8::write_list(b, o),
            J::Date(ref s) => { o.push_str("{\"t\":\"datetime\",\"v\":{\"ms\":"); quote(s, o); o.push_str("}}"); }
            J::Decimal(ref s) => tagged("decimal", s, o),
            J::List(ref xs) => many("list", xs.iter(), o),
            J::Set(ref xs) => many("set", xs.iter(), o),
            J::Map(ref m, false) => entries(m.iter().map(|e| (&e.0, &e.1)), o),
            J::Map(ref m, true) => { let mut w = Object::new(o); for e in m { if let J::Str(ref k) = e.0 { w.put(k, &e.1); } } w.end() }
        }
    }
}

/// A struct as an object with the names of its fields.
pub struct Object<'a> { o: &'a mut String, some: bool }
const OBJECT: &'static str = "{\"t\":\"map\",\"object\":true,\"v\":[";

impl<'a> Object<'a> {
    pub fn new(o: &'a mut String) -> Self { o.push_str(OBJECT); Object { o: o, some: false } }
    pub fn put<T: Write + ?Sized>(&mut self, name: &str, v: &T) {
        self.o.push_str(if self.some { ",[" } else { "[" });
        self.some = true;
        tagged("str", name, self.o);
        self.o.push(',');
        v.write(self.o);
        self.o.push(']');
    }
    pub fn end(self) { self.o.push_str("]}"); }
}

/// The name of an enum variant: `name` says that its spelling follows Rust's naming style.
pub struct Name(pub String);
impl Write for Name { fn write(&self, o: &mut String) { o.push_str("{\"t\":\"str\",\"name\":true,\"v\":"); quote(&self.0, o); o.push('}'); } }

// ---- Calls --------------------------------------------------------------------

/// What one call did: the first part of its Observation, and the arguments it changed.
pub struct Ran { outcome: String, changed: Vec<(usize, String)> }

impl Ran {
    pub fn changed_text(&mut self, at: usize, o: String) { self.changed.push((at, o)); }
    /// There is no object, so it shows nothing.
    pub fn without(mut self, at: usize) -> Ran { self.changed_text(at, String::from("{\"t\":\"list\",\"v\":[]}")); self }
    pub fn changed<T: Write + ?Sized>(&mut self, at: usize, v: &T) { let mut o = String::new(); v.write(&mut o); self.changed.push((at, o)); }
}

/// What an object shows, as the one item of a list: it takes the place of the list of calls. What a getter prints is no part of the call before it.
pub fn state<F: FnOnce(&mut Object)>(f: F) -> String {
    let _ = std::io::stdout().flush();
    let end = PRINTED.with(|p| p.borrow().0.as_ref().and_then(|file| file.metadata().ok()).map(|m| m.len()));
    PRINTED.with(|p| p.borrow_mut().1 = end);
    let mut o = String::from("{\"t\":\"list\",\"v\":[");
    { let mut w = Object::new(&mut o); f(&mut w); w.end(); }
    o.push_str("]}");
    o
}
/// What a getter gives. One that panics shows nothing.
pub fn look<T, F: FnOnce() -> T>(f: F) -> Option<T> { std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).ok() }
/// Whether two names are one in the naming styles of two languages.
pub fn same(a: &str, b: &str) -> bool { plain(a) == plain(b) }
/// The calls made on an object before the one that counts: their names and arguments.
pub fn steps(v: &J) -> Result<Vec<(String, Vec<J>)>, String> {
    let xs = match *v { J::List(ref xs) => xs, _ => return unfit(v, "calls") };
    xs.iter().map(|x| match *x {
        J::Map(ref m, _) if !m.is_empty() => Ok((if let J::Str(ref s) = m[0].1 { s.clone() } else { String::new() }, m[1..].iter().map(|e| copy(&e.1)).collect())),
        _ => unfit(x, "a call"),
    }).collect()
}

pub fn count(a: &[J], n: usize) -> Result<(), String> {
    if a.len() == n { Ok(()) } else { Err(format!("the function takes {} arguments, not {}", n, a.len())) }
}
pub fn arg<T: Read>(a: &[J], i: usize, name: &str) -> Result<T, String> { given(&a[i]).map_err(|e| format!("parameter {}: {}", name, e)) }
fn given<T: Read>(v: &J) -> Result<T, String> {
    if let (&J::Undefined, Some(x)) = (v, T::absent()) { return Ok(x); }
    T::read(v)
}
pub fn gave<T: Write + ?Sized>(v: &T) -> Ran {
    let mut o = String::from("\"kind\":\"return\",\"value\":");
    v.write(&mut o);
    Ran { outcome: o, changed: Vec::new() }
}
/// The answer of a method that gives back the object it was called on: what the object shows says the rest.
pub fn itself(same: bool, name: &str) -> Ran { if same { gave(&()) } else { gave(&Name(format!("another {}", name))) } }
pub fn threw(name: String, message: String) -> Ran {
    let mut o = String::from("\"kind\":\"throw\",\"error\":{\"kind\":");
    quote(if name.is_empty() { "Error" } else { &name }, &mut o);
    o.push_str(",\"message\":");
    quote(&message, &mut o);
    o.push('}');
    Ran { outcome: o, changed: Vec::new() }
}

thread_local! {
    static PANIC: std::cell::RefCell<String> = std::cell::RefCell::new(String::new());
    /// The file standard output goes to, and where the text of the call ended when REWA began to look at its object.
    static PRINTED: std::cell::RefCell<(Option<std::fs::File>, Option<u64>)> = std::cell::RefCell::new((None, None));
}

/// Runs the function itself. A panic is an outcome with the kind "panic".
pub fn call<T, F: FnOnce() -> T>(f: F) -> Result<T, Ran> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).map_err(|_| threw("panic".to_string(), PANIC.with(|p| p.borrow().clone())))
}

/// An error on its way to a name and a message. Method lookup takes the first trait below that the error type has.
pub struct Of<'a, E: 'a>(pub &'a E);
/// Generated for the error types of the program: variant or `name` field, and the text it holds.
pub trait Fault { fn parts(&self) -> (String, Option<String>); }

fn named(s: &str) -> String { if s.is_empty() || s.ends_with("Error") || s.ends_with("Exception") { s.to_string() } else { format!("{}Error", s) } }

pub trait NamePair { fn name(&self) -> String; }
impl<'a, 'b, 'c, 'd, A: AsRef<str>, B: AsRef<str>> NamePair for &'a &'b &'c Of<'d, (A, B)> { fn name(&self) -> String { (self.0).0.as_ref().to_string() } }
pub trait NameFault { fn name(&self) -> String; }
impl<'a, 'b, 'd, E: Fault> NameFault for &'a &'b Of<'d, E> { fn name(&self) -> String { named(&self.0.parts().0) } }
pub trait NameDebug { fn name(&self) -> String; }
impl<'a, 'd, E: Debug> NameDebug for &'a Of<'d, E> {
    fn name(&self) -> String {
        let text = format!("{:?}", self.0);
        let word: String = text.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        let rest = &text[word.len()..];
        if word.chars().next().map_or(false, |c| c.is_uppercase()) && (rest.is_empty() || rest.starts_with('(') || rest.starts_with(" {")) { named(&word) } else { "Error".to_string() }
    }
}
pub trait NameAny { fn name(&self) -> String; }
impl<'d, E> NameAny for Of<'d, E> { fn name(&self) -> String { let t = std::any::type_name::<E>(); named(t.split('<').next().unwrap_or(t).rsplit(':').next().unwrap_or(t)) } }

pub trait SaysPair { fn says(&self) -> String; }
impl<'a, 'b, 'c, 'e, 'd, A: AsRef<str>, B: AsRef<str>> SaysPair for &'a &'b &'c &'e Of<'d, (A, B)> { fn says(&self) -> String { (self.0).1.as_ref().to_string() } }
pub trait SaysDisplay { fn says(&self) -> String; }
impl<'a, 'b, 'c, 'd, E: Display> SaysDisplay for &'a &'b &'c Of<'d, E> { fn says(&self) -> String { self.0.to_string() } }
pub trait SaysFault { fn says(&self) -> String; }
impl<'a, 'b, 'd, E: Fault> SaysFault for &'a &'b Of<'d, E> { fn says(&self) -> String { let p = self.0.parts(); p.1.unwrap_or(p.0) } }
pub trait SaysDebug { fn says(&self) -> String; }
impl<'a, 'd, E: Debug> SaysDebug for &'a Of<'d, E> { fn says(&self) -> String { format!("{:?}", self.0) } }
pub trait SaysAny { fn says(&self) -> String; }
impl<'d, E> SaysAny for Of<'d, E> { fn says(&self) -> String { String::new() } }
/// The text of a value that is written as text.
pub fn label<T: Write + ?Sized>(v: &T) -> String { let mut o = String::new(); v.write(&mut o); Parser { s: o.as_bytes(), i: 0 }.value().get("v").text() }

// ---- Program ------------------------------------------------------------------

/// `out` receives the answers; `printed` is the file standard output goes to.
pub fn main(mut out: std::fs::File, mut printed: std::fs::File) -> i32 {
    if std::env::args().nth(1).map_or(false, |a| a == "list") {
        return if out.write_all(LIST.as_bytes()).is_ok() { 0 } else { 2 };
    }
    std::panic::set_hook(Box::new(|info| {
        let text = if let Some(s) = info.payload().downcast_ref::<&str>() { s.to_string() } else if let Some(s) = info.payload().downcast_ref::<String>() { s.clone() } else { "a panic without text".to_string() };
        let at = info.location().map_or(String::new(), |l| format!(" at {}:{}", l.file().replace('\\', "/"), l.line()));
        PANIC.with(|p| *p.borrow_mut() = text + &at);
    }));
    PRINTED.with(|p| p.borrow_mut().0 = printed.try_clone().ok());
    let input = std::io::stdin();
    let mut line = String::new();
    let mut seen = 0u64;
    loop {
        line.clear();
        match input.lock().read_line(&mut line) { Ok(0) => return 0, Ok(_) => {} Err(_) => return 2 }
        if line.trim().is_empty() { continue; }
        let case = Parser { s: line.as_bytes(), i: 0 }.value();
        let symbol = case.get("unit").get("symbol").text();
        let args: Vec<J> = case.get("args").items().iter().map(value).collect();
        let mut ran = Err(format!("no function {}", symbol));
        for f in table(&symbol) { ran = f(&args); if ran.is_ok() { break; } }
        let _ = std::io::stdout().flush();
        let mut text = Vec::new();
        let _ = printed.seek(SeekFrom::Start(seen));
        let _ = printed.read_to_end(&mut text);
        let next = seen + text.len() as u64;
        if let Some(end) = PRINTED.with(|p| p.borrow_mut().1.take()) { text.truncate(end.saturating_sub(seen) as usize); }
        seen = next;
        let mut answer = String::from("{\"v\":1,");
        match ran {
            Err(reason) => { answer.push_str("\"kind\":\"unbuildable\",\"reason\":"); quote(&reason, &mut answer); }
            Ok(r) => {
                answer.push_str(&r.outcome);
                answer.push_str(",\"stdout\":");
                quote(&if text.len() > STDOUT_CAP { String::new() } else { String::from_utf8_lossy(&text).into_owned() }, &mut answer);
                answer.push_str(",\"mutated\":[");
                for (i, p) in case.get("mutable").items().iter().enumerate() {
                    let at = p.get("position").text();
                    let n: usize = at.parse().unwrap_or(0);
                    if i > 0 { answer.push(','); }
                    answer.push_str(&format!("{{\"position\":{},\"value\":", at));
                    match r.changed.iter().find(|c| c.0 == n) { Some(c) => answer.push_str(&c.1), None => args[n].write(&mut answer) }
                    answer.push('}');
                }
                answer.push(']');
                if text.len() > STDOUT_CAP { answer.push_str(",\"stdoutOverflow\":true"); }
            }
        }
        answer.push_str("}\n");
        if out.write_all(answer.as_bytes()).is_err() { return 2; }
    }
}
