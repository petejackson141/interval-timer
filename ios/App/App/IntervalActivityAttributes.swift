import Foundation
import ActivityKit

/// WHAT THIS FILE IS
/// The description of what a Live Activity (the lock-screen / Dynamic Island card) contains.
/// It is the ONE file shared by two programs:
///   - the app (WorkoutPlugin.swift fills it in and sends it to iOS), and
///   - the Live Activity extension (IntervalLiveActivity.swift draws it).
/// Both must see exactly the same definition, so in Xcode this file has TWO target ticks:
/// "App" and "IntervalLiveActivityExtension".
///
/// attributes = things that never change during one workout (its name).
/// ContentState = things that change (which section, when it ends, ...).
/// iOS stores the state and hands it to the extension, which only draws.
@available(iOS 16.1, *)
struct IntervalActivityAttributes: ActivityAttributes {

    public struct ContentState: Codable, Hashable {
        var label: String        // section name, e.g. "Work", "Rest"
        var colorHex: String     // the section's colour, e.g. "#F0343F"
        var running: Bool        // false while the workout is paused
        var endDate: Date        // when this section finishes (used while running)
        var secondsLeft: Int     // seconds left, frozen (used while paused)
        var next: String         // what comes next, e.g. "Next: Rest" (may be empty)
    }

    var workoutName: String      // fixed for the whole workout
}
