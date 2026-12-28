import UIKit
import WebKit
import XCTest
@testable import App

@MainActor
final class ShellLaunchTests: XCTestCase {
    private let navigationTimeout: TimeInterval = 10

    func testPairingLinkValidatesBeforeBuildingABridge() throws {
        let previous = ShellViewController.savedOrigin
        let url = try XCTUnwrap(URL(string: "chattypop://pair?origin=https://desktop.ts.net&code=123456"))
        let link = try XCTUnwrap(ShellViewController.pairingLink(url))
        XCTAssertEqual(link.page.absoluteString, "https://desktop.ts.net/pair?code=123456")
        XCTAssertEqual(ShellViewController.savedOrigin, previous)
        for invalid in ["https://desktop.ts.net.example.com", "http://desktop.ts.net", "https://desktop.ts.net/path"] {
            let bad = try XCTUnwrap(URL(string: "chattypop://pair?origin=\(invalid)&code=123456"))
            XCTAssertNil(ShellViewController.pairingLink(bad))
        }
    }

    /// A web view under a launch cover, whose "shell-test" URLs answer with the body in their query.
    private func launch(origin: URL? = URL(string: "https://desktop.ts.net"), delegate: (any WKNavigationDelegate)? = nil,
                        onReveal: (() -> Void)? = nil) throws -> (web: WKWebView, cover: ShellLaunchCover, launch: ShellLaunch) {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let controller = UIViewController()
        window.rootViewController = controller
        window.makeKeyAndVisible()
        addTeardownBlock { @MainActor in window.isHidden = true }
        let container = try XCTUnwrap(controller.view)
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(TestPages(), forURLScheme: "shell-test")
        let web = WKWebView(frame: container.bounds, configuration: configuration)
        web.navigationDelegate = delegate
        container.addSubview(web)
        let launch = ShellLaunch()
        launch.install(over: web, in: container, origin: origin, ground: .black, onReveal: onReveal)
        container.layoutIfNeeded()
        return (web, try XCTUnwrap(container.subviews.last as? ShellLaunchCover), launch)
    }

    private func page(_ body: String) throws -> URLRequest {
        var parts = URLComponents(string: "shell-test://desktop/")!
        parts.queryItems = [URLQueryItem(name: "body", value: body)]
        return URLRequest(url: try XCTUnwrap(parts.url))
    }

    private func wait(_ cover: ShellLaunchCover, line: UInt = #line, until condition: @escaping (ShellLaunchCover) -> Bool) async {
        let met = expectation(for: NSPredicate { _, _ in MainActor.assumeIsolated { condition(cover) } }, evaluatedWith: cover)
        await fulfillment(of: [met], timeout: navigationTimeout)
        XCTAssertTrue(condition(cover), "hidden \(cover.isHidden), \(cover.state)", line: line)
    }

    func testRetryFollowsPairingRedirectBeforeTheAppResponds() throws {
        let app = try XCTUnwrap(URL(string: "https://desktop.ts.net/"))
        let pair = app.appendingPathComponent("pair")
        let web = RetryWebView()
        let container = UIView()
        let launch = ShellLaunch()
        launch.install(over: web, in: container, origin: app, ground: .black)
        let cover = try XCTUnwrap(container.subviews.last as? ShellLaunchCover)
        let retry = try XCTUnwrap(cover.subviews.flatMap(\.subviews).compactMap { $0 as? UIButton }.first)

        web.provisionalURL = pair
        launch.webView(web, didStartProvisionalNavigation: nil)
        XCTAssertTrue(launch.refuses(502))
        retry.sendActions(for: .touchUpInside)
        XCTAssertEqual(web.requests, [pair])

        web.provisionalURL = app
        web.navigationDelegate?.webView?(web, didReceiveServerRedirectForProvisionalNavigation: nil)
        XCTAssertTrue(launch.refuses(502))
        retry.sendActions(for: .touchUpInside)
        XCTAssertEqual(web.requests, [pair, app])
    }

