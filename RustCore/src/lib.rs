//! Journal snapshots are kept byte-for-byte. Only metadata needed for photo
//! suggestions is materialized during validation.
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{
    ffi::{c_char, CString, OsStr},
    fmt, fs,
    io::{self, Write},
    os::unix::ffi::OsStrExt,
    panic::catch_unwind,
    path::Path,
    ptr, slice,
};

// IgnoredAny skips checks on escaped surrogates and out-of-range exponents.
// Foundation cannot reopen such files. Visit the values without allocating a
// tree of text, formatting or timestamps for each autosave.
struct Discard;

impl<'de> Deserialize<'de> for Discard {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(Discard)
    }
}

impl<'de> Visitor<'de> for Discard {
    type Value = Self;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a JSON value")
    }

    fn visit_unit<E>(self) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self, E> {
        Ok(self)
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self, A::Error> {
        while map.next_entry::<Discard, Discard>()?.is_some() {}
        Ok(self)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self, A::Error> {
        while seq.next_element::<Discard>()?.is_some() {}
        Ok(self)
    }
}

struct IndexRow(Map<String, Value>);

impl<'de> Deserialize<'de> for IndexRow {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        // Require an object for every entry, even when no index is requested.
        struct Entry;
        impl<'de> Visitor<'de> for Entry {
            type Value = IndexRow;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a journal entry")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<IndexRow, A::Error> {
                let mut row = Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    match key.as_str() {
                        "id" | "date" | "attachments" => {
                            row.insert(key, map.next_value()?);
                        }
                        _ => {
                            map.next_value::<Discard>()?;
                        }
                    }
                }
                Ok(IndexRow(row))
            }
        }
        de.deserialize_map(Entry)
    }
}

fn commit(path: &Path, bytes: &[u8]) -> io::Result<()> {
    // Never follow a symlink or replace an unexpected object with the journal.
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() => return Err(io::ErrorKind::InvalidInput.into()),
        Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
        _ => {}
    }
    let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    // NamedTempFile creates a private file (0600) and removes it on error.
    // Staging in the same directory keeps journal bytes on the same volume.
    let mut staged = tempfile::NamedTempFile::new_in(folder)?;
    staged.write_all(bytes)?;
    staged.as_file().sync_data()?;
    staged.persist(path).map_err(|err| err.error)?;
    Ok(())
}

const INVALID_SNAPSHOT: i32 = 1;
const WRITE_FAILED: i32 = 2;
const INVALID_ARGUMENT: i32 = 3;

/// # Safety
/// Both input ranges must be readable for the duration of this call. If non-null,
/// index_json must be aligned, writable and disjoint from the input buffers.
#[no_mangle]
pub unsafe extern "C" fn virtue_write_snapshot(
    json: *const u8,
    json_len: usize,
    path: *const c_char,
    path_len: usize,
    index_json: *mut *mut c_char,
) -> i32 {
    if !index_json.is_null() {
        unsafe { index_json.write(ptr::null_mut()) };
    }
    if json.is_null()
        || path.is_null()
        || json_len > isize::MAX as usize
        || path_len > isize::MAX as usize
    {
        return INVALID_ARGUMENT;
    }
    catch_unwind(|| {
        let bytes = unsafe { slice::from_raw_parts(json, json_len) };
        let name = unsafe { slice::from_raw_parts(path.cast::<u8>(), path_len) };
        let target = Path::new(OsStr::from_bytes(name));
        if !target.is_absolute() || name.contains(&0) {
            return INVALID_ARGUMENT;
        }
        let Ok(entries) = serde_json::from_slice::<Vec<IndexRow>>(bytes) else {
            return INVALID_SNAPSHOT;
        };
        // Construct the entire result before committing the replacement.
        let index = if index_json.is_null() {
            None
        } else {
            let rows: Vec<_> = entries.into_iter().map(|row| row.0).collect();
            let Ok(data) = serde_json::to_vec(&rows) else {
                return INVALID_SNAPSHOT;
            };
            let Ok(value) = CString::new(data) else {
                return INVALID_SNAPSHOT;
            };
            Some(value)
        };
        if commit(target, bytes).is_err() {
            return WRITE_FAILED;
        }
        if let Some(value) = index {
            unsafe { index_json.write(value.into_raw()) };
        }
        0
    })
    .unwrap_or(INVALID_ARGUMENT)
}

/// # Safety
/// Pass null or a live, unmodified string returned by this library.
/// Each index must be freed exactly once.
#[no_mangle]
pub unsafe extern "C" fn virtue_free_index(index_json: *mut c_char) {
    if !index_json.is_null() {
        drop(unsafe { CString::from_raw(index_json) });
    }
}

#[cfg(test)]
mod tests;

mod graph;
mod references;

/// Pure, per-request operations. No path, active journal or process-wide cache.
/// # Safety
/// Supply a readable byte span for this call. Release non-null results once
/// with virtue_free_index.
#[no_mangle]
pub unsafe extern "C" fn virtue_reference_request(json: *const u8, len: usize) -> *mut c_char {
    if json.is_null() || len > isize::MAX as usize {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let bytes = unsafe { slice::from_raw_parts(json, len) };
        let request: Value = serde_json::from_slice(bytes).ok()?;
        let response = match request["op"].as_str()? {
            "index" => graph::index(&request),
            _ => references::process(request),
        }?;
        Some(CString::new(serde_json::to_vec(&response).ok()?).ok()?.into_raw())
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}
