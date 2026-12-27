//! A reference stores field coordinates and an edit fingerprint, never a copy
//! of the passage. The caller supplies fields from the target entry in order.
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

// Stable on disk. Rolling over UTF-16 matches WebKit's offsets and keeps
// relocation linear even for a long excerpt in a single paragraph.
const BASE: u64 = 0x100000001b3;

fn append(hash: u64, unit: u16) -> u64 {
    hash.wrapping_mul(BASE).wrapping_add(u64::from(unit) + 1)
}

fn window(mut units: impl Iterator<Item = u16>, length: usize) -> Option<u64> {
    let mut hash = 0;
    for _ in 0..length {
        hash = append(hash, units.next()?);
    }
    Some(hash)
}

struct Segment<'a> {
    field: &'a str,
    start: usize,
    end: usize,
    fingerprint: u64,
}

impl Segment<'_> {
    fn locate(&self, text: &str) -> Option<usize> {
        let length = self.end - self.start;
        if window(text.encode_utf16().skip(self.start), length) == Some(self.fingerprint) {
            return Some(self.start);
        }
        // Slide two iterators one window apart. Never guess between two
        // alternate matches or search a different field.
        let mut incoming = text.encode_utf16();
        let mut hash = window(&mut incoming, length)?;
        let mut found = (hash == self.fingerprint).then_some(0);
        let factor = BASE.wrapping_pow(length as u32);
        for (i, (next, old)) in incoming.zip(text.encode_utf16()).enumerate() {
            let outgoing = (u64::from(old) + 1).wrapping_mul(factor);
            hash = append(hash, next).wrapping_sub(outgoing);
            if hash == self.fingerprint && found.replace(i + 1).is_some() {
                return None;
            }
        }
        found
    }
}

fn id(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|s| !s.trim().is_empty() && !s.contains('\0'))
}

fn segments(anchor: &Value, making: bool) -> Option<Vec<Segment<'_>>> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for item in anchor["segments"].as_array()? {
        let field = id(&item["fieldId"])?;
        let start = u32::try_from(item["start"].as_u64()?).ok()?;
        let end = u32::try_from(item["end"].as_u64()?).ok()?;
        if start >= end || !seen.insert(field) {
            return None;
        }
        let fingerprint = if making {
            let raw = item["raw"].as_str()?;
            if raw.trim().is_empty() || raw.encode_utf16().count() != (end - start) as usize {
                return None;
            }
            raw.encode_utf16().fold(0, append)
        } else {
            let hex = item["fingerprint"].as_str()?;
            if item.as_object()?.len() != 4
                || hex.len() != 16
                || !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            {
                return None;
            }
            u64::from_str_radix(hex, 16).ok()?
        };
        result.push(Segment {
            field,
            start: start as usize,
            end: end as usize,
            fingerprint,
        });
    }
    Some(result)
}

// The graph and backup validator use the same parser as the editor.
pub(crate) struct Anchor<'a> {
    pub entry_id: &'a str,
    parts: Vec<Segment<'a>>,
}

impl<'a> Anchor<'a> {
    pub fn parse(value: &'a Value) -> Option<Self> {
        if value.as_object()?.len() != 2 {
            return None;
        }
        Some(Self {
            entry_id: id(&value["entryId"])?,
            parts: segments(value, false)?,
        })
    }

    fn create(value: &'a Value) -> Option<Self> {
        Some(Self {
            entry_id: id(&value["entryId"])?,
            parts: segments(value, true)?,
        })
    }

    fn stored(&self) -> Value {
        let saved: Vec<_> = self.parts.iter().map(|part| json!({
            "fieldId": part.field, "start": part.start, "end": part.end,
            "fingerprint": format!("{:016x}", part.fingerprint),
        })).collect();
        json!({"entryId": self.entry_id, "segments": saved})
    }

    fn resolve(&self, input: &[Value]) -> Option<Value> {
        let mut fields = HashMap::new();
        for (position, field) in input.iter().enumerate() {
            let key = id(&field["fieldId"])?;
            let text = field["text"].as_str()?;
            if fields.insert(key, (position, text)).is_some() {
                return None;
            }
        }
        let mut resolved = Vec::new();
        let mut previous = None;
        for part in &self.parts {
            let &(position, text) = fields.get(part.field)?;
            if previous.replace(position).is_some_and(|prev| prev >= position) {
                return None;
            }
            let start = part.locate(text)?;
            resolved.push(json!({
                "fieldId": part.field, "start": start, "end": start + (part.end - part.start),
            }));
        }
        Some(Value::Array(resolved))
    }
}

