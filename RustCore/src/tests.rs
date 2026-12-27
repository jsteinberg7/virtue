use super::*;
use std::ffi::CStr;
use std::os::unix::fs::{symlink, PermissionsExt};
use tempfile::tempdir;

fn write(path: &Path, json: &[u8], index: *mut *mut c_char) -> i32 {
    let path = path.as_os_str().as_bytes();
    unsafe {
        virtue_write_snapshot(
            json.as_ptr(),
            json.len(),
            path.as_ptr().cast(),
            path.len(),
            index,
        )
    }
}

#[test]
fn opaque_snapshot_and_projected_metadata() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("café.json");
    let json = r#" [
      {"id":"A","date":"2025-02-03","title":"Sample","attachments":[
         {"type":"image","photoId":"one"},
         {"type":"video","photoId":"two","src":null}
       ],"blocks":[{"type":"text","text":"hello 🌲","marks":[true,1,-2,1.25,null]}]},
      {"id":"B","attachments":[false],"body":"\uD83C\uDF32"},
      {}
    ] "#
    .as_bytes();
    let mut index = ptr::null_mut();
    assert_eq!(write(&file, json, &mut index), 0);
    assert_eq!(fs::read(&file).unwrap(), json);
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!index.is_null());
    let result: Value =
        unsafe { serde_json::from_slice(CStr::from_ptr(index).to_bytes()).unwrap() };
    unsafe { virtue_free_index(index) };
    assert_eq!(
        result,
        serde_json::json!([
            {"id":"A","date":"2025-02-03","attachments":[
                {"type":"image","photoId":"one"},
                {"type":"video","photoId":"two","src":null}
            ]},
            {"id":"B","attachments":[false]},
            {}
        ])
    );
    // A deliberate clear replaces the previous file even without an index.
    assert_eq!(write(&file, b"[]", ptr::null_mut()), 0);
    assert_eq!(fs::read(&file).unwrap(), b"[]");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn malformed_body_cannot_replace_last_good_save() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("snapshot");
    let original = br#"[{"id":"one"}]"#;
    fs::write(&file, original).unwrap();
    let bad: &[&[u8]] = &[
        b"",
        b"null",
        b"{}",
        b"[{},true]",
        b"[[]]",
        b"[{},null]",
        b"[{}]x",
        b"[{\"body\":\"\xff\"}]",
        br#"[{"blocks":[{"text":"\uDFFF"}]}]"#,
        br#"[{"body":{"depth":[7,]}}]"#,
        br#"[{"body":[1e999]}]"#,
        br#"[{"attachments":[{"photoId":"\uD800"}]}]"#,
    ];
    for bytes in bad {
        let mut index = ptr::dangling_mut();
        assert_eq!(write(&file, bytes, &mut index), INVALID_SNAPSHOT);
        assert!(index.is_null());
        assert_eq!(fs::read(&file).unwrap(), original);
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn refusing_unsafe_destinations_and_invalid_buffers() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("original");
    let link = dir.path().join("link");
    fs::write(&file, b"[{}]").unwrap();
    symlink(&file, &link).unwrap();
    for path in [&link, dir.path(), &dir.path().join("absent/file.json")] {
        let mut index = ptr::dangling_mut();
        assert_eq!(write(path, b"[]", &mut index), WRITE_FAILED);
        assert!(index.is_null());
    }
    assert!(link.is_symlink());
    assert_eq!(fs::read(&file).unwrap(), b"[{}]");
    assert_eq!(
        write(Path::new("relative"), b"[]", ptr::null_mut()),
        INVALID_ARGUMENT
    );
    assert_eq!(
        write(Path::new("/\0invalid"), b"[]", ptr::null_mut()),
        INVALID_ARGUMENT
    );
    let mut index = ptr::dangling_mut();
    unsafe {
        assert_eq!(
            virtue_write_snapshot(ptr::null(), 0, ptr::null(), 0, &mut index),
            INVALID_ARGUMENT
        );
        assert!(index.is_null());
        virtue_free_index(ptr::null_mut());
    }
}
