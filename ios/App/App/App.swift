import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    /// Replaced on a confirmed pairing; its new id rebuilds the bridge for the new origin.
    @State private var session = ShellSession()

    var body: some Scene {
        WindowGroup {
            CapacitorView(pairingPage: session.pairingPage) { session = ShellSession(pairingPage: $0) }
                .id(session.id)
                .ignoresSafeArea()
                .onOpenURL { url in
                    ShellViewController.handleLink(url)
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}

/// One bridge's lifetime: a new session is a new ShellViewController.
struct ShellSession {
    let id = UUID()
    /// Pairing page the new bridge opens first; nil opens the saved origin.
    var pairingPage: URL?
}
