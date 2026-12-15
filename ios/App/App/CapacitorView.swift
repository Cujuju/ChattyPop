import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    let pairingPage: URL?
    /// Starts a new session opening the confirmed pairing page.
    let paired: (URL) -> Void

    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = ShellViewController()
        controller.pairingURL = pairingPage
        controller.paired = paired
        return controller
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
