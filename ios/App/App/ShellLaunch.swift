import UIKit
import WebKit

/// Covers the web view whenever its page has nothing to show: at launch, after a load fails, after iOS ends the page's
/// process, and from each new document until its first paint. Capacitor's own navigation delegate still gets every call.
@MainActor
final class ShellLaunch: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private static let handler = "shellLaunch"
    /// How long to say "Connecting" before saying it can't. The load goes on, so a slower answer still opens the app.
    private static let connectLimit: TimeInterval = 10
    /// Statuses a proxy gives when ChattyPop itself is down. Mirrors HTTP_NO_DESKTOP in the companion plugin's shared/protocol.ts.
    private static let noDesktop: Set<Int> = [502, 503, 504]
    private static let serverErrors = 500...599
    /// WebKit's "frame load interrupted": a load turned into something else, or refused by a policy decision.
    private static let interrupted = (domain: "WebKitErrorDomain", code: 102)

    private weak var webView: WKWebView?
    private weak var capacitor: (any WKNavigationDelegate)?
    private var cover: ShellLaunchCover?
    private var limit: DispatchWorkItem?
    /// The server sent the current document.
    private var answered = false
    /// The page to load on Retry: the last one tried.
    private var target: URL?
    private var onReveal: (() -> Void)?

    func install(over webView: WKWebView, in container: UIView, origin: URL?, ground: UIColor, onReveal: (() -> Void)? = nil) {
        self.onReveal = onReveal
        self.webView = webView
        target = origin
        let cover = ShellLaunchCover(host: origin?.host) { [weak self] in self?.retry() }
        cover.paint(ground)
        cover.frame = container.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(cover)
        self.cover = cover
        capacitor = webView.navigationDelegate
        webView.navigationDelegate = self
        let scripts = webView.configuration.userContentController
        scripts.add(self, contentWorld: .defaultClient, name: Self.handler)
        scripts.addUserScript(WKUserScript(source: Self.probe, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true, in: .defaultClient))
        NotificationCenter.default.addObserver(self, selector: #selector(foregrounded), name: UIApplication.willEnterForegroundNotification, object: nil)
        show(.connecting)
    }

    func paint(_ ground: UIColor) { cover?.paint(ground) }

    private func show(_ state: ShellLaunchCover.State) {
        limit?.cancel()
        cover?.isHidden = false
        cover?.state = state
        webView?.accessibilityElementsHidden = true
        guard state == .connecting else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.show(self.answered ? .stalled : .unreachable)
        }
        limit = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.connectLimit, execute: work)
    }

    private func reveal() {
        guard let cover, !cover.isHidden else { return }
        limit?.cancel()
        cover.isHidden = true
        webView?.accessibilityElementsHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: nil)
        if let onReveal { DispatchQueue.main.async { onReveal() } }
        onReveal = nil
    }

    private func retry() {
        guard let target else { return }
        answered = false
        show(.connecting)
        webView?.load(URLRequest(url: target))
    }

    /// Opening the app on a failure from earlier tries again.
    @objc private func foregrounded() {
        guard let cover, !cover.isHidden, cover.state != .connecting else { return }
        retry()
    }

    func userContentController(_ scripts: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let webView, message.webView === webView else { return }
        switch message.body as? String {
        case "failed": if answered, cover?.isHidden == false { show(.stalled) }
        case "painted": reveal()
        default: break
        }
    }

    // MARK: - Navigation. Methods not here go straight to Capacitor's delegate.

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || capacitor?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? { capacitor }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        answered = false
        target = webView.url ?? target
        capacitor?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    /// Pairing redirects to the app. Retry must follow it even if the app never answers.
    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        target = webView.url ?? target
        capacitor?.webView?(webView, didReceiveServerRedirectForProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let status = (response.response as? HTTPURLResponse)?.statusCode, refuses(status) {
            return decisionHandler(.cancel)
        }
        decisionHandler(response.canShowMIMEType ? .allow : .cancel)
    }

    /// A server error's page can be blank or unstyled, so the cover shows instead of it.
    func refuses(_ status: Int) -> Bool {
        guard Self.serverErrors.contains(status) else { return false }
        show(Self.noDesktop.contains(status) ? .unreachable : .stalled)
        return true
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        answered = true
        show(.connecting)
        capacitor?.webView?(webView, didCommit: navigation)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
        capacitor?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
        capacitor?.webView?(webView, didFail: navigation, withError: error)
    }

    /// iOS ends the page's process while the app is in the background. Capacitor's delegate reloads the page,
    /// which does nothing when no page ever loaded.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        answered = false
        show(.connecting)
        capacitor?.webViewWebContentProcessDidTerminate?(webView)
        if webView.backForwardList.currentItem == nil { retry() }
    }

    /// A load replaced by another, or refused by a policy decision, isn't a lost connection.
    private func failed(_ error: Error) {
        let error = error as NSError
        if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled { return }
        if error.domain == Self.interrupted.domain, error.code == Self.interrupted.code { return }
        show(.unreachable)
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
      // A page restored from the back-forward cache is covered again, but its scripts don't rerun.
      addEventListener('pageshow', event => { if (event.persisted) check(); });
    })();
    """#
}
