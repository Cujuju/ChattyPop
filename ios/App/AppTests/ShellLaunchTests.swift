import UIKit
import WebKit
import XCTest
@testable import App

@MainActor
final class ShellLaunchTests: XCTestCase {
    private let navigationTimeout: TimeInterval = 10

    func testTemporaryDesktopPageKeepsCenteredMarkUntilContentPaints() async throws {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let controller = UIViewController()
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let container = try XCTUnwrap(controller.view)
        let web = WKWebView(frame: container.bounds)
        container.addSubview(web)
        ShellLaunch().install(over: web, in: container, retryURL: nil)
        let cover = try XCTUnwrap(container.subviews.last)
        container.layoutIfNeeded()
        let mark = try XCTUnwrap(cover.subviews.compactMap { $0 as? UIImageView }.first)
        XCTAssertNotNil(mark.image)
        XCTAssertEqual(mark.center, CGPoint(x: container.bounds.midX, y: container.bounds.midY))

        let loaded = expectation(description: "Temporary desktop document loaded")
        let observation = web.observe(\.title, options: .new) { view, _ in
            if view.title == "Waiting" { loaded.fulfill() }
        }
        defer { observation.invalidate() }
        web.loadHTMLString("<body>Reload<div id='root'></div><script>requestAnimationFrame(() => requestAnimationFrame(() => document.title='Waiting'))</script>", baseURL: nil)
        await fulfillment(of: [loaded], timeout: navigationTimeout)
        XCTAssertTrue(cover.superview === container)
        XCTAssertTrue(web.accessibilityElementsHidden)

        let revealed = expectation(for: NSPredicate { _, _ in cover.superview == nil }, evaluatedWith: cover)
        try await web.evaluateJavaScript("document.getElementById('root').innerHTML = '<button>Archive</button>'; true")
        await fulfillment(of: [revealed], timeout: navigationTimeout)
        XCTAssertFalse(web.accessibilityElementsHidden)
    }
}
