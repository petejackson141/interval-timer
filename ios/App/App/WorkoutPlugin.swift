import Foundation
import Capacitor
import AVFoundation
import AudioToolbox
import MediaPlayer
import UIKit
import ActivityKit

/// The iPhone counterpart of Android's WorkoutPlugin.java + WorkoutService.java.
///
/// The web app (docs/js/native.js) talks to it under the name "WorkoutNotification",
/// the same name the Android plugin uses, so the web code barely differs between phones.
///
/// Stage 1 (this file today): SOUND and KEEP-ALIVE.
///   update()      a workout is running or paused. Starts a silent looping sound so iOS keeps
///                 the app alive with the screen locked, and (while running) sends a "tick"
///                 to the web app 4 times a second, like Android does, so its timer and cues
///                 keep firing.
///   stop()        the workout is over: stop the silent loop and the ticks.
///   playTones()   beeps, made here as audio and played by iOS itself. iOS plays this even
///                 with the silent switch on, mixes with music, and works with the screen locked.
///   playClip()    one of the app's voice clips (voices/<voice>/<name>.mp3), same idea.
///   the card      update() also fills iOS's "Now Playing" card, which is what shows on the lock
///                 screen and in Control Center: the section and countdown as the title, a picture
///                 in the section's colour, a progress bar, and previous / pause / next buttons.
///                 Pressing a button sends "prev", "toggle", "next" ... to the web app.
///   Live Activity When "Keep my music playing" is ON the Now Playing card can't show (see ensureSession),
///                 so update() shows a Live Activity instead: a lock-screen card (and Dynamic Island) with
///                 the section name, its colour and a countdown that iOS itself keeps counting down.
///                 We only send iOS a new state when something CHANGES (new section, pause, resume),
///                 not every second. Needs iOS 16.2+; on older iPhones nothing is shown.
///                 iOS owns that card, so it stays on screen even after our app has gone. That is why
///                 it is removed in four places: when the workout stops, when the app is closed, when
///                 the app is opened again, and (if all else fails) it goes "stale" by itself.
///   vibrate()     Settings > Vibrate. iPhones can't play custom buzz lengths to an app, so every
///                 "on" part of the pattern becomes one standard iPhone buzz.
///   shareFile()   Settings > Export library: iOS's share sheet (it includes "Save to Files").
@objc(WorkoutPlugin)
public class WorkoutPlugin: CAPPlugin, CAPBridgedPlugin, AVAudioPlayerDelegate {

