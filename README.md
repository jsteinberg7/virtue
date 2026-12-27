<img src="Assets/Virtue.png" alt="" width="88" align="right">

# Virtue

Virtue is a local journal for macOS. Write privately, link passages across entries, and bring in Pages or Word journals. Encryption is optional, and no Virtue account is needed.

[Build](#build-and-run) · [Import](#import-a-journal) · [Chat](#chat) · [Shortcuts](#writing-and-navigation) · [Backups](#protect-and-back-up-a-library) · [Tests](#tests)

## Build and run

Build with macOS 26 or later, Xcode with Swift 6.3 or later, Python 3, Node.js 24 or later and npm, plus stable Rust with Cargo and rust-docs. The first build fetches pinned dependencies. Only Pages imports need Apple Pages. The tested toolchain is Swift 6.4, Node.js 24 and Rust 1.92 on Apple silicon.

```sh
git clone https://github.com/jsteinberg7/virtue.git
cd virtue
./build.sh ./build/Virtue.app
open ./build/Virtue.app
```

For a build that streams Apple Music, enable the MusicKit app service on your team's registered macOS bundle ID. Set `VIRTUE_BUNDLE_ID` to that identifier and `VIRTUE_SIGNING_IDENTITY` to the team's signing identity when running `build.sh`. Swift MusicKit manages the tokens. The default build uses ad hoc signing and plays Apple Music previews. [Apple's MusicKit setup](https://developer.apple.com/documentation/musickit/using-automatic-token-generation-for-apple-music-api)

## Import a journal

To bring in a journal, press ⇧⌘I and select a Pages or Word document. For a password-protected Pages journal, enter the document password in Pages when prompted. Virtue stages the preview and its attachments on an encrypted volume. If your library is unencrypted, choose **Encrypt & Import…** in the preview and set a Virtue password for all your journals and attachments. You can also choose **Import Unencrypted**. An already protected library uses its existing password.

Floating photos in a paragraph appear after its text. To compare an older import that split a word around a photo, import the original document into a new journal. Your existing journal keeps its edits.

The import preview lists content Virtue found, items it skipped or changed, and details it could not verify. After importing, open **File → Import Reviews** or search for **Import reviews** with ⌘P to revisit the report for that journal. Imports made before reports were added have no saved review.

Tables import as editable cells. Use **Insert table** to create one and Tab to move between cells. Virtue imports Pages drawings as images. When Pages supplies a page number but no usable bounds, Virtue keeps an image of the original page. Drawings with uncertain placement are grouped with their source page numbers.

For charts, Virtue uses the original Pages artwork when available and preserves the data supplied by the Word export. If a chart is missing from that export, Virtue uses the original page to recover it. Charts with uncertain placement go in **Recovered charts** with their page numbers.

Standard yellow highlights and explicit bookmarks in the Word export appear in **Saved**. Other highlight colors stay on their text. For a heading such as `First Light (3/14):`, Virtue uses nearby dated entries to identify the year. When the year is ambiguous, the heading keeps its month and day and appears under **Undated**.

Imported lines containing the word `TODO` appear under **Saved → Open revisits**. Matching ignores capitalization. You can jump back to the passage and mark it resolved when you’re done.

## Chat

Chat runs on this Mac by default. Virtue uses Ollama on 127.0.0.1 port 11434 when it is set up, a tool-capable LM Studio model on 127.0.0.1 port 1234 when one is loaded, or Apple Intelligence on supported Macs.

### Optional cloud models

Sign in to OpenCode first with ChatGPT, an OpenAI API key, or an Anthropic API key. In Virtue’s chat model picker, choose **Connect cloud model…**, pick the matching account type, search by model name, and click **Connect**. Availability depends on your plan. The provider gets your messages, chat history, and any journal text or tool results the model uses, and it may charge you. If you lock Virtue, you switch journals, or you switch back to a local model, Virtue asks again before using the cloud model.

### Using chat

Type a question or request in Chat. Use **+** or **@** to attach an entry, a highlighted passage, a whole journal, or a saved chat. Attachments stay with the conversation as you move between entries. New chats start empty. Chat history saves messages and unsent drafts with their journal, using the library’s encryption settings.

Ask “Read my entire journal and look for recurring themes” for a full review. A local model reads the entries in batches and combines its findings. Chat shows progress and how many entries the review covered. Ollama chooses the context window using its local configuration.

Ordinary replies stream from the selected model as it writes. Scroll up to read an earlier message or use the down arrow to return to the latest text. Hover over a sent message or a completed reply to copy it. The copy button is also reachable with Tab. Stop keeps the words already displayed. Retry repeats a read-only question with its original context. Related-entry searches display the answer and clickable passages together after checking the sources.

Ask “When else did I feel this way, and what did I end up doing?” to search the current journal. Open a cited passage to jump to its original wording. Follow-ups use the conversation so far. For longer threads, Virtue selects relevant older messages and recent exchanges that fit the selected model. You can also ask about past chats in this journal.

Ask to change appearance, remap a shortcut, write an entry, or revise a selection. Virtue runs the requested action and shows one result. Writing changes autosave and support Undo. The optional `/app`, `/write`, and `/edit` prefixes work in the same composer.

Except for Apple Intelligence, the OpenCode SDK runs the model and tool loop. Apple Intelligence keeps its native integration. The model has access to Virtue’s tools, including regex search with **grep_journal**. The tools cannot use the shell or files elsewhere on your computer. To review a whole journal in batches, Virtue needs a local model, even if you have a cloud model selected.

Chat and the optional CLI share tools for journal overviews, search, formatting inspection, word counts and editing. An overview samples dated entry titles across the journal. Virtue handles vault access, saves and Undo.

Local in-app chat can run JavaScript for custom calculations on a copy of scoped journal text in an isolated WebAssembly worker. Ask how many nested bullets you wrote last month. Scripts cannot reach files or the network, and they cannot edit your journal directly. It is unavailable to cloud models and the CLI.

Chat gets your question and recent history plus details about the current entry and attachments. It may read the requested text from the active journal automatically, and a cloud model receives the context and tool results it uses. You can switch models during a reply. Your next message uses the new selection, and Virtue remembers local choices on this Mac.

Ask chat to review an import for formatting issues, or run `virtue inspect_formatting` from the CLI. It scans the current journal for possible misplaced headings and runs of blank paragraphs. Expand the scan receipt to browse all current findings by kind and jump to their source paragraphs. Follow-ups retain the earlier scan’s totals and a bounded set of verified examples. A finding describes the stored entry. The original Pages document may be needed to confirm how it was meant to look.

## Local agent CLI

Turn on **Settings → Allow local agents** to let processes running as your macOS user read and edit the unlocked journal. The CLI requires Python 3 and talks to the running Virtue app through a private Unix socket. Locking the library disconnects clients. Run the CLI bundled at `Virtue.app/Contents/Resources/virtue` or link it into a directory on your PATH.

```sh
virtue list-tools
virtue list_entries --json '{"limit":5}'
virtue search_journal --json '{"query":"weekend"}'
```

Use `find_related` with an entry ID and a question to retrieve the same ranked passages available to chat. Every tool returns JSON. For private search queries and writing, use `--stdin` to keep the content out of your shell history. Tool discovery includes argument schemas.

## Writing and navigation

- Open **Settings** from the sidebar gear or with ⌘,. Virtue follows your Mac’s appearance by default. Search for “dark mode” to choose Light or Dark.
- Use ⌘+ or ⌘− to zoom and ⌘0 for actual size. Virtue remembers the zoom level on this Mac.
- Open **Settings → Keyboard Shortcuts** to find a command, record a shortcut, clear its binding, or restore its default. The shortcuts listed here are the defaults.
- Drag the right edge of the sidebar to resize it or drag it closed. The sidebar button and ⌘\ toggle it. Virtue remembers your width.
- Drag the left edge of Chat to change its width. Collapse it to keep writing while a reply finishes, then click Chat to pick up where you left off.
- Journals open at their newest entry. The sidebar and editor show entries by date, oldest first. **New entry** goes to today and selects the new entry in both places. Choose **Settings → Timeline order → Newest first** to reverse the view. Click a sidebar entry and use ↑ or ↓ to browse.
- Click the photo preview beside an entry’s date to open its gallery. Select a photo to see it full size, use the arrow keys to browse, and press Escape to return to the grid. **Link from Photos…** references an original in Apple Photos and can load its preview from iCloud. **Copy from files…** stores a copy in the journal. Use the photo icon in the top toolbar to insert media inline.
- When Photos access is enabled, **From this day** suggests up to six locally available photos taken on the entry date. Click one to attach its reference. You can turn off suggestions in Settings.
- Press ⇧⌘U to associate a song with the current entry. Search Apple Music, paste a music-service link, or choose an audio file for offline playback. Attached songs appear beside the photos above the title. Press Play to listen, click the cover or title to manage songs, or use the track selector to switch between them.
- Adding a track from Amazon Music, Spotify, or Apple Music looks up its public title, artist, and cover art. Virtue saves the available details with the entry so the card also works offline. For an older link, choose **Edit song → Look up song details → Save**. Audio files use their embedded tags and artwork when available.
- On a Spotify track, press **Play** to control the signed-in Spotify desktop app from your entry. macOS asks for Automation access on first use. Spotify determines which tracks your account can play on demand.
- Apple Music’s **Play preview** starts an available sample directly in Virtue with one click. It works without a subscription. A MusicKit-enabled build can also play full catalog tracks with an active Apple Music subscription. Amazon Music uses its official player. **Choose audio file…** plays a recording you already have directly in the entry, offline.
- **Settings → Show song players in entries** loads embedded previews when you view an entry with a preview-only card. Direct playback connects when you press **Play**. Local audio files play offline and are included in encrypted library backups.
- Inline pictures keep their original proportions. When a Word or Pages export supplies a link for a thumbnail, click the linked picture to open it. After removing an inline picture or an entry attachment, use ⌘Z to restore it during the current editing session. ⇧⌘Z reapplies the removal.
- Type `-` or `*` then a space to start a bullet. Tab indents, even the first item, and Shift-Tab outdents. Return continues the list, and on an empty bullet it moves out a level.
- To link a passage across entries, select the text, use **Copy entry or passage link** (⇧⌘C), then paste it into another entry in the same journal.
- Search for “minimap” in ⌘P to show it beside the editor. Drag its left edge to resize it, or double-click the edge to restore the default width. With the edge focused, use ← or → to adjust the width. With the map focused, use the arrow keys, Page Up, or Page Down to scroll.
- Return starts a paragraph with an indented first line. Shift+Return adds a line break within it.
- Click an entry’s date for its start time. Select text and use the clock to see when those characters were inserted. Legacy text shows a time only when one is known.
- Highlight a passage with ⌘D. Use ⌥⌘R to mark it for a revisit and optionally add a question. Open **Saved** with ⇧⌘B to find highlights, resolve or reopen a revisit, or search **All journals**. Use ⌘F or ⇧⌘F to search the current journal. Choose **This entry** in the search bar to narrow the results.
- Enter Zen mode with ⇧⌘D. Move the pointer to the top edge to reveal **Exit Zen mode**, or press Escape.

## Music services

Searching for a song contacts Apple’s music catalog. Opening an embedded player connects to the music provider you selected.

## Protect and back up a library

On first launch, Virtue offers password protection before you start writing. This encrypts journals, timestamps, bookmarks, and attachments on disk. The library locks on screen lock and sleep. Source documents and earlier system backups have their own protection. If you choose **Continue Unencrypted**, you can enable protection later in Settings. Use **File → Lock Library** (⌃⌘L) to lock an encrypted library. Keep the password somewhere safe. Virtue has no password recovery.

To unlock with a fingerprint, search Settings for **Touch ID** in a password-protected library. Enrollment checks the library password and asks macOS to verify your fingerprint. After setup, Touch ID prompts automatically when you open your locked library. If you cancel, choose **Use Password…** or **Unlock with Touch ID** to try again. The unlock credential is bound to this Mac’s Secure Enclave and enrolled fingerprints. Keep the library password for recovery or a different Mac.

Search Settings for **Back Up Library** to save all journals, copied media, and Photos references in an encrypted `.dmg`. Linked originals stay in Apple Photos and need their own backup. A reference can become unavailable if the original is deleted, Photos access changes, or you restore on another Mac. You choose the backup password when saving. **Restore Library Backup** in Settings opens the image with that password and adds the journals as new copies.

Virtue offers the option to back up libraries automatically. This feature is opt-in during onboarding, and can also be enabled later via **Settings → Automatic iCloud backups → Set up**. New automatic backups of an encrypted library use your library password. If you enable backups later, unlock the library again to start. Unencrypted libraries need a separate backup password, which Virtue stores in this Mac’s login Keychain. Earlier backups keep their original passwords. Keep a copy of the password somewhere you can access from another device.

Virtue creates an encrypted archive in **iCloud Drive → Virtue Backups**. After changes, it saves another archive following two minutes of inactivity, 15 seconds away from the app, or a normal quit. Reading alone creates no new archive. Sleep and locking take priority over a running backup. Pending changes retry when the library is available again.

Settings shows the last archive written. iCloud Drive handles the upload, including when the Mac reconnects. Virtue retains the 14 newest confirmed uploads from this setup and keeps archives whose upload is pending or unknown. On a replacement Mac, download an archive, choose **Restore Library Backup**, and enter the backup password. Linked Apple Photos originals still need their own backup.

## Tests

Run the suite from the repository root on a Mac with a graphical session. The UI tests run in the background, direct keyboard and mouse events to their own windows, and use temporary sample libraries.

```sh
./tests/run.sh
```

The optional `--live-models` tests need Apple Intelligence and `qwen3:0.6b` installed in Ollama.

```sh
./tests/run.sh --live-models
```

In bug reports and test cases, use made-up entries and images only.

## License

Virtue and its bundled demo illustrations are available under the [MIT License](LICENSE). Dependency notices are in the built app under `Contents/Resources`, including `AgentKit-NOTICES.txt`, `ChatUI-NOTICES.txt`, `OpenCode/NOTICES.txt`, `RustCore-NOTICES.txt`, and `RustCore-COPYRIGHT-library.html`.
