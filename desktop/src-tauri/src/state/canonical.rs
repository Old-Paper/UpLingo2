use super::StateError;
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// ECMAScript `Number.MAX_SAFE_INTEGER` (`2^53 - 1`).
pub const JS_MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
/// ECMAScript `Number.MIN_SAFE_INTEGER` (`-(2^53 - 1)`).
pub const JS_MIN_SAFE_INTEGER: i64 = -9_007_199_254_740_991;

const ROW_KEYS: [&str; 3] = ["items", "episodes", "releases"];
const HEADER_KEYS: [&str; 6] = [
    "protocol",
    "schemaVersion",
    "hashAlgorithm",
    "stateId",
    "revision",
    "updatedAt",
];

#[derive(Debug, Clone, PartialEq, Eq)]
struct Utf16Key(String);

impl Ord for Utf16Key {
    fn cmp(&self, other: &Self) -> Ordering {
        utf16_cmp(&self.0, &other.0)
    }
}

impl PartialOrd for Utf16Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone)]
enum Fragment {
    Value(Vec<u8>),
    Rows(Vec<Vec<u8>>),
}

/// Incremental canonical payload cache matching `CanonicalJSON.StatePayload` in Swift.
#[derive(Debug, Clone)]
pub struct StatePayload {
    fragments: BTreeMap<Utf16Key, Fragment>,
}

impl StatePayload {
    pub fn from_map(state: &Map<String, Value>) -> Self {
        let mut fragments = BTreeMap::new();
        for (key, value) in state {
            if key == "coreMeta" {
                continue;
            }
            if ROW_KEYS.contains(&key.as_str()) {
                if let Value::Array(rows) = value {
                    if rows.iter().all(|row| row.is_object()) {
                        let encoded_rows = rows.iter().map(CanonicalJson::encode).collect();
                        fragments.insert(Utf16Key(key.clone()), Fragment::Rows(encoded_rows));
                        continue;
                    }
                }
            }
            fragments.insert(
                Utf16Key(key.clone()),
                Fragment::Value(CanonicalJson::encode(value)),
            );
        }
        Self { fragments }
    }

    pub fn replace_rows(&mut self, key: &str, rows: &[Value], changed_indices: &[usize]) {
        if key == "coreMeta" {
            return;
        }
        if !ROW_KEYS.contains(&key) || !rows.iter().all(|row| row.is_object()) {
            self.fragments.insert(
                Utf16Key(key.to_string()),
                Fragment::Value(CanonicalJson::encode(&Value::Array(rows.to_vec()))),
            );
            return;
        }

        let k = Utf16Key(key.to_string());
        let Some(Fragment::Rows(mut encoded)) = self.fragments.remove(&k) else {
            let encoded = rows.iter().map(CanonicalJson::encode).collect();
            self.fragments.insert(k, Fragment::Rows(encoded));
            return;
        };

        if encoded.len() > rows.len() {
            let encoded = rows.iter().map(CanonicalJson::encode).collect();
            self.fragments.insert(k, Fragment::Rows(encoded));
            return;
        }

        for &idx in changed_indices {
            if idx < encoded.len() {
                encoded[idx] = CanonicalJson::encode(&rows[idx]);
            }
        }
        for row in rows.iter().skip(encoded.len()) {
            encoded.push(CanonicalJson::encode(row));
        }
        self.fragments.insert(k, Fragment::Rows(encoded));
    }

    pub fn update_header(&mut self, state: &Map<String, Value>) {
        for key in HEADER_KEYS {
            let k = Utf16Key(key.to_string());
            match state.get(key) {
                Some(val) => {
                    self.fragments
                        .insert(k, Fragment::Value(CanonicalJson::encode(val)));
                }
                None => {
                    self.fragments.remove(&k);
                }
            }
        }
    }

