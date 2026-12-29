#!/bin/sh
set -eu
cd "$(dirname "$0")"
dest="${1:-$HOME/Applications/Virtue.app}"
if [ ! -x ChatUI/node_modules/.bin/esbuild ] || ! cmp -s ChatUI/package-lock.json ChatUI/node_modules/.virtue-package-lock; then
    npm --prefix ChatUI ci --include=dev --no-audit --no-fund
    cp ChatUI/package-lock.json ChatUI/node_modules/.virtue-package-lock
fi
npm --prefix ChatUI run build
mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources/Web"
set --
if [ "${VIRTUE_ONBOARDING_TEST:-}" = 1 ]; then
    set -- -Onone -D ONBOARDING_TEST tests/OnboardingCheck.swift
elif [ "${VIRTUE_VAULT_UI_TEST:-}" = 1 ]; then
    set -- -D VAULT_UI_TEST tests/VaultLifecycleCheck.swift
elif [ "${VIRTUE_LOCAL_AGENT_TEST:-}" = 1 ]; then
    set -- -D LOCAL_AGENT_TEST tests/LocalAgentAppCheck.swift
elif [ "${VIRTUE_SESSION_QUIT_TEST:-}" = 1 ]; then
    set -- -D SESSION_QUIT_TEST tests/SessionQuitCheck.swift
elif [ "${VIRTUE_PROTECTED_IMPORT_TEST:-}" = 1 ]; then
    set -- -Onone -D PROTECTED_IMPORT_TEST tests/ProtectedImportCheck.swift
fi
VIRTUE_BUILD_SANDBOX=1
. ./RustCore/build-env.sh
mkdir -p "$dest/Contents/Helpers"
worker="$dest/Contents/Helpers/virtue-sandbox"
install -m 755 "$CARGO_TARGET_DIR/release/virtue-sandbox" "$worker"
codesign --force --sign "${VIRTUE_SIGNING_IDENTITY:--}" "$worker"
. ./AgentKit/build-env.sh
swiftc_with_agentkit -I RustCore/include -L "$CARGO_TARGET_DIR/release" -lvirtue_core -liconv EditorSnapshots.swift ReferenceBridge.swift -O "$@" main.swift IdeaUI.swift IdeaReceiver.swift Onboarding.swift BackgroundTestUI.swift AutoBackup.swift AutoBackupSetup.swift BackupUploadStatus.swift AutoBackupUI.swift WritingSessionBackup.swift JournalSandbox.swift ChatToolRouter.swift ChatActions.swift OpenCodeHost.swift OpenCodePicker.swift OpenCodeAuth.swift LocalAgentServer.swift LocalAgentUI.swift EditorUndo.swift KeyboardShortcuts.swift DiskImage.swift Vault.swift BiometricCredential.swift BackupRecovery.swift TouchIDUnlockUI.swift VaultScreen.swift VaultUI.swift LibraryBackup.swift LibraryBackupUI.swift ImportDiagrams.swift PagesExport.swift ImportPreviewStorage.swift ImportMediaPreview.swift ImportChoiceView.swift ImportCorrections.swift ImportReviewDisplay.swift JournalImport.swift ImportActivity.swift JournalImportUI.swift JournalLibrary.swift Focus.swift Reflection.swift JournalSearch.swift ReflectionSmoke.swift MusicCatalog.swift SongMetadata.swift LocalSongMetadata.swift AppleSongPlayback.swift SpotifySongPlayback.swift AppleSongPreview.swift SongPlaybackController.swift PhotosLibrary.swift EntryMedia.swift -o "$dest/Contents/MacOS/Virtue" -framework AppKit -framework WebKit
# Remove debug object references, including the developer's absolute paths.
binary="$dest/Contents/MacOS/Virtue"
if codesign -d "$binary" >/dev/null 2>&1; then codesign --remove-signature "$binary"; fi
/usr/bin/strip -S "$binary"
# Stage only declared resources. A local Web directory can contain private files.
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
resources="$stage/Resources"
mkdir -p "$resources/Web/photos"
python3 - "$resources/Web" <<'PY'
from html.parser import HTMLParser
from pathlib import Path
import re, shutil, sys

web = Path(sys.argv[1])

def copy_asset(source, target):
    if any(p.is_symlink() for p in source.parents) or source.is_symlink() or not source.is_file():
        raise SystemExit(f"Expected regular file: {source}")
    shutil.copyfile(source, target / source.name)

class WebAssets(HTMLParser):
    def handle_starttag(self, tag, attrs):
        if tag not in ("script", "link"):
            return
        name = dict(attrs).get("src" if tag == "script" else "href")
        if name is None:
            return
        if not re.fullmatch(r"[\w-][\w.-]*\.(js|css)", name):
            raise SystemExit(f"Unexpected Web asset: {name}")
        copy_asset(Path("Web") / name, web)

copy_asset(Path("Web/index.html"), web)
copy_asset(Path("Web/shortcuts.json"), web)
WebAssets().feed((web / "index.html").read_text(encoding="utf-8"))
for name in ("coast.jpg", "shore.jpg"):
    copy_asset(Path("Assets/Demo") / name, web / "photos")
PY
sh OpenCode/package.sh "$resources/OpenCode"
sh OpenCode/check-bundle.sh "$resources/OpenCode"
cp Assets/Virtue.icns "$resources/Virtue.icns"
cp LICENSE "$resources/LICENSE"
cp ChatUI/THIRD-PARTY-NOTICES.txt "$resources/ChatUI-NOTICES.txt"
(
    set -e
    cd "$agentkit_scratch/checkouts"
    for notice in AnyLanguageModel/LICENSE EventSource/LICENSE.md JSONSchema/LICENSE.md \
        swift-collections/LICENSE.txt swift-http-types/LICENSE.txt swift-http-types/NOTICE.txt \
        swift-syntax/LICENSE.txt; do
        printf '%s\n\n' "$notice"
        cat "$notice"
        printf '\n\n'
    done
) > "$resources/AgentKit-NOTICES.txt"
python3 RustCore/notices.py "$resources"
cp importer.py pages_geometry.py "$resources/"
install -m 755 CLI/virtue "$resources/virtue"
rsync -rp --ignore-times --delete "$resources/" "$dest/Contents/Resources/"
cp Info.plist "$dest/Contents/Info.plist"
# Onboarding tests exercise AppKit sheets. Register as background-only
# before launch, in addition to the runtime activation guard.
if [ "${VIRTUE_ONBOARDING_TEST:-}" = 1 ]; then
    plutil -insert LSBackgroundOnly -bool true "$dest/Contents/Info.plist"
fi
if [ -n "${VIRTUE_BUNDLE_ID:-}" ]; then
    plutil -replace CFBundleIdentifier -string "$VIRTUE_BUNDLE_ID" "$dest/Contents/Info.plist"
fi
codesign --force --sign "${VIRTUE_SIGNING_IDENTITY:--}" "$dest"
