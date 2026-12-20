import UIKit
import WebKit

/// The same storyboard covers the bridge until WebKit has had a paint opportunity with usable content.
@MainActor
final class ShellLaunch: NSObject, WKScriptMessageHandler {
    private static let handler = "shellLaunch"
    /// Offer recovery on a stalled connection without imposing a minimum or maximum splash duration.
    private static let slowConnection: TimeInterval = 5
    private weak var cover: UIView?
    private weak var webView: WKWebView?
    private weak var recovery: UIButton?
    private var retryURL: URL?
    private var onReveal: (() -> Void)?

    func install(over webView: WKWebView, in container: UIView, retryURL: URL?, onReveal: (() -> Void)? = nil) {
        self.onReveal = onReveal
        guard let screen = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view else { return }
        self.webView = webView
        self.retryURL = retryURL
        cover = screen
        screen.frame = container.bounds
        screen.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(screen)
        webView.accessibilityElementsHidden = true
        let scripts = webView.configuration.userContentController
        scripts.add(self, contentWorld: .defaultClient, name: Self.handler)
        scripts.addUserScript(WKUserScript(source: Self.probe, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true, in: .defaultClient))
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.slowConnection) { [weak self] in
            self?.offerReload()
        }
    }

    func userContentController(_ scripts: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let webView, message.webView === webView,
              let cover, let state = message.body as? String else { return }
        if state == "failed" { offerReload(); return }
        guard state == "painted" else { return }
        cover.removeFromSuperview()
        webView.accessibilityElementsHidden = false
        scripts.removeScriptMessageHandler(forName: Self.handler, contentWorld: .defaultClient)
        UIAccessibility.post(notification: .screenChanged, argument: nil)
        if let onReveal { DispatchQueue.main.async(execute: onReveal) }
    }

    private func offerReload() {
        guard let cover, recovery == nil else { return }
        var configuration = UIButton.Configuration.filled()
        configuration.title = "Reload"
        let button = UIButton(configuration: configuration)
        button.addAction(UIAction { [weak self] _ in
            guard let webView = self?.webView else { return }
            if webView.reload() == nil, let url = self?.retryURL { webView.load(URLRequest(url: url)) }
        }, for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            button.bottomAnchor.constraint(equalTo: cover.safeAreaLayoutGuide.bottomAnchor, constant: -button.intrinsicContentSize.height)
        ])
        recovery = button
    }

    // #root stays empty through the desktop's temporary build page and registry setup. Pairing, offline,
    // welcome and HTTP errors have no app root. Don't wait for load (media) or DOMContentLoaded (modules).
    static let probe = #"""
    (() => {
      const bridge = window.webkit?.messageHandlers?.shellLaunch;
      if (!bridge) return;
      const failed = event => {
        if (event.target === window || event.target instanceof HTMLScriptElement) bridge.postMessage('failed');
      };
      addEventListener('error', failed, true);
      addEventListener('unhandledrejection', failed);
      let pending = false;
      const ready = () => {
        if (document.readyState === 'loading') return false;
        const root = document.getElementById('root') ?? document.body;
        if (!root || !root.getClientRects().length) return false;
        return root.firstElementChild || root.textContent.trim();
      };
      const check = () => {
        if (pending || !ready()) return;
        pending = true;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          pending = false;
          if (!ready()) return;
          observer.disconnect();
          document.removeEventListener('readystatechange', check);
          removeEventListener('error', failed, true);
          removeEventListener('unhandledrejection', failed);
          bridge.postMessage('painted');
        }));
      };
      const observer = new MutationObserver(check);
      observer.observe(document, { childList: true, subtree: true });
      document.addEventListener('readystatechange', check);
    })();
    """#
}
