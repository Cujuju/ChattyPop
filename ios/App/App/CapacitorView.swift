import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    let pairingPage: URL?

    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = ShellViewController()
        controller.pairingURL = pairingPage
        return controller
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
