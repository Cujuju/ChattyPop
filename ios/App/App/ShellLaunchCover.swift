import UIKit

/// The connection screen over the web view: the launch storyboard's mark in place, with what the app is doing under it.
@MainActor
final class ShellLaunchCover: UIView {
    enum State {
        case connecting
        /// No answer from the server, or its proxy reports ChattyPop down.
        case unreachable
        /// The server answered, but its page shows nothing.
        case stalled
    }

    private static let markGap: CGFloat = 24
    private static let textGap: CGFloat = 8
    private static let buttonGap: CGFloat = 20
    // pair.css's column (--cp-pair-w) and side padding.
    private static let columnWidth: CGFloat = 380
    private static let sidePadding: CGFloat = 16
    /// Above this relative luminance, black text has more contrast than white (WCAG 2).
    private static let lightGround: CGFloat = 0.179

    private let screen = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()!.view!
    private let title = UILabel()
    private let detail = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let retry = UIButton(configuration: .filled())
    private let stack = UIStackView()
    /// The server's name on the tailnet, as Tailscale lists it.
    private let server: String?

    var state = State.connecting { didSet { if state != oldValue { update() } } }

    init(host: String?, onRetry: @escaping () -> Void) {
        server = host?.split(separator: ".").first.map(String.init)
        super.init(frame: .zero)
        screen.translatesAutoresizingMaskIntoConstraints = false
        screen.backgroundColor = .clear
        addSubview(screen)

        title.font = .preferredFont(forTextStyle: .headline)
        title.accessibilityTraits = .header
        detail.font = .preferredFont(forTextStyle: .subheadline)
        for label in [title, detail] {
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 0
            label.textAlignment = .center
        }
        retry.configuration?.title = "Retry"
        retry.configuration?.buttonSize = .large
        retry.configuration?.cornerStyle = .capsule
        retry.addAction(UIAction { _ in onRetry() }, for: .touchUpInside)

        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = Self.textGap
        for view in [title, detail, spinner, retry] { stack.addArrangedSubview(view) }
        stack.setCustomSpacing(Self.buttonGap, after: detail)
        stack.maximumContentSizeCategory = .accessibilityLarge
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        let mark = screen.subviews[0]
        let fill = stack.widthAnchor.constraint(equalTo: safeAreaLayoutGuide.widthAnchor, constant: -2 * Self.sidePadding)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            screen.topAnchor.constraint(equalTo: topAnchor),
            screen.leadingAnchor.constraint(equalTo: leadingAnchor),
            screen.trailingAnchor.constraint(equalTo: trailingAnchor),
            screen.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.topAnchor.constraint(equalTo: mark.bottomAnchor, constant: Self.markGap),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: Self.columnWidth),
            fill,
        ])
        update()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Not in a storyboard") }

    /// The app's own colour (ShellViewController's backdrop), with text that reads on it.
    func paint(_ ground: UIColor) {
        let ink: UIColor = Self.isLight(ground) ? .black : .white
        backgroundColor = ground
        title.textColor = ink
        detail.textColor = ink.withAlphaComponent(0.7)
        spinner.color = ink
        retry.configuration?.baseBackgroundColor = ink
        retry.configuration?.baseForegroundColor = ground
    }

    static func isLight(_ color: UIColor) -> Bool {
        var (r, g, b): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
        color.getRed(&r, green: &g, blue: &b, alpha: nil)
        let linear = { (c: CGFloat) in c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) > lightGround
    }

    /// In a short window the mark and text move up together until the text fits.
    override func layoutSubviews() {
        super.layoutSubviews()
        screen.transform = .identity
        stack.transform = .identity
        let bottom = bounds.height - max(safeAreaInsets.bottom, Self.textGap)
        let shift = CGAffineTransform(translationX: 0, y: min(0, bottom - stack.frame.maxY))
        screen.transform = shift
        stack.transform = shift
    }

    private func update() {
        let name = server ?? "your server"
        switch state {
        case .connecting:
            title.text = "Connecting to your server…"
            detail.text = server
        case .unreachable:
            title.text = "Can’t connect to your server"
            detail.text = "Check that ChattyPop is running on \(name), and that Tailscale is on there and on this device."
        case .stalled:
            title.text = "ChattyPop isn’t loading"
            detail.text = "\(name) answered, but the page didn’t load."
        }
        detail.isHidden = detail.text == nil
        retry.isHidden = state == .connecting
        spinner.isHidden = state != .connecting
        if state == .connecting { spinner.startAnimating() } else { spinner.stopAnimating() }
        setNeedsLayout()
        if window != nil, !isHidden { UIAccessibility.post(notification: .screenChanged, argument: title) }
    }
}
