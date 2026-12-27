# Source from the repository root. Use a stable rustup toolchain when the
# invoking GUI shell didn't load Cargo's PATH.
if ! command -v cargo >/dev/null 2>&1; then
    case "$(uname -m)" in
        arm64) rust_arch=aarch64 ;;
        *) rust_arch=$(uname -m) ;;
    esac
    export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:${RUSTUP_HOME:-$HOME/.rustup}/toolchains/stable-$rust_arch-apple-darwin/bin:$PATH"
fi
if ! command -v cargo >/dev/null 2>&1; then
    echo 'Building Virtue requires stable Rust and Cargo (https://rustup.rs).' >&2
    exit 1
fi
export CARGO_TARGET_DIR="${VIRTUE_RUST_BUILD_DIR:-$PWD/RustCore/target}"
# Panic locations in dependencies can embed the developer's home directory.
# Cargo's encoded form preserves spaces in the project and cache paths.
(
    sep=$(printf '\037')
    flags=${CARGO_ENCODED_RUSTFLAGS:-$(printf '%s' "${RUSTFLAGS:-}" | tr -s ' ' '\037')}
    flags="${flags:+$flags$sep}--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo"
    export CARGO_ENCODED_RUSTFLAGS="$flags$sep--remap-path-prefix=$PWD=."
    cargo build --manifest-path RustCore/Cargo.toml --release --locked
    if [ "${VIRTUE_BUILD_SANDBOX:-}" = 1 ]; then
        cargo build --manifest-path RustCore/sandbox/Cargo.toml --release --locked
    fi
)
swiftc_with_core() {
    swiftc -I RustCore/include -L "$CARGO_TARGET_DIR/release" -lvirtue_core -liconv \
        JournalLibrary.swift EditorSnapshots.swift EntryMedia.swift "$@"
}