pub fn process(request: Value) -> Option<Value> {
    match request["op"].as_str()? {
        "make" => Some(Anchor::create(&request)?.stored()),
        "validate" => Anchor::parse(&request["anchor"]).map(|_| Value::Bool(true)),
        "resolve" => Anchor::parse(&request["anchor"])?.resolve(request["fields"].as_array()?),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(items: Value) -> Value {
        process(json!({"op":"make", "entryId":"e", "segments":items})).unwrap()
    }

    fn resolve(anchor: &Value, fields: Value) -> Option<Value> {
        process(json!({"op":"resolve", "anchor":anchor, "fields":fields}))
    }

    fn valid(anchor: &Value) -> bool {
        process(json!({"op":"validate", "anchor":anchor})) == Some(Value::Bool(true))
    }

    #[test]
    fn entry_and_passage_disk_format() {
        let entry = make(json!([]));
        assert_eq!(entry, json!({"entryId":"e", "segments":[]}));
        assert!(valid(&entry));
        assert_eq!(resolve(&entry, json!([])), Some(json!([])));

        let link = make(json!([{"fieldId":"a","start":1,"end":6,"raw":"ferry","quoted":true}]));
        assert_eq!(link, json!({"entryId":"e", "segments":[
            {"fieldId":"a","start":1,"end":6,"fingerprint":"d2e97e5ca55b25c7"}
        ]}));
        assert!(valid(&link));
    }

    #[test]
    fn moves_with_edits_in_multiple_fields_using_webkit_offsets() {
        let link = make(json!([
            {"fieldId":"a","start":2,"end":4,"raw":"🚲"},
            {"fieldId":"b","start":0,"end":5,"raw":"ferry"}
        ]));
        let first = json!({"fieldId":"a","text":"On a 🚲"});
        let second = json!({"fieldId":"b","text":"🚲 ferry trip"});
        assert_eq!(resolve(&link, json!([first, second])), Some(json!([
            {"fieldId":"a","start":5,"end":7},
            {"fieldId":"b","start":3,"end":8}
        ])));
        assert!(resolve(&link, json!([second, first])).is_none());
        assert!(resolve(&link, json!([first])).is_none());
        assert!(resolve(&link, json!([first, first, second])).is_none());
        assert!(resolve(&link, json!([first, {"fieldId":"b","text":"train"}])).is_none());
    }

    #[test]
    fn duplicate_text_needs_a_valid_position() {
        let link = make(json!([{"fieldId":"a","start":5,"end":9,"raw":"road"}]));
        let check = |text| resolve(&link, json!([{"fieldId":"a","text":text}]));
        assert_eq!(check("road road").unwrap()[0]["start"], 5);
        assert_eq!(check("road").unwrap()[0]["start"], 0);
        assert!(check("new road, old road").is_none());
        assert!(check("a").is_none());
    }

    #[test]
    fn long_selection_has_constant_storage_and_can_shift() {
        let text = "wind".repeat(20000);
        let link = make(json!([{"fieldId":"a","start":0,"end":80000,"raw":text}]));
        assert!(link.to_string().len() < 150);
        let fields = json!([{"fieldId":"a","text":format!("{}{}", "x".repeat(50000), text)}]);
        assert_eq!(resolve(&link, fields).unwrap()[0]["start"], 50000);
    }

    #[test]
    fn invalid_or_text_bearing_anchors_are_rejected() {
        let part = json!({"fieldId":"a","start":0,"end":2,"raw":"ok"});
        for broken in [
            json!([part,part]),
            json!([{"fieldId":"a","start":0,"end":1,"raw":"🚲"}]),
            json!([{"fieldId":"a","start":1,"end":2,"raw":" "}]),
        ] {
            assert!(process(json!({"op":"make","entryId":"e","segments":broken})).is_none());
        }
        let link = make(json!([part]));
        for (key, value) in [
            ("start", json!(-1)),
            ("start", json!(2)),
            ("end", json!(u64::MAX)),
            ("fieldId", json!("")),
            ("raw", json!("ok")),
            ("fingerprint", json!("not-valid-digits")),
            ("fingerprint", json!("0123456789abcdef0")),
        ] {
            let mut invalid = link.clone();
            invalid["segments"][0][key] = value;
            assert!(!valid(&invalid));
            assert!(resolve(&invalid, json!([])).is_none());
        }
        assert!(!valid(&json!({"entryId":"e","segments":[],"title":"private"})));
    }
}
