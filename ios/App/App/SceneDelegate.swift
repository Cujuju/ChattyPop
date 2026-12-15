import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    /// SwiftUI doesn't surface connection options; a notification tap that launched the app arrives only here.
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let response = connectionOptions.notificationResponse else { return }
        ShellViewController.receiveLaunchNotification(response)
    }
}
