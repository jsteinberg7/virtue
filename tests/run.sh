#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--live-models" ]; }; then
    echo 'Usage: tests/run.sh [--live-models]' >&2
    exit 2
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/virtue-tests.XXXXXX")
trap 'rm -rf "$work"' EXIT
/usr/bin/python3 -B -m unittest discover -s tests
/usr/bin/python3 -B iPhone/Tests/test_renew.py
sh build.sh "$work/Virtue.app"
codesign --verify --strict "$work/Virtue.app"
"$work/Virtue.app/Contents/MacOS/Virtue" --smoke-test
. ./RustCore/build-env.sh
cargo test --manifest-path RustCore/sandbox/Cargo.toml --release --locked
swiftc JournalSandbox.swift tests/JournalSandboxCheck.swift -o "$work/journal-sandbox-check"
"$work/journal-sandbox-check"
swiftc_with_core ReferenceBridge.swift BackgroundTestUI.swift EditorUndo.swift tests/WebCheck.swift -o "$work/web-check" -framework AppKit -framework WebKit
"$work/web-check" "$work/Virtue.app/Contents/Resources/Web" tests/*-check.js
swiftc IdeaReceiver.swift tests/IdeaReceiverCheck.swift -o "$work/idea-receiver-check"
"$work/idea-receiver-check"
swiftc iPhone/Sources/Idea.swift IdeaReceiver.swift iPhone/Tests/DeliveryCheck.swift -o "$work/idea-delivery-check"
"$work/idea-delivery-check"
swiftc BackgroundTestUI.swift KeyboardShortcuts.swift tests/ShortcutCheck.swift -framework AppKit -o "$work/shortcut-check"
"$work/shortcut-check" Web/shortcuts.json
swiftc JournalImport.swift ImportDiagrams.swift PagesExport.swift tests/ImportCheck.swift -framework AppKit -o "$work/import-check"
"$work/import-check" importer.py "$work/synthetic-import.json"
{
    printf 'const importedEntries = '
    cat "$work/synthetic-import.json"
    printf '\n'
    cat tests/imported-saved-ui.js
} > "$work/imported-saved-ui.js"
"$work/web-check" "$work/Virtue.app/Contents/Resources/Web" "$work/imported-saved-ui.js"
swiftc ImportDiagrams.swift tests/DiagramImportCheck.swift -o "$work/diagram-check"
"$work/diagram-check"
swiftc DiskImage.swift ImportPreviewStorage.swift tests/ImportPreviewStorageCheck.swift -o "$work/preview-check"
"$work/preview-check"
swiftc BackgroundTestUI.swift ImportMediaPreview.swift tests/ImportMediaPreviewCheck.swift -o "$work/import-media-check"
"$work/import-media-check"
swiftc BackgroundTestUI.swift JournalImport.swift ImportDiagrams.swift PagesExport.swift ImportChoiceView.swift tests/ImportChoiceCheck.swift -o "$work/import-choice-check"
"$work/import-choice-check"
swiftc JournalImport.swift ImportDiagrams.swift PagesExport.swift ImportCorrections.swift tests/ImportCorrectionsCheck.swift -o "$work/import-corrections-check"
"$work/import-corrections-check"
swiftc BackgroundTestUI.swift JournalImport.swift ImportDiagrams.swift PagesExport.swift ImportCorrections.swift ImportChoiceView.swift ImportMediaPreview.swift ImportReviewDisplay.swift tests/ImportReviewDisplayCheck.swift -o "$work/import-display-check"
"$work/import-display-check"
swiftc tests/MusicPrivacyCheck.swift MusicCatalog.swift -o "$work/music-check"
"$work/music-check"
swiftc MusicCatalog.swift SongMetadata.swift tests/SongMetadataCheck.swift -o "$work/song-metadata"
"$work/song-metadata"
swiftc MusicCatalog.swift SongMetadata.swift LocalSongMetadata.swift tests/LocalSongMetadataCheck.swift -o "$work/local-song-metadata"
"$work/local-song-metadata"
swiftc AppleSongPlayback.swift tests/AppleSongPlaybackCheck.swift -o "$work/apple-song-check"
"$work/apple-song-check"
swiftc SpotifySongPlayback.swift tests/SpotifySongPlaybackCheck.swift -o "$work/spotify-song-check"
"$work/spotify-song-check"
swiftc MusicCatalog.swift SongMetadata.swift AppleSongPlayback.swift SpotifySongPlayback.swift AppleSongPreview.swift SongPlaybackController.swift tests/SongPlaybackControllerCheck.swift -o "$work/playback-controller-check"
"$work/playback-controller-check"
swiftc MusicCatalog.swift SongMetadata.swift AppleSongPlayback.swift SpotifySongPlayback.swift AppleSongPreview.swift SongPlaybackController.swift tests/AppleSongPreviewCheck.swift -o "$work/apple-preview-check"
"$work/apple-preview-check"
swiftc BackgroundTestUI.swift JournalLibrary.swift PhotosLibrary.swift tests/PhotosLibraryCheck.swift -o "$work/photos-check"
"$work/photos-check"
cargo test --manifest-path RustCore/Cargo.toml --locked
swiftc_with_core tests/EditorSnapshotsCheck.swift -o "$work/snapshot-check"
"$work/snapshot-check"
swiftc_with_core tests/EntryMediaCheck.swift -o "$work/entry-media-check"
"$work/entry-media-check"
swiftc BackgroundTestUI.swift JournalLibrary.swift EntryMedia.swift tests/MediaFilePickerCheck.swift -o "$work/media-picker-check"
"$work/media-picker-check"
swiftc_with_core DiskImage.swift LibraryBackup.swift MusicCatalog.swift tests/BackupCheck.swift -o "$work/backup-check"
"$work/backup-check"
swiftc DiskImage.swift AutoBackupSetup.swift tests/AutoBackupSetupCheck.swift -o "$work/setup-check"
"$work/setup-check"
swiftc_with_core DiskImage.swift Vault.swift AutoBackupSetup.swift LibraryBackup.swift MusicCatalog.swift BackupUploadStatus.swift AutoBackup.swift tests/PasswordBackupCheck.swift -o "$work/password-backup-check"
"$work/password-backup-check"
swiftc_with_core DiskImage.swift LibraryBackup.swift MusicCatalog.swift BackupUploadStatus.swift AutoBackup.swift tests/AutoBackupCheck.swift -o "$work/auto-backup-check"
"$work/auto-backup-check"
swiftc_with_core DiskImage.swift LibraryBackup.swift MusicCatalog.swift BackupUploadStatus.swift AutoBackup.swift WritingSessionBackup.swift tests/WritingSessionBackupCheck.swift -o "$work/session-check"
"$work/session-check"
swiftc BiometricCredential.swift BackupRecovery.swift tests/BiometricCredentialCheck.swift -o "$work/biometric-check"
"$work/biometric-check"
swiftc LocalAgentServer.swift tests/LocalAgentServerCheck.swift -o "$work/local-agent-check"
python3 tests/local-agent-cli-check.py "$work/local-agent-check" CLI/virtue
. ./AgentKit/build-env.sh
swiftc_with_agentkit OpenCodeHost.swift tests/OpenCodeHostCheck.swift -o "$work/opencode-host-check"
"$work/opencode-host-check"
swiftc OpenCodeAuth.swift OpenCodePicker.swift tests/OpenCodeAuthCheck.swift -o "$work/auth-check"
"$work/auth-check"
swiftc BackgroundTestUI.swift OpenCodeAuth.swift OpenCodePicker.swift tests/CloudPickerCheck.swift -o "$work/cloud-picker-check"
"$work/cloud-picker-check"
sh OpenCode/check.sh "$work"
swift test --package-path AgentKit --scratch-path "$agentkit_scratch" --force-resolved-versions -c release
swiftc_with_agentkit ChatToolRouter.swift Reflection.swift JournalSearch.swift tests/ChatToolRouterCheck.swift -o "$work/router-check"
"$work/router-check"
swiftc BackupUploadStatus.swift tests/BackupUploadStatusCheck.swift -o "$work/upload-check"
"$work/upload-check"
swiftc_with_core tests/JournalDeletionCheck.swift -o "$work/delete-check"
"$work/delete-check"
swiftc_with_core tests/SavedChatSearchCheck.swift -o "$work/chat-search-check"
"$work/chat-search-check"
VIRTUE_LOCAL_AGENT_TEST=1 ./build.sh "$work/LocalAgent.app"
"$work/LocalAgent.app/Contents/MacOS/Virtue" --smoke-test
VIRTUE_SESSION_QUIT_TEST=1 ./build.sh "$work/SessionQuit.app"
"$work/SessionQuit.app/Contents/MacOS/Virtue" --smoke-test
./tests/run-storage-model.sh "$@"
if [ "${1:-}" = "--live-models" ]; then
    "$work/Virtue.app/Contents/MacOS/Virtue" --reflection-smoke-test
fi
./tests/run-vault-ui.sh
./tests/run-protected-import.sh
