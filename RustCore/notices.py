"""Stage license notices for the Rust static library and sandbox."""
import json
import shutil
import subprocess
import sys
from pathlib import Path


core = Path(__file__).resolve().parent


def output(*args):
    return subprocess.check_output(args, cwd=core, text=True)


def dependencies(host):
    seen = set()
    for manifest in ("Cargo.toml", "sandbox/Cargo.toml"):
        graph = json.loads(output("cargo", "metadata", "--format-version", "1", "--locked",
                                  "--offline", "--filter-platform", host, "--manifest-path", manifest))
        for package in graph["packages"]:
            if package["id"] != graph["resolve"]["root"] and package["id"] not in seen:
                seen.add(package["id"])
                yield package


def license_files(package):
    name, version = package["name"], package["version"]
    root = Path(package["manifest_path"]).parent
    for filename in ("COPYRIGHT", "NOTICE"):
        if (root / filename).is_file():
            yield root / filename

    terms = package["license"] or ""
    if terms == "Zlib":
        yield root / "LICENSE"
        return
    if "MIT" not in terms.split(" OR ") and terms != "MIT/Apache-2.0":
        raise SystemExit("Review license for " + name)

    # These crates omit the repository license or their embedded guest's notices.
    bundled = core / "sandbox/licenses"
    if name in ("wasmi", "wasmi_core", "wasmi_ir", "wasmi_collections", "wasmparser"):
        yield bundled / f"{name.split('_')[0]}-{version}.txt"
        return
    filenames = ("LICENSE", "LICENSE.txt", "LICENSE.md") if terms == "MIT" else ()
    for filename in ("LICENSE-MIT", "LICENSE-MIT.md") + filenames:
        if (root / filename).is_file():
            yield root / filename
            break
    else:
        raise SystemExit("Missing license for " + name)
    if name == "tessera-quickjs-wasm":
        yield bundled / f"{name}-{version}.txt"


dest = Path(sys.argv[1])
host = next(line.split()[1] for line in output("rustc", "-vV").splitlines() if line.startswith("host:"))
docs = Path(output("rustc", "--print", "sysroot").strip()) / "share/doc/rust"
shutil.copyfile(docs / "COPYRIGHT-library.html", dest / "RustCore-COPYRIGHT-library.html")
with (dest / "RustCore-NOTICES.txt").open("w", encoding="utf-8") as notices:
    print("Rust Standard Library", output("rustc", "--version"), file=notices)
    print((docs / "licenses/MIT.txt").read_text(encoding="utf-8"), file=notices)
    groups = {}
    for package in dependencies(host):
        groups.setdefault(tuple(license_files(package)), []).append(package)
    for paths, packages in groups.items():
        for package in packages:
            print(package["name"], package["version"], file=notices)
        for path in paths:
            print(path.read_text(encoding="utf-8"), file=notices)