    func testTemporaryDesktopPageKeepsCenteredMarkUntilContentPaints() async throws {
        let prepared = expectation(description: "Deferred work runs after reveal")
        let (web, cover, launch) = try launch { prepared.fulfill() }
        XCTAssertEqual(cover.state, .connecting)
        let mark = try XCTUnwrap(cover.subviews.first?.subviews.compactMap { $0 as? UIImageView }.first)
        XCTAssertNotNil(mark.image)
        XCTAssertEqual(mark.convert(CGPoint(x: mark.bounds.midX, y: mark.bounds.midY), to: cover), CGPoint(x: cover.bounds.midX, y: cover.bounds.midY))

        let loaded = expectation(description: "Temporary desktop document loaded")
        let observation = web.observe(\.title, options: .new) { view, _ in
            if view.title == "Waiting" { loaded.fulfill() }
        }
        defer { observation.invalidate() }
        web.load(try page("Reload<div id='root'></div><script>requestAnimationFrame(() => requestAnimationFrame(() => document.title='Waiting'))</script>"))
        await fulfillment(of: [loaded], timeout: navigationTimeout)
        XCTAssertFalse(cover.isHidden)
        XCTAssertTrue(web.accessibilityElementsHidden)

        try await web.evaluateJavaScript("document.getElementById('root').innerHTML = '<button>Archive</button>'; true")
        await wait(cover) { $0.isHidden }
        await fulfillment(of: [prepared], timeout: navigationTimeout)
        XCTAssertFalse(web.accessibilityElementsHidden)
        withExtendedLifetime(launch) {}
    }

    func testEveryLoadWithoutAPageIsCoveredAfterTheFirstReveal() async throws {
        let (web, cover, launch) = try launch()
        let shown = try page("Archive")
        web.load(shown)
        await wait(cover) { $0.isHidden }

        XCTAssertFalse(launch.refuses(404))
        XCTAssertTrue(cover.isHidden)
        for (status, state) in [(502, ShellLaunchCover.State.unreachable), (500, .stalled)] {
            XCTAssertTrue(launch.refuses(status))
            XCTAssertFalse(cover.isHidden)
            XCTAssertEqual(cover.state, state)
            web.load(shown)
            await wait(cover) { $0.isHidden }
        }

        web.load(try page("<div id='root'></div>"))
        await wait(cover) { !$0.isHidden && $0.state == .connecting }
        web.load(shown)
        await wait(cover) { $0.isHidden }

        // Nothing listens on port 1.
        web.load(URLRequest(url: try XCTUnwrap(URL(string: "https://127.0.0.1:1"))))
        await wait(cover) { !$0.isHidden && $0.state == .unreachable }
        web.load(shown)
        await wait(cover) { $0.isHidden }

        launch.webViewWebContentProcessDidTerminate(web)
        XCTAssertFalse(cover.isHidden)
        XCTAssertEqual(cover.state, .connecting)
    }

    func testPageProcessEndingBeforeAnyPageLoadedTriesAgain() async throws {
        let capacitor = ReloadsPage()
        let (web, cover, launch) = try launch(origin: page("Archive").url, delegate: capacitor)
        XCTAssertNil(web.backForwardList.currentItem)
        launch.webViewWebContentProcessDidTerminate(web)
        await wait(cover) { $0.isHidden }
        withExtendedLifetime(capacitor) {}
    }

    func testCoverTextReadsOnLightAndDarkThemes() {
        XCTAssertFalse(ShellLaunchCover.isLight(ShellViewController.ground))
        XCTAssertTrue(ShellLaunchCover.isLight(UIColor(red: 0.96, green: 0.95, blue: 0.93, alpha: 1)))
    }
}

/// Answers the end of the page's process as Capacitor's delegate does.
private final class ReloadsPage: NSObject, WKNavigationDelegate {
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

private final class TestPages: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let url = task.request.url!
        let body = Data((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value ?? "").utf8)
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: body.count, textEncodingName: "utf-8"))
        task.didReceive(body)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

private final class RetryWebView: WKWebView {
    var provisionalURL: URL?
    override var url: URL? { provisionalURL }
    private(set) var requests: [URL] = []

    override func load(_ request: URLRequest) -> WKNavigation? {
        if let url = request.url { requests.append(url) }
        return nil
    }
}