    fn write_to_sink<S: CanonicalSink>(&self, sink: &mut S) {
        sink.push_byte(b'{');
        for (idx, (key, fragment)) in self.fragments.iter().enumerate() {
            if idx > 0 {
                sink.push_byte(b',');
            }
            append_escaped_bytes(&key.0, sink);
            sink.push_byte(b':');
            match fragment {
                Fragment::Value(bytes) => sink.push_bytes(bytes),
                Fragment::Rows(rows) => {
                    sink.push_byte(b'[');
                    for (row_idx, row) in rows.iter().enumerate() {
                        if row_idx > 0 {
                            sink.push_byte(b',');
                        }
                        sink.push_bytes(row);
                    }
                    sink.push_byte(b']');
                }
            }
        }
        sink.push_byte(b'}');
    }

    pub fn canonical_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(256);
        self.write_to_sink(&mut out);
        out
    }

    pub fn hash(&self) -> String {
        let mut sink = Sha256Sink::new();
        self.write_to_sink(&mut sink);
        sink.finalize_hex()
    }
}

pub struct CanonicalJson;

impl CanonicalJson {
    /// Encodes any JSON value to canonical bytes (does NOT strip `coreMeta`).
    pub fn encode(value: &Value) -> Vec<u8> {
        let mut out = Vec::with_capacity(128);
        append_value(value, &mut out);
        out
    }

    /// Encodes a root state object to canonical bytes, stripping ONLY the top-level `"coreMeta"` key.
    pub fn canonical_state_bytes(state: &Map<String, Value>) -> Vec<u8> {
        let mut out = Vec::with_capacity(512);
        write_root_state(state, &mut out);
        out
    }

    /// Computes `"sha256:" + 64-char lowercase hex` for a state object, stripping ONLY top-level `"coreMeta"`.
    /// Streams directly into a stack-buffered SHA-256 hasher to avoid multi-megabyte buffer allocations.
    pub fn state_hash(state: &Map<String, Value>) -> String {
        let mut sink = Sha256Sink::new();
        write_root_state(state, &mut sink);
        sink.finalize_hex()
    }

    /// Computes `"sha256:" + 64-char lowercase hex` for a `Value::Object`.
    pub fn state_hash_value(value: &Value) -> Result<String, StateError> {
        let map = value.as_object().ok_or_else(|| {
            StateError::CorruptState("state payload root must be a JSON object".into())
        })?;
        Ok(Self::state_hash(map))
    }

    /// Computes raw 64-char lowercase SHA-256 hex (without `"sha256:"` prefix) for arbitrary UTF-8 text.
    pub fn hash_text(value: &str) -> String {
        let digest = Sha256::digest(value.as_bytes());
        hex_lower(&digest)
    }

    /// Formats a `f64` identically to Swift `CanonicalJSON.number(_:)` / ECMAScript `Number.prototype.toString`.
    pub fn format_f64(value: f64) -> String {
        format_ecmascript_f64(value)
    }
}

/// Returns `true` iff every byte of `s` is `< 0xEE`.
/// For valid UTF-8 strings this holds iff every Unicode scalar value is `< U+D800`
/// (all ASCII, Latin, Greek, Cyrillic, and CJK Unified Ideographs `U+4E00..U+9FFF`).
/// On this domain, UTF-8 byte order is mathematically identical to UTF-16 code-unit order.
#[inline]
fn is_utf8_order_eq_utf16(s: &str) -> bool {
    s.bytes().all(|b| b < 0xEE)
}

#[inline]
fn map_keys_already_utf16_sorted(map: &Map<String, Value>) -> bool {
    let mut prev: Option<&[u8]> = None;
    for k in map.keys() {
        let bytes = k.as_bytes();
        if !bytes.iter().all(|&b| b < 0xEE) {
            return false;
        }
        if let Some(p) = prev {
            if p >= bytes {
                return false;
            }
        }
        prev = Some(bytes);
    }
    true
}

