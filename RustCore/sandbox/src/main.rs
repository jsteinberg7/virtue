//! A single synchronous calculation per process. Only the pinned QuickJS guest
//! runs in Wasmi. There is no WASI, native JS binding or provider connection.
use flate2::read::GzDecoder;
use serde_json::{json, Value};
use std::io::{self, Read};
use wasmi::{Config, Engine, Linker, Module, Store, StoreLimitsBuilder};

const MAX_INPUT: usize = 9 * 1024 * 1024;
const MAX_OUTPUT: usize = 16 * 1024;
const FUEL: u64 = 6_000_000_000;
const INVALID: &str =
    "Provide a synchronous JavaScript function body and a smaller entry selection.";
const LIMIT: &str = "Calculation stopped. Use fewer entries or a simpler calculation.";
const TOO_LARGE: &str = "Result is too large. Return a summary of up to 16 KiB.";
const INTERNAL: &str = "The local JavaScript engine could not start.";

// Keep data out of executable source. Don't forward exception messages, which
// can contain private data, or let the guest choose the host's response envelope.
const SCRIPT: &str = r#"
delete globalThis.host;
delete globalThis.log;
export function analyze({code, entries}) {
    let fn;
    try { fn = Function("entries", '"use strict";\n' + code); }
    catch { return [1]; }
    try {
        const result = fn(entries);
        if (result === undefined || typeof result === "function" || typeof result === "symbol"
            || typeof result?.then === "function") return [2];
        return [0, result];
    } catch { return [3]; }
}
"#;

fn compute(input: &[u8], fuel: u64) -> Result<Value, &'static str> {
    if input.len() > MAX_INPUT {
        return Err(INVALID);
    }
    let data: Value = serde_json::from_slice(input).map_err(|_| INVALID)?;
    let code = data["code"].as_str().ok_or(INVALID)?;
    if code.trim().is_empty() || code.len() > 16384 || !data["entries"].is_array() {
        return Err(INVALID);
    }
    drop(data);
    let mut config = Config::default();
    config.consume_fuel(true);
    let engine = Engine::new(&config);
    let mut bytes = Vec::with_capacity(tessera_quickjs_wasm::WASM_LEN);
    GzDecoder::new(tessera_quickjs_wasm::WASM_GZ)
        .read_to_end(&mut bytes)
        .map_err(|_| INTERNAL)?;
    let module = Module::new(&engine, bytes).map_err(|_| INTERNAL)?;
    let limits = StoreLimitsBuilder::new()
        .instances(1)
        .memories(1)
        .tables(1)
        .table_elements(65536)
        .memory_size(128 * 1024 * 1024)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|state| state);
    store.set_fuel(fuel).map_err(|_| INTERNAL)?;
    let mut linker = Linker::new(&engine);
    // The guest's imports are inert even if a script obtains a reference to
    // its built-ins. Never read guest pointers from host callbacks.
    linker
        .func_wrap("env", "tessera_log", |_: i32, _: i32| {})
        .map_err(|_| INTERNAL)?;
    linker
        .func_wrap("env", "tessera_host", |_: i32, _: i32, _: i32, _: i32| 0i32)
        .map_err(|_| INTERNAL)?;
    linker
        .func_wrap("env", "tessera_reply", |_: i32| {})
        .map_err(|_| INTERNAL)?;
    linker
        .func_wrap("env", "__rquickjs_host_now_us", || 0.0f64)
        .map_err(|_| INTERNAL)?;
    let instance = linker
        .instantiate_and_start(&mut store, &module)
        .map_err(|_| INTERNAL)?;
    let memory = instance.get_memory(&store, "memory").ok_or(INTERNAL)?;
    let alloc = instance
        .get_typed_func::<u32, u32>(&store, "buf_alloc")
        .map_err(|_| INTERNAL)?;
    let mut put = |bytes: &[u8]| {
        let len = bytes.len() as u32;
        let ptr = alloc.call(&mut store, len).map_err(|_| LIMIT)?;
        memory
            .write(&mut store, ptr as usize, bytes)
            .map_err(|_| LIMIT)?;
        Ok::<_, &'static str>((ptr, len))
    };
    let (name, n) = put(b"analysis.js")?;
    let (script, s) = put(SCRIPT.as_bytes())?;
    let (func, f) = put(b"analyze")?;
    let (context, c) = put(input)?;
    let (empty, _) = put(&[0; 4])?;
    let load = instance
        .get_typed_func::<(u32, u32, u32, u32, u32), u32>(&store, "load")
        .map_err(|_| INTERNAL)?;
    let call = instance
        .get_typed_func::<(u32, u32, u32, u32, u32, u32), u32>(&store, "call")
        .map_err(|_| INTERNAL)?;
    if load
        .call(&mut store, (name, n, script, s, 48 * 1024 * 1024))
        .map_err(|_| LIMIT)?
        != 0
    {
        return Err(INTERNAL);
    }
    if call
        .call(&mut store, (func, f, context, c, empty, 0))
        .map_err(|_| LIMIT)?
        != 0
    {
        return Err(LIMIT);
    }
    let mut read = |key| {
        instance
            .get_typed_func::<(), u32>(&store, key)
            .map_err(|_| INTERNAL)?
            .call(&mut store, ())
            .map(|v| v as usize)
            .map_err(|_| LIMIT)
    };
    let len = read("out_len")?;
    if len > MAX_OUTPUT {
        return Err(TOO_LARGE);
    }
    let mut bytes = vec![0; len];
    let ptr = read("out_ptr")?;
    memory.read(&store, ptr, &mut bytes).map_err(|_| LIMIT)?;
    let mut out: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    match out[0].as_u64() {
        Some(0) if out.as_array().is_some_and(|a| a.len() == 2) => Ok(out[1].take()),
        Some(1) => Err("JavaScript syntax error. Supply only the function body."),
        Some(2) => Err("Use return to provide a synchronous JSON value."),
        _ => Err("JavaScript failed. Check the entry fields and return JSON."),
    }
}