    public let identifier = "WorkoutPlugin"
    public let jsName = "WorkoutNotification"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playTones", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playClip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadClip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vibrate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise)
    ]

    private var keepMusic = false                 // Settings: keep other apps' music playing (then there is no lock-screen card)
    private var active = false                    // a workout is running or paused
    private var keepAlive: AVAudioPlayer?         // silent loop that keeps the app alive when locked
    private var tickTimer: DispatchSourceTimer?   // the 4-times-a-second heartbeat to the web app
    private var playing = Set<AVAudioPlayer>()    // sounds currently playing (kept so they aren't cut off)
    private var clipCache: [String: Data] = [:]   // voice clips already read from the app bundle
    private var userClips: [String: Data] = [:]   // "My voice" recordings the web app has handed over (ready-to-play WAV)
    private var artwork: MPMediaItemArtwork?      // the coloured picture on the card
    private var artworkKey = ""                   // which section/colour that picture was drawn for
    private var buttonsReady = false              // lock-screen buttons connected yet?
    private var liveActivity: Any?                // the running Live Activity (typed Any because it needs iOS 16.2)
    private var liveLabel = ""                    // what we last sent to the Live Activity, to spot changes
    private var liveRunning = true
    private var liveNext = ""
    private var liveEnd = Date.distantPast
    private var liveSecondsLeft = -1
    private var liveChain: Task<Void, Never>?     // every Live Activity change waits for the one before it (keeps them in order)
    private var liveEndTask = UIBackgroundTaskIdentifier.invalid   // extra seconds from iOS while the card is being removed

    // MARK: - Setup

    public override func load() {
        // A button on the Live Activity card was pressed (see IntervalIntents.swift): pass it on to the web app.
        NotificationCenter.default.addObserver(forName: .intervalStudioAction, object: nil, queue: .main) { [weak self] note in
            guard let action = note.userInfo?["action"] as? String else { return }
            self?.notifyListeners("action", data: ["action": action])
        }
        // If a call, Siri or an alarm interrupts our sound, start again when it ends.
        NotificationCenter.default.addObserver(self, selector: #selector(audioInterrupted(_:)),
                                               name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(audioServicesReset),
                                               name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        // The app is being closed (swiped away): take the Live Activity with it.
        NotificationCenter.default.addObserver(self, selector: #selector(appWillClose),
                                               name: UIApplication.willTerminateNotification, object: nil)
        // The app was opened: clear any card left behind by an earlier run (a crash, or iOS closing the app).
        NotificationCenter.default.addObserver(self, selector: #selector(clearLeftoverCard),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        clearLeftoverCard()
    }

    /// Only when no workout is running or paused, so it can never remove the card of a workout in progress.
    @objc private func clearLeftoverCard() {
        if !active { endLiveActivity() }
    }

    /// iOS calls this just before the app closes, and the app is gone as soon as we return. Removing
    /// the card is an async job, so we must WAIT for it here (2 seconds at most), or it would never happen.
    @objc private func appWillClose() {
        guard #available(iOS 16.2, *) else { return }
        let cards = Activity<IntervalActivityAttributes>.activities
        guard !cards.isEmpty else { return }
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            for a in cards { await a.end(nil, dismissalPolicy: .immediate) }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 2)
    }

    @objc private func audioInterrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        DispatchQueue.main.async {
            guard self.active else { return }
            self.ensureSession()
            self.keepAlive?.play()
        }
    }

    @objc private func audioServicesReset() {
        DispatchQueue.main.async {
            guard self.active else { return }
            self.keepAlive = nil
            self.ensureSession()
            self.startKeepAlive()
        }
    }

    /// Play through the silent switch. Outside a workout we always mix, so merely testing a
    /// voice in Settings never stops the user's music. During a workout it depends on the
    /// "keep my music playing" setting: iOS only shows the lock-screen card for an app whose
    /// sound does NOT mix with other apps, so the card and music-underneath exclude each other.
    private func ensureSession() {
        let s = AVAudioSession.sharedInstance()
        let mix = keepMusic || !active
        try? s.setCategory(.playback, mode: .default, options: mix ? [.mixWithOthers] : [])
        try? s.setActive(true)
    }

    // MARK: - Methods the web app calls

    /// Called about once a second while a workout is running or paused.
    @objc func update(_ call: CAPPluginCall) {
        let running = call.getBool("running") ?? true
        let keep = call.getBool("keepMusic") ?? false
        let label = call.getString("label") ?? ""
        let workout = call.getString("workout") ?? ""
        let remaining = call.getString("remaining") ?? ""
        let detail = call.getString("detail") ?? ""
        let next = call.getString("next") ?? ""
        let totalLeft = call.getString("totalLeft") ?? ""
        let color = call.getString("color") ?? "#F0343F"
        let segSeconds = (call.getDouble("segMs") ?? 0) / 1000
        let posSeconds = (call.getDouble("posMs") ?? 0) / 1000
        DispatchQueue.main.async {
            self.active = true
            self.keepMusic = keep
            self.ensureSession()
            self.startKeepAlive()
            if running { self.startTicks() } else { self.stopTicks() }
            if keep {
                self.hideCard()       // music-underneath mode: no Now Playing card (iOS wouldn't show it anyway)
                self.showLiveActivity(workout: workout, label: label, colorHex: color, running: running,
                                      secondsLeft: max(0, segSeconds - posSeconds), next: next)
                call.resolve()
                return
            }
            self.endLiveActivity()    // normal mode: the Now Playing card is shown, so no Live Activity
            self.setupButtons()
            self.showCard(title: label + "  " + remaining,
                          artist: detail.isEmpty ? workout : detail,
                          album: [next, totalLeft].filter { !$0.isEmpty }.joined(separator: "  \u{00B7}  "),
                          label: label, colorHex: color,
                          running: running, duration: segSeconds, position: posSeconds)
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.active = false
            self.stopTicks()
            self.keepAlive?.stop()
            self.keepAlive = nil
            self.hideCard()
            self.endLiveActivity()
            // Let other apps' music carry on or resume, and go back to the polite mixing mode.
            let s = AVAudioSession.sharedInstance()
            try? s.setActive(false, options: .notifyOthersOnDeactivation)
            try? s.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            call.resolve()
        }
    }

    // MARK: - Live Activity (lock-screen card that works alongside other apps' music)

    /// Start the Live Activity, or update it if it is already showing.
    /// Called every second from update(), so the first job is to do NOTHING unless something changed:
    /// iOS limits how often an app may update a Live Activity, and the countdown doesn't need
    /// updates anyway because the card counts down by itself towards `endDate`.
    private func showLiveActivity(workout: String, label: String, colorHex: String,
                                  running: Bool, secondsLeft: Double, next: String) {
        guard #available(iOS 16.2, *), ActivityAuthorizationInfo().areActivitiesEnabled else { return }

        let end = Date().addingTimeInterval(secondsLeft)
        let state = IntervalActivityAttributes.ContentState(
            label: label, colorHex: colorHex, running: running, endDate: end,
            secondsLeft: Int(secondsLeft.rounded()), next: next)
        // The card's "use by" time. While the app is alive a fresh update always arrives before it (at the
        // next section). If the app has died, iOS marks the card stale and it shows "Open Interval Studio"
        // (IntervalLiveActivity.swift). A paused workout gets an hour, as nothing changes while paused.
        let stale = running ? end.addingTimeInterval(30) : Date().addingTimeInterval(3600)

        if let activity = liveActivity as? Activity<IntervalActivityAttributes> {
            // Which things count as "changed"? A new section, pause/resume, a new "next" line, or
            // (while running) the end time moving by more than 1.5 s, e.g. after skip or +10 s.
            let changed = label != liveLabel || running != liveRunning || next != liveNext
                || (running && abs(end.timeIntervalSince(liveEnd)) > 1.5)
                || (!running && Int(secondsLeft.rounded()) != liveSecondsLeft)
            guard changed else { return }
            remember(label: label, running: running, next: next, end: end, secondsLeft: secondsLeft)
            enqueueLive { await activity.update(ActivityContent(state: state, staleDate: stale)) }
        } else {
            // Not showing yet. First clear any card left behind by an earlier run of the app.
            for old in Activity<IntervalActivityAttributes>.activities {
                enqueueLive { await old.end(nil, dismissalPolicy: .immediate) }
            }
            do {
                liveActivity = try Activity.request(
                    attributes: IntervalActivityAttributes(workoutName: workout),
                    content: ActivityContent(state: state, staleDate: stale),
                    pushType: nil)
                remember(label: label, running: running, next: next, end: end, secondsLeft: secondsLeft)
            } catch {
                // Most likely the user turned Live Activities off for the app in iPhone Settings. Not an error for us.
                liveActivity = nil
            }
        }
    }

    /// Run one Live Activity change (update or end) AFTER the previous one has finished.
    /// Why: each change is an async job. Started separately, two jobs sent a moment apart (e.g. at a
    /// section change) can finish in the wrong order, leaving the OLD section on the card, which looked
    /// like "stuck at 0:00". Chaining them guarantees the order we sent them in.
    private func enqueueLive(_ work: @escaping () async -> Void) {
        let previous = liveChain
        liveChain = Task {
            await previous?.value
            await work()
        }
    }

    private func remember(label: String, running: Bool, next: String, end: Date, secondsLeft: Double) {
        liveLabel = label; liveRunning = running; liveNext = next
        liveEnd = end; liveSecondsLeft = Int(secondsLeft.rounded())
    }

    /// Remove the Live Activity (workout over, the user switched "Keep my music playing" off, or a
    /// leftover card was found when the app opened).
    /// If the workout finishes with the phone locked, iOS may put the app to sleep the moment our sound
    /// stops, before the card is gone. beginBackgroundTask asks iOS for a few more seconds to finish.
    private func endLiveActivity() {
        guard #available(iOS 16.2, *) else { return }
        if liveActivity != nil || !Activity<IntervalActivityAttributes>.activities.isEmpty {
            if liveEndTask == .invalid {
                liveEndTask = UIApplication.shared.beginBackgroundTask(withName: "Remove workout card") { [weak self] in
                    self?.finishLiveEndTask()   // time ran out: we must hand the extra time back
                }
            }
            for a in Activity<IntervalActivityAttributes>.activities {
                enqueueLive { await a.end(nil, dismissalPolicy: .immediate) }
            }
            enqueueLive { [weak self] in
                DispatchQueue.main.async { self?.finishLiveEndTask() }
            }
        }
        liveActivity = nil
        liveLabel = ""
    }

    /// Tell iOS we no longer need the extra seconds.
    private func finishLiveEndTask() {
        guard liveEndTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(liveEndTask)
        liveEndTask = .invalid
    }

    /// notes = [{ freq, start, dur, gain }, ...]: a short beep or a few beeps in a row.
    /// start and dur are in seconds, as in the web code's tone().
    @objc func playTones(_ call: CAPPluginCall) {
        let raw = (call.getArray("notes") ?? []).compactMap { $0 as? [String: Any] }
        var notes: [(f: Double, start: Double, dur: Double, gain: Double)] = []
        for d in raw {
            guard let f = (d["freq"] as? NSNumber)?.doubleValue,
                  let dur = (d["dur"] as? NSNumber)?.doubleValue else { continue }
            notes.append((f, (d["start"] as? NSNumber)?.doubleValue ?? 0, dur, (d["gain"] as? NSNumber)?.doubleValue ?? 0.2))
        }
        guard !notes.isEmpty else { call.resolve(); return }
        DispatchQueue.main.async {
            self.ensureSession()
            self.play(data: self.synthesize(notes), hint: AVFileType.wav.rawValue, volume: 1.0)
            call.resolve()
        }
    }

    /// path = "voices/drill/n3" (no ".mp3"), volume = 0...1.
    /// path = "mine/n3" plays one of the user's own recordings (see loadClip).
    @objc func playClip(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { call.reject("No clip given"); return }
        let volume = Float(max(0.0, min(1.0, call.getDouble("volume") ?? 1.0)))
        DispatchQueue.main.async {
            self.ensureSession()
            if path.hasPrefix("mine/") {
                guard let data = self.userClips[String(path.dropFirst(5))] else { call.reject("Recording not loaded: \(path)"); return }
                self.play(data: data, hint: AVFileType.wav.rawValue, volume: volume)
                call.resolve()
                return
            }
            guard let data = self.clip(path) else { call.reject("Clip not found: \(path)"); return }
            self.play(data: data, hint: AVFileType.mp3.rawValue, volume: volume)
            call.resolve()
        }
    }

    /// Hands over one of the user's "My voice" recordings, already trimmed and levelled by the
    /// web app and packed as a WAV file (sent as base64 text). Kept here so playClip can play it
    /// with the screen locked, which the web app's own audio can't do.
    @objc func loadClip(_ call: CAPPluginCall) {
        guard let key = call.getString("key"),
              let text = call.getString("wav"),
              let data = Data(base64Encoded: text) else { call.reject("Bad recording"); return }
        DispatchQueue.main.async {
            self.userClips[key] = data
            call.resolve()
        }
    }

    // MARK: - Vibrate and backup sharing

    /// pattern = [on, off, on, ...] in milliseconds (same as Android). iOS gives apps only one
    /// fixed buzz (about 0.4 s), so we fire one at the start of every "on" part, at least
    /// half a second apart so they don't run into each other.
    @objc func vibrate(_ call: CAPPluginCall) {
        let pattern = (call.getArray("pattern") ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
        var starts: [Double] = []
        var t = 0.0
        for (i, ms) in pattern.enumerated() {
            if i % 2 == 0 { starts.append(max(t, (starts.last ?? -1) + 500)) }
            t += ms
        }
        if starts.isEmpty { starts = [0] }
        for s in starts {
            DispatchQueue.main.asyncAfter(deadline: .now() + s / 1000) {
                AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
            }
        }
        call.resolve()
    }

    /// Writes the backup text to a temporary .json file and opens iOS's share sheet for it.
    @objc func shareFile(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else { call.reject("Nothing to share"); return }
        // keep the file name plain: letters, digits, dot, dash, underscore
        let raw = call.getString("name") ?? "interval-studio-workouts.json"
        let name = String(raw.map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_" ? $0 : "_" })
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do { try text.write(to: url, atomically: true, encoding: .utf8) }
        catch { call.reject("Could not make the file"); return }
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else { call.reject("No screen to show the share sheet on"); return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            // iPad needs a spot to point the sheet's pop-over at
            sheet.popoverPresentationController?.sourceView = vc.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
            sheet.completionWithItemsHandler = { _, completed, _, _ in call.resolve(["shared": completed]) }
            vc.present(sheet, animated: true)
        }
    }

    // MARK: - Keep-alive and heartbeat

    /// A one-second silent sound on endless repeat. iOS lets an app that is playing
    /// sound carry on running when the screen locks (Info.plist has the "audio" mode).
    private func startKeepAlive() {
        if keepAlive?.isPlaying == true { return }
        let silence = [Int16](repeating: 0, count: 8000)
        guard let p = try? AVAudioPlayer(data: wav(silence, rate: 8000), fileTypeHint: AVFileType.wav.rawValue) else { return }
        p.numberOfLoops = -1
        p.prepareToPlay()
        p.play()
        keepAlive = p
    }

    /// Tells the web app "tick" 4 times a second so its timer and cues keep going.
    private func startTicks() {
        if tickTimer != nil { return }
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + 0.25, repeating: 0.25)
        t.setEventHandler { [weak self] in
            self?.notifyListeners("action", data: ["action": "tick"])
        }
        t.resume()
        tickTimer = t
    }

    private func stopTicks() {
        tickTimer?.cancel()
        tickTimer = nil
    }

    // MARK: - Lock-screen card

    /// Connects the lock-screen / headphone / Control Center buttons. Done once.
    private func setupButtons() {
        if buttonsReady { return }
        buttonsReady = true
        UIApplication.shared.beginReceivingRemoteControlEvents()
        let c = MPRemoteCommandCenter.shared()
        func connect(_ command: MPRemoteCommand, _ action: String) {
            command.isEnabled = true
            command.addTarget { [weak self] _ in
                DispatchQueue.main.async { self?.notifyListeners("action", data: ["action": action]) }
                return .success
            }
        }
        connect(c.playCommand, "play")
        connect(c.pauseCommand, "pause")
        connect(c.togglePlayPauseCommand, "toggle")
        connect(c.nextTrackCommand, "next")
        connect(c.previousTrackCommand, "prev")
        // Buttons we don't use stay off, so they don't appear greyed out on the card.
        c.skipForwardCommand.isEnabled = false
        c.skipBackwardCommand.isEnabled = false
        c.seekForwardCommand.isEnabled = false
        c.seekBackwardCommand.isEnabled = false
        c.changePlaybackPositionCommand.isEnabled = false
    }

    /// Fills iOS's "Now Playing" card. The progress bar and its running time are drawn and
    /// moved by iOS itself from the position and playback rate, so they don't go stale.
    private func showCard(title: String, artist: String, album: String, label: String, colorHex: String,
                          running: Bool, duration: Double, position: Double) {
        let key = label + colorHex
        if key != artworkKey || artwork == nil {
            artworkKey = key
            let image = cardPicture(label: label, colorHex: colorHex)
            artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyAlbumTitle: album,
            MPNowPlayingInfoPropertyPlaybackRate: running ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPMediaItemPropertyPlaybackDuration: max(duration, position + 0.1)
        ]
        if let a = artwork { info[MPMediaItemPropertyArtwork] = a }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = running ? .playing : .paused
    }

    private func hideCard() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
        let c = MPRemoteCommandCenter.shared()
        [c.playCommand, c.pauseCommand, c.togglePlayPauseCommand, c.nextTrackCommand, c.previousTrackCommand]
            .forEach { $0.removeTarget(nil) }
        buttonsReady = false
        artwork = nil
        artworkKey = ""
    }

    /// The square picture on the card: the section's colour with its name in big white letters.
    /// It only ever holds the section name, never a countdown, so it can't go out of date.
    private func cardPicture(label: String, colorHex: String) -> UIImage {
        let size = CGSize(width: 600, height: 600)
        return UIGraphicsImageRenderer(size: size).image { _ in
            color(from: colorHex).setFill()
            UIRectFill(CGRect(origin: .zero, size: size))
            let style = NSMutableParagraphStyle()
            style.alignment = .center
            let text = label as NSString
            var font = 150.0
            var attrs: [NSAttributedString.Key: Any] = [:]
            // shrink the lettering until the name fits across the picture
            repeat {
                attrs = [.font: UIFont.systemFont(ofSize: CGFloat(font), weight: .heavy),
                         .foregroundColor: UIColor.white, .paragraphStyle: style]
                font -= 10
            } while text.size(withAttributes: attrs).width > size.width - 60 && font > 40
            let h = text.size(withAttributes: attrs).height
            text.draw(in: CGRect(x: 30, y: (size.height - h) / 2, width: size.width - 60, height: h), withAttributes: attrs)
        }
    }

    /// "#F0343F" -> a colour.
    private func color(from hex: String) -> UIColor {
        var h = hex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return UIColor.systemRed }
        return UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                       blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }

    // MARK: - Playing sounds

    private func play(data: Data, hint: String, volume: Float) {
        guard let p = try? AVAudioPlayer(data: data, fileTypeHint: hint) else { return }
        p.delegate = self
        p.volume = volume
        p.prepareToPlay()
        p.play()
        playing.insert(p)
    }

    public func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        playing.remove(player)
    }

    /// Reads a voice clip from the app bundle (the web files are copied into "public").
    private func clip(_ path: String) -> Data? {
        if let cached = clipCache[path] { return cached }
        let name = (path as NSString).lastPathComponent
        let folder = (path as NSString).deletingLastPathComponent
        guard let url = Bundle.main.url(forResource: name, withExtension: "mp3", subdirectory: "public/" + folder),
              let data = try? Data(contentsOf: url) else { return nil }
        clipCache[path] = data
        return data
    }

    // MARK: - Making beeps

    /// Builds the beeps as a small WAV sound. Each note is a sine wave that fades in over
    /// 15 ms and fades out smoothly (exponentially) to its end, the same shape as the web code.
    private func synthesize(_ notes: [(f: Double, start: Double, dur: Double, gain: Double)]) -> Data {
        let rate = 44100.0
        let total = (notes.map { $0.start + $0.dur }.max() ?? 0) + 0.05
        var mix = [Double](repeating: 0, count: Int(total * rate))
        for n in notes {
            let first = Int(n.start * rate)
            let length = Int(n.dur * rate)
            let peak = max(0.0005, n.gain)
            let attack = 0.015
            let decay = max(0.001, n.dur - attack)
            for i in 0..<length where first + i < mix.count {
                let t = Double(i) / rate
                let envelope = t < attack
                    ? 0.0001 * pow(peak / 0.0001, t / attack)
                    : peak * pow(0.0001 / peak, (t - attack) / decay)
                mix[first + i] += sin(2 * Double.pi * n.f * t) * envelope
            }
        }
        let samples = mix.map { Int16(max(-1.0, min(1.0, $0)) * 32767) }
        return wav(samples, rate: Int(rate))
    }

    /// Wraps 16-bit mono samples in a WAV header so AVAudioPlayer can play them.
    private func wav(_ samples: [Int16], rate: Int) -> Data {
        var d = Data()
        func u32(_ v: Int) { var x = UInt32(v).littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: Int) { var x = UInt16(v).littleEndian; d.append(Data(bytes: &x, count: 2)) }
        let bytes = samples.count * 2
        d.append("RIFF".data(using: .ascii)!); u32(36 + bytes)
        d.append("WAVE".data(using: .ascii)!)
        d.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append("data".data(using: .ascii)!); u32(bytes)
        samples.forEach { var x = $0.littleEndian; d.append(Data(bytes: &x, count: 2)) }
        return d
    }
}