/// Compares two UTF-8 strings by UTF-16 code units (`u16`) lexicographically.
pub fn utf16_cmp(lhs: &str, rhs: &str) -> Ordering {
    // Fast path: when all scalar values are < U+D800 (UTF-8 bytes < 0xEE, covering all ASCII and CJK),
    // UTF-8 byte order is mathematically identical to UTF-16 code-unit order.
    if is_utf8_order_eq_utf16(lhs) && is_utf8_order_eq_utf16(rhs) {
        return lhs.as_bytes().cmp(rhs.as_bytes());
    }
    let mut left = lhs.encode_utf16();
    let mut right = rhs.encode_utf16();
    loop {
        match (left.next(), right.next()) {
            (Some(a), Some(b)) => {
                if a != b {
                    return a.cmp(&b);
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return Ordering::Equal,
        }
    }
}

trait CanonicalSink {
    fn push_byte(&mut self, b: u8);
    fn push_bytes(&mut self, slice: &[u8]);
}

impl CanonicalSink for Vec<u8> {
    #[inline]
    fn push_byte(&mut self, b: u8) {
        self.push(b);
    }

    #[inline]
    fn push_bytes(&mut self, slice: &[u8]) {
        self.extend_from_slice(slice);
    }
}

struct Sha256Sink {
    hasher: Sha256,
    buf: [u8; 8192],
    len: usize,
}

impl Sha256Sink {
    fn new() -> Self {
        Self {
            hasher: Sha256::new(),
            buf: [0u8; 8192],
            len: 0,
        }
    }

    #[inline]
    fn flush(&mut self) {
        if self.len > 0 {
            self.hasher.update(&self.buf[..self.len]);
            self.len = 0;
        }
    }

    fn finalize_hex(mut self) -> String {
        self.flush();
        format!("sha256:{}", hex_lower(&self.hasher.finalize()))
    }
}

impl CanonicalSink for Sha256Sink {
    #[inline]
    fn push_byte(&mut self, b: u8) {
        if self.len == self.buf.len() {
            self.flush();
        }
        self.buf[self.len] = b;
        self.len += 1;
    }

    #[inline]
    fn push_bytes(&mut self, slice: &[u8]) {
        if slice.len() <= self.buf.len() - self.len {
            self.buf[self.len..self.len + slice.len()].copy_from_slice(slice);
            self.len += slice.len();
        } else {
            self.flush();
            if slice.len() >= self.buf.len() {
                self.hasher.update(slice);
            } else {
                self.buf[..slice.len()].copy_from_slice(slice);
                self.len = slice.len();
            }
        }
    }
}

fn write_root_state<S: CanonicalSink>(state: &Map<String, Value>, out: &mut S) {
    out.push_byte(b'{');
    if map_keys_already_utf16_sorted(state) {
        let mut first = true;
        for (key, val) in state {
            if key == "coreMeta" {
                continue;
            }
            if !first {
                out.push_byte(b',');
            }
            first = false;
            append_escaped_bytes(key, out);
            out.push_byte(b':');
            append_value(val, out);
        }
    } else {
        let mut entries: Vec<(&str, &Value)> = state
            .iter()
            .filter(|(k, _)| k.as_str() != "coreMeta")
            .map(|(k, v)| (k.as_str(), v))
            .collect();
        entries.sort_by(|a, b| utf16_cmp(a.0, b.0));
        for (idx, (key, val)) in entries.into_iter().enumerate() {
            if idx > 0 {
                out.push_byte(b',');
            }
            append_escaped_bytes(key, out);
            out.push_byte(b':');
            append_value(val, out);
        }
    }
    out.push_byte(b'}');
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn append_value<S: CanonicalSink>(value: &Value, out: &mut S) {
    match value {
        Value::Null => out.push_bytes(b"null"),
        Value::Bool(true) => out.push_bytes(b"true"),
        Value::Bool(false) => out.push_bytes(b"false"),
        Value::Number(num) => append_number(num, out),
        Value::String(s) => append_escaped_bytes(s, out),
        Value::Array(items) => {
            out.push_byte(b'[');
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    out.push_byte(b',');
                }
                append_value(item, out);
            }
            out.push_byte(b']');
        }
        Value::Object(map) => {
            out.push_byte(b'{');
            if map_keys_already_utf16_sorted(map) {
                for (idx, (key, val)) in map.iter().enumerate() {
                    if idx > 0 {
                        out.push_byte(b',');
                    }
                    append_escaped_bytes(key, out);
                    out.push_byte(b':');
                    append_value(val, out);
                }
            } else {
                let mut entries: Vec<(&str, &Value)> =
                    map.iter().map(|(k, v)| (k.as_str(), v)).collect();
                entries.sort_by(|a, b| utf16_cmp(a.0, b.0));
                for (idx, (key, val)) in entries.into_iter().enumerate() {
                    if idx > 0 {
                        out.push_byte(b',');
                    }
                    append_escaped_bytes(key, out);
                    out.push_byte(b':');
                    append_value(val, out);
                }
            }
            out.push_byte(b'}');
        }
    }
}

#[inline]
fn write_u64_stack<S: CanonicalSink>(mut n: u64, out: &mut S) {
    let mut buf = [0u8; 20];
    let mut i = buf.len();
    loop {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    out.push_bytes(&buf[i..]);
}

#[inline]
fn write_i64_stack<S: CanonicalSink>(n: i64, out: &mut S) {
    if n < 0 {
        out.push_byte(b'-');
        write_u64_stack(n.unsigned_abs(), out);
    } else {
        write_u64_stack(n as u64, out);
    }
}

fn append_number<S: CanonicalSink>(num: &Number, out: &mut S) {
    if let Some(i) = num.as_i64() {
        if (JS_MIN_SAFE_INTEGER..=JS_MAX_SAFE_INTEGER).contains(&i) {
            write_i64_stack(i, out);
        } else {
            out.push_bytes(format_ecmascript_f64(i as f64).as_bytes());
        }
    } else if let Some(u) = num.as_u64() {
        if u <= JS_MAX_SAFE_INTEGER as u64 {
            write_u64_stack(u, out);
        } else {
            out.push_bytes(format_ecmascript_f64(u as f64).as_bytes());
        }
    } else if let Some(f) = num.as_f64() {
        out.push_bytes(format_ecmascript_f64(f).as_bytes());
    } else {
        out.push_bytes(b"null");
    }
}

fn format_ecmascript_f64(value: f64) -> String {
    if !value.is_finite() {
        return "null".to_string();
    }
    if value == 0.0 {
        return "0".to_string();
    }

    let abs_val = value.abs();
    // `serde_json` uses `zmij` for shortest round-trip IEEE-754 decimal formatting.
    let raw = serde_json::to_string(&abs_val).unwrap_or_else(|_| abs_val.to_string());
    let (sig_str, exp) = match raw.split_once(['e', 'E']) {
        Some((s, e)) => (s, e.parse::<i32>().unwrap_or(0)),
        None => (raw.as_str(), 0),
    };
    let (int_part, frac_part) = match sig_str.split_once('.') {
        Some((i, f)) => (i, f),
        None => (sig_str, ""),
    };

    let digits_with_zeros = format!("{int_part}{frac_part}");
    let leading = digits_with_zeros
        .bytes()
        .take_while(|&b| b == b'0')
        .count();
    let trailing = digits_with_zeros
        .bytes()
        .rev()
        .take_while(|&b| b == b'0')
        .count();

    if leading + trailing >= digits_with_zeros.len() {
        return "0".to_string();
    }
    let digits = &digits_with_zeros[leading..digits_with_zeros.len() - trailing];
    let point = (int_part.len() as i32) + exp - (leading as i32);
    let sign = if value < 0.0 { "-" } else { "" };

    if point > 0 && point <= 21 {
        let p = point as usize;
        if p >= digits.len() {
            format!("{sign}{digits}{}", "0".repeat(p - digits.len()))
        } else {
            format!("{sign}{}.{}", &digits[..p], &digits[p..])
        }
    } else if point <= 0 && point > -6 {
        format!("{sign}0.{}{digits}", "0".repeat((-point) as usize))
    } else {
        let mantissa = if digits.len() == 1 {
            digits.to_string()
        } else {
            format!("{}.{}", &digits[..1], &digits[1..])
        };
        let exp_sign = if point > 0 { "+" } else { "" };
        format!("{sign}{mantissa}e{exp_sign}{}", point - 1)
    }
}

fn append_escaped_bytes<S: CanonicalSink>(value: &str, out: &mut S) {
    out.push_byte(b'"');
    let bytes = value.as_bytes();
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if b < 32 || b == b'"' || b == b'\\' {
            if start < i {
                out.push_bytes(&bytes[start..i]);
            }
            match b {
                0x08 => out.push_bytes(br"\b"),
                b'\t' => out.push_bytes(br"\t"),
                b'\n' => out.push_bytes(br"\n"),
                0x0C => out.push_bytes(br"\f"),
                b'\r' => out.push_bytes(br"\r"),
                b'"' => out.push_bytes(br#"\""#),
                b'\\' => out.push_bytes(br"\\"),
                c => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    let esc = [
                        b'\\',
                        b'u',
                        b'0',
                        b'0',
                        HEX[((c >> 4) & 0xF) as usize],
                        HEX[(c & 0xF) as usize],
                    ];
                    out.push_bytes(&esc);
                }
            }
            start = i + 1;
        }
    }
    if start < bytes.len() {
        out.push_bytes(&bytes[start..]);
    }
    out.push_byte(b'"');
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_json_handles_coremeta_utf16_escaping_and_numbers() {
        let val = json!({
            "protocol": "media-workbench/core",
            "schemaVersion": 2,
            "hashAlgorithm": "canonical-json-v1",
            "stateId": "00000000-0000-4000-8000-000000000001",
            "revision": 1,
            "updatedAt": "2026-11-26T00:00:00Z",
            "coreMeta": { "stateHash": "sha256:ignored", "revision": 1 },
            "utf16Edge": { "\u{E000}": 1, "🚀": 2, "a": 3 },
            "numbers": [0, -0.0, 0.1, 1e-7, 1e-6, 1e20, 1e21, 9_007_199_254_740_991_i64, 9_007_199_254_740_993_i64],
            "strings": "a/b\"\\\u{0008}\t\n\u{000C}\r\u{0001}中文"
        });

        let hash = CanonicalJson::state_hash_value(&val).unwrap();
        assert_eq!(
            hash,
            "sha256:01dc5e396a617e56de024756ebc57cc161fb3d6ababbd3c3c46d513612a490d6"
        );

        let payload = StatePayload::from_map(val.as_object().unwrap());
        assert_eq!(payload.hash(), hash);
        assert_eq!(
            payload.canonical_bytes(),
            CanonicalJson::canonical_state_bytes(val.as_object().unwrap())
        );

        assert_eq!(
            CanonicalJson::hash_text("hello"),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
    }

    #[test]
    fn state_payload_incremental_updates_match_full_hash() {
        let mut map = json!({
            "protocol": "media-workbench/core",
            "schemaVersion": 2,
            "hashAlgorithm": "canonical-json-v1",
            "stateId": "s1",
            "revision": 1,
            "updatedAt": "2026-11-26T00:00:00Z",
            "episodes": [
                {"id": "e1", "title": "one"},
                {"id": "e2", "title": "two"}
            ],
            "coreMeta": {"stateHash": "old"}
        })
        .as_object()
        .unwrap()
        .clone();

        let mut payload = StatePayload::from_map(&map);
        assert_eq!(payload.hash(), CanonicalJson::state_hash(&map));

        map.insert("revision".to_string(), json!(2));
        map.get_mut("episodes").unwrap().as_array_mut().unwrap()[1] =
            json!({"id": "e2", "title": "two-edited"});
        map.get_mut("episodes")
            .unwrap()
            .as_array_mut()
            .unwrap()
            .push(json!({"id": "e3", "title": "three"}));

        let rows = map["episodes"].as_array().unwrap().clone();
        payload.replace_rows("episodes", &rows, &[1]);
        payload.update_header(&map);

        assert_eq!(payload.hash(), CanonicalJson::state_hash(&map));
    }
}
