import ActivityKit
import AppIntents
import WidgetKit
import SwiftUI

/// WHAT THIS FILE IS
/// Draws the Live Activity: the card on the lock screen and the Dynamic Island on newer iPhones.
/// It never decides anything. The app (WorkoutPlugin.swift) sends a new "state" when the section
/// changes or the workout is paused or resumed, and this file only turns the state into a picture.
///
/// THE COUNTDOWN: the app does NOT send a new number every second. It sends the time the section
/// ENDS, and Text(timerInterval:) counts down to it by itself, even with the app asleep.
/// When paused there is no end time to count towards, so we show the frozen seconds instead.
///
/// STALE: every state comes with a "use by" time. If the app dies (a crash, or iOS closing it) no new
/// state arrives, iOS sets context.isStale, and we show "Open Interval Studio" instead of an old time.
struct IntervalLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: IntervalActivityAttributes.self) { context in
            // 1) The lock-screen card (also the banner at the top of the screen).
            LockScreenCard(state: context.state, workoutName: context.attributes.workoutName, stale: context.isStale)
                .activityBackgroundTint(Color(hex: context.state.colorHex))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                // 2) The Dynamic Island, pressed and held (expanded).
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.state.label).font(.title2.bold()).foregroundStyle(Color(hex: context.state.colorHex))
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if !context.isStale { CountdownText(state: context.state).font(.title2.bold()) }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if context.isStale {
                        Text("Open Interval Studio").font(.footnote).foregroundStyle(.secondary)
                    } else {
                        if !context.state.next.isEmpty { Text(context.state.next).font(.footnote).foregroundStyle(.secondary) }
                        ControlButtons(running: context.state.running)
                    }
                }
            } compactLeading: {
                // 3) Compact (the small pill): section on the left, time on the right.
                Text(String(context.state.label.prefix(4))).bold().foregroundStyle(Color(hex: context.state.colorHex))
            } compactTrailing: {
                if context.isStale {
                    Text("Open")
                } else {
                    CountdownText(state: context.state).frame(width: 52).monospacedDigit()
                }
            } minimal: {
                // 4) Minimal (when another app's activity shares the island): just a coloured dot.
                Circle().fill(Color(hex: context.state.colorHex))
            }
        }
    }
}

/// The lock-screen card: big section name and a big countdown on the section's colour.
struct LockScreenCard: View {
    let state: IntervalActivityAttributes.ContentState
    let workoutName: String
    let stale: Bool

    var body: some View {
        if stale { staleCard } else { liveCard }
    }

    /// Shown when the app has gone quiet: no old countdown and no buttons that can't work.
    /// Tapping the card opens the app, which then removes the card.
    private var staleCard: some View {
        VStack(spacing: 4) {
            Text("Open Interval Studio").font(.title2.bold())
            if !workoutName.isEmpty { Text(workoutName).font(.caption).opacity(0.7) }
        }
        .frame(maxWidth: .infinity)
        .foregroundStyle(.white)
        .padding(.horizontal, 20).padding(.vertical, 18)
    }

    private var liveCard: some View {
        VStack(spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(state.label).font(.system(size: 34, weight: .heavy))
                    if !state.next.isEmpty { Text(state.next).font(.subheadline).opacity(0.85) }
                    if !workoutName.isEmpty { Text(workoutName).font(.caption).opacity(0.7) }
                }
                Spacer()
                CountdownText(state: state)
                    .font(.system(size: 52, weight: .heavy))
                    .monospacedDigit()
                    .multilineTextAlignment(.trailing)
            }
            ControlButtons(running: state.running)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 20).padding(.vertical, 14)
    }
}

/// The three buttons: previous, pause/play, next.
/// Button(intent:) is how a Live Activity can be pressed: iOS runs the intent (IntervalIntents.swift)
/// inside the app, which tells the web app. The icon shows what a press will DO: pause while running,
/// play while paused.
struct ControlButtons: View {
    let running: Bool

    var body: some View {
        HStack(spacing: 14) {
            Button(intent: PrevSectionIntent()) { icon("backward.fill") }
            Button(intent: TogglePauseIntent()) { icon(running ? "pause.fill" : "play.fill") }
            Button(intent: NextSectionIntent()) { icon("forward.fill") }
        }
        .buttonStyle(.plain)
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name)
            .font(.system(size: 18, weight: .bold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(Color.white.opacity(0.25), in: Capsule())
    }
}

/// The number. Running: iOS counts down to endDate itself. Paused: show the frozen time, dimmed.
struct CountdownText: View {
    let state: IntervalActivityAttributes.ContentState

    var body: some View {
        if state.running {
            // The range must go forwards, so never let it start after it ends.
            let end = max(state.endDate, Date().addingTimeInterval(1))
            Text(timerInterval: Date()...end, pauseTime: nil, countsDown: true, showsHours: false)
        } else {
            Text(String(format: "%d:%02d", state.secondsLeft / 60, state.secondsLeft % 60)).opacity(0.6)
        }
    }
}

extension Color {
    /// "#F0343F" -> a SwiftUI colour. (Same hex colours the web app uses.)
    init(hex: String) {
        let h = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        var v: UInt64 = 0
        Scanner(string: h).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}
