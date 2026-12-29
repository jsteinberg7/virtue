import SwiftUI
import VisionKit
import AppIntents
import UniformTypeIdentifiers

@main struct VirtueIdeas: App {
    var body: some Scene {
        WindowGroup { CaptureView() }
    }
}

struct CaptureIdea: AppIntent {
    static let title: LocalizedStringResource = "Capture an idea"
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    func perform() async throws -> some IntentResult { .result() }
}

struct IdeaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CaptureIdea(), phrases: [
            "Capture an idea in \(.applicationName)",
            "Open \(.applicationName)"
        ], shortTitle: "Capture an idea", systemImageName: "square.and.pencil")
    }
}

private struct CaptureView: View {
    @Environment(\.scenePhase) private var phase
    @State private var paired = false
    @State private var setup = false
    @State private var busy = false
    @State private var error = ""
    @State private var draft = ""
    @State private var sent = false
    @FocusState private var writing: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment:.leading, spacing:16) {
                if paired {
                    editor
                } else {
                    Spacer()
                    Image(systemName:"sparkles").font(.system(size:36))
                    Text("A place for your next thought").font(.largeTitle.bold())
                    Text("Capture ideas here and find them in Saved on your Mac. Virtue encrypts each idea before sending it through iCloud Drive.")
                        .foregroundStyle(.secondary)
                    Button("Pair with Mac") { setup = true }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                    Spacer()
                }
                if !error.isEmpty { Text(error).font(.callout).foregroundStyle(.red) }
            }
            .padding(22)
            .frame(maxWidth:.infinity, alignment:.leading)
            .toolbar {
                if paired {
                    ToolbarItem(placement:.topBarLeading) {
                        Button { setup = true } label: { Image(systemName:"gearshape") }
                            .accessibilityLabel("Pairing settings").disabled(busy)
                    }
                    ToolbarItem(placement:.topBarTrailing) {
                        Button("Send", action:send).bold().disabled(busy || !Idea.canSend(draft))
                    }
                }
            }
            .onAppear(perform:refresh)
            .sheet(isPresented:$setup, onDismiss:refresh) { SetupView(paired:paired) }
            .onChange(of:phase) { _, state in
                if state == .active && !setup && paired { writing = true }
            }
        }
        .overlay {
            if phase != .active { Color(uiColor:.systemBackground).ignoresSafeArea() }
        }
    }

    @ViewBuilder private var editor: some View {
        Label("New idea",systemImage:"sparkles").font(.headline)
        TextEditor(text:$draft)
            .font(.title3).focused($writing)
            .autocorrectionDisabled().privacySensitive().disabled(busy)
            .onChange(of:draft) { _, value in
                if !value.isEmpty { sent = false }
                error = ""
            }
            .overlay(alignment:.topLeading) {
                if draft.isEmpty {
                    Text("What do you want to write about?")
                        .font(.title3).foregroundStyle(.tertiary)
                        .padding(.top,8).padding(.leading,5).allowsHitTesting(false)
                }
            }
        if draft.utf16.count > 4000 {
            Text("Shorten this idea to 4,000 characters.").foregroundStyle(.red).font(.footnote)
        } else if busy {
            ProgressView("Saving…")
        } else if sent {
            Label("Saved to iCloud Drive",systemImage:"checkmark").foregroundStyle(.secondary)
        }
    }

    private func refresh() {
        error = ""
        do { paired = try Pairing.current() != nil }
        catch { self.error = "Unlock your iPhone and try again." }
        if paired { writing = true }
    }

    private func send() {
        guard !busy, let idea = try? Idea(draft) else { return }
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do {
                try await Task.detached(priority:.userInitiated) {
                    guard let current = try Pairing.current() else { throw DeliveryError.unavailable }
                    try current.deliver(idea)
                }.value
                draft = ""
                sent = true
                writing = true
            } catch {
                self.error = "Couldn’t save to iCloud Drive. Your draft is still here. Check the folder in pairing settings and retry."
            }
        }
    }
}

private struct SetupView: View {
    @Environment(\.dismiss) private var dismiss
    let paired: Bool
    @State private var pasted = ""
    @State private var key: Data?
    @State private var scan = false
    @State private var choose = false
    @State private var disconnect = false
    @State private var error = ""

    var body: some View {
        NavigationStack {
            Form {
                if key == nil {
                    Section {
                        if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                            Button("Scan code",systemImage:"qrcode.viewfinder") { scan = true }
                        }
                        SecureField("Paste pairing code",text:$pasted)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .onSubmit { accept(pasted) }
                        if !pasted.isEmpty { Button("Continue") { accept(pasted) } }
                    } header: { Text(paired ? "Replace pairing" : "Connect to Virtue") }
                    footer: { Text("Use the code shown in Ideas on your Mac. Keep it private.") }
                } else {
                    Section {
                        Button("Choose folder",systemImage:"folder") { choose = true }
                        Button("Use another code") { key = nil }
                    } footer: { Text("Choose the Virtue Ideas folder in iCloud Drive that your Mac uses.") }
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                if paired {
                    Button("Disconnect this iPhone",role:.destructive) { disconnect = true }
                }
            }
            .navigationTitle("Pair with Mac")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement:.cancellationAction) { Button("Cancel") { dismiss() } } }
            .sheet(isPresented:$scan) {
                NavigationStack {
                    CodeScanner { code in
                        scan = false
                        accept(code)
                    }.navigationTitle("Scan pairing code").navigationBarTitleDisplayMode(.inline)
                        .toolbar { Button("Cancel") { scan = false } }
                }
            }
            .confirmationDialog("Remove this pairing?",isPresented:$disconnect) {
                Button("Disconnect",role:.destructive) {
                    do { try Pairing.disconnect(); dismiss() }
                    catch { self.error = "Couldn’t disconnect. Try again." }
                }
            }
            .fileImporter(isPresented:$choose,allowedContentTypes:[.folder]) { result in
                guard let key else { return }
                do {
                    try Pairing.connect(key:key,folder:result.get())
                    dismiss()
                } catch DeliveryError.wrongFolder {
                    error = "Select Virtue Ideas in iCloud Drive."
                } catch {
                    self.error = "Couldn’t pair. Check your iCloud Drive folder and try again."
                }
            }
        }
    }

    private func accept(_ value: String?) {
        pasted = ""
        error = ""
        guard let value else { error = "Camera unavailable. Paste the pairing code instead."; return }
        do { key = try Idea.key(from:value) }
        catch { self.error = "That isn’t a Virtue Ideas pairing code." }
    }
}
