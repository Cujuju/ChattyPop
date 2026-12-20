import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @State private var session = ShellSession()
    @State private var pending: ShellPairingLink?

    var body: some Scene {
        WindowGroup {
            Group {
                if session.pairingPage != nil || ShellViewController.savedOrigin != nil {
                    CapacitorView(pairingPage: session.pairingPage)
                        .id(session.id)
                        .ignoresSafeArea()
                } else {
                    ShellWelcome()
                }
            }
            .alert(item: $pending) { link in
                let oldHost = ShellViewController.savedOrigin?.host
                let message = oldHost.map { Text("This replaces \($0).") }
                return Alert(title: Text("Pair with \(link.origin.host!)?"), message: message,
                             primaryButton: .default(Text("Pair")) {
                                 ShellViewController.confirm(link)
                                 session = ShellSession(pairingPage: link.page)
                             }, secondaryButton: .cancel())
            }
            .onOpenURL { url in
                if pending == nil { pending = ShellViewController.pairingLink(url) }
                SceneDelegateProxy.shared.handle(openURL: url)
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                SceneDelegateProxy.shared.handle(userActivity: activity)
            }
        }
    }
}

struct ShellPairingLink: Identifiable {
    let id = UUID()
    let origin: URL
    let page: URL
}

/// One bridge's lifetime: a new session is a new ShellViewController.
struct ShellSession {
    let id = UUID()
    var pairingPage: URL?
}

/// The bundled welcome copy needs neither a web process nor access to the photo library.
private struct ShellWelcome: View {
    var body: some View {
        ZStack {
            Color(uiColor: ShellViewController.ground).ignoresSafeArea()
            ScrollView {
                VStack(spacing: Self.sectionGap) {
                    Text("Welcome to ChattyPop")
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Self.primaryText)
                        .accessibilityAddTraits(.isHeader)
                    Text("On your PC, open Settings → Phone. Scan its QR code with the iPhone Camera, then tap Open in the ChattyPop app.")
                        .font(.callout)
                        .foregroundStyle(Self.mutedText)
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: Self.columnWidth)
                .padding(.horizontal)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .defaultScrollAnchor(.center)
        }
        .preferredColorScheme(.dark)
    }

    // pair.css, sizes.css and tokens.css supply the bundled fallback's defaults.
    private static let sectionGap: CGFloat = 8
    private static let columnWidth: CGFloat = 380
    private static let primaryText = Color(red: 230 / 255, green: 233 / 255, blue: 238 / 255)
    private static let mutedText = Color(red: 152 / 255, green: 162 / 255, blue: 174 / 255)
}