fn main() {
    // A second deadline independent of the parent, including if the app exits.
    unsafe {
        libc::alarm(5);
    }
    let mut input = Vec::new();
    let result = io::stdin()
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut input)
        .map_err(|_| INVALID)
        .and_then(|_| compute(&input, FUEL));
    let reply = match result {
        Ok(value) => json!({"result":value}),
        Err(error) => json!({"error":error}),
    };
    println!("{reply}");
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(code: &str) -> Result<Value, &'static str> {
        let input = json!({"code":code, "entries":[
            {"title":"North", "text":"Hello", "blocks":[{"text":"Hello","bulletDepth":1}]},
            {"title":"South", "text":"globalThis.secret=42; 🐢", "blocks":[]}
        ]});
        compute(input.to_string().as_bytes(), FUEL)
    }

    #[test]
    fn computes_and_isolates() {
        assert_eq!(run("globalThis.secret=1; entries.pop(); return entries.map(e=>e.blocks.filter(b=>b.bulletDepth).length)"),Ok(json!([1])));
        assert_eq!(
            run("return [entries.length,entries[1].text,typeof secret]"),
            Ok(json!([2, "globalThis.secret=42; 🐢", "undefined"]))
        );
        assert_eq!(
            run("return {error:'not an outer error',changed:true}"),
            Ok(json!({"error":"not an outer error","changed":true}))
        );
    }
    #[test]
    fn no_host_apis() {
        assert_eq!(run("return [typeof host,typeof log,typeof process,typeof require,typeof fetch,typeof Bun,typeof document,typeof WebAssembly,typeof XMLHttpRequest,typeof WebSocket].every(s=>s==='undefined')"),Ok(json!(true)));
        for code in [
            "return fetch('https://invalid.example')",
            "return require('fs').readFileSync('/dummy')",
            "return window.webkit.messageHandlers.app",
            "return host('write',{})",
        ] {
            assert!(run(code).is_err());
        }
    }
    #[test]
    fn failure_is_bounded_and_does_not_echo_writing() {
        for code in [
            "throw Error(entries[0].text)",
            "return )",
            "return Promise.resolve(42)",
            "const x=1",
            "return new ArrayBuffer(256*1024*1024)",
            "while(true){}",
        ] {
            assert!(!run(code).unwrap_err().contains("Hello"));
        }
        assert_eq!(run("return 'x'.repeat(20000)"), Err(TOO_LARGE));
        assert_eq!(run(&"x".repeat(16385)), Err(INVALID));
        assert_eq!(
            compute(br#"{"code":"return 42","entries":[]}"#, 1),
            Err(LIMIT)
        );
        assert_eq!(run("return 1+1"), Ok(json!(2)));
    }
}
