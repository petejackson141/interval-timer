import Foundation
import AppIntents

/// WHAT THIS FILE IS
/// The three buttons on the Live Activity card (previous, pause/play, next).
/// Like IntervalActivityAttributes.swift, it is shared: in Xcode it has TWO target ticks,
/// "App" and "IntervalLiveActivityExtension".
///
/// HOW A BUTTON PRESS TRAVELS
///   1. You tap a button on the lock-screen card (drawn by the extension).
///   2. Because these are LiveActivityIntents, iOS runs perform() inside the APP, not the extension.
///   3. perform() only posts a note inside the app: "someone pressed <action>".
///   4. WorkoutPlugin.swift hears the note and tells the web app ("prev" / "toggle" / "next"),
///      the same words the old Now Playing buttons used. The web app then does the real work.
/// So the buttons need no new web code, and they only work while the app is alive, which it is
/// during a workout (the silent keep-alive sound sees to that).
extension Notification.Name {
    static let intervalStudioAction = Notification.Name("IntervalStudioLiveActivityAction")
}

@available(iOS 17.0, *)
struct PrevSectionIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Previous"
    init() {}
    func perform() async throws -> some IntentResult {
        NotificationCenter.default.post(name: .intervalStudioAction, object: nil, userInfo: ["action": "prev"])
        return .result()
    }
}

@available(iOS 17.0, *)
struct TogglePauseIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Pause or play"
    init() {}
    func perform() async throws -> some IntentResult {
        NotificationCenter.default.post(name: .intervalStudioAction, object: nil, userInfo: ["action": "toggle"])
        return .result()
    }
}

@available(iOS 17.0, *)
struct NextSectionIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Next"
    init() {}
    func perform() async throws -> some IntentResult {
        NotificationCenter.default.post(name: .intervalStudioAction, object: nil, userInfo: ["action": "next"])
        return .result()
    }
}
