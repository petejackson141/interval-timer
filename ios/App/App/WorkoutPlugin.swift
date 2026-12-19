import Foundation
import Capacitor
import AVFoundation
import AudioToolbox
import MediaPlayer
import UIKit
import UniformTypeIdentifiers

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
///   vibrate()     Settings > Vibrate. iPhones can't play custom buzz lengths to an app, so every
///                 "on" part of the pattern becomes one standard iPhone buzz.
///   shareFile()   Settings > Export library: iOS's share sheet (it includes "Save to Files").
@objc(WorkoutPlugin)
public class WorkoutPlugin: CAPPlugin, CAPBridgedPlugin, AVAudioPlayerDelegate, UIDocumentPickerDelegate {

    public let identifier = "WorkoutPlugin"
    public let jsName = "WorkoutNotification"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playTones", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playClip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadClip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vibrate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importFile", returnType: CAPPluginReturnPromise)
    ]

    private var importCall: CAPPluginCall?        // the web app is waiting for the file the user picks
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

    // MARK: - Setup

    public override func load() {
        // If a call, Siri or an alarm interrupts our sound, start again when it ends.
        NotificationCenter.default.addObserver(self, selector: #selector(audioInterrupted(_:)),
                                               name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(audioServicesReset),
                                               name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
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
                self.hideCard()       // music-underneath mode: no card (iOS wouldn't show it anyway)
                call.resolve()
                return
            }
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
            // Let other apps' music carry on or resume, and go back to the polite mixing mode.
            let s = AVAudioSession.sharedInstance()
            try? s.setActive(false, options: .notifyOthersOnDeactivation)
            try? s.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            call.resolve()
        }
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

    /// Opens iOS's own file picker (the same one the Files app uses) and gives the web app the
    /// text of the file the user chooses: { text: "..." }, or { text: null } if they cancel.
    /// Used by Settings > Import library, because the web page's file picker showed no files.
    @objc func importFile(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else { call.reject("No screen to show the picker on"); return }
            self.importCall = call
            // .data accepts any file; the web app checks that the contents are a valid export
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText, .data], asCopy: true)
            picker.delegate = self
            picker.allowsMultipleSelection = false
            vc.present(picker, animated: true)
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = importCall else { return }
        importCall = nil
        guard let url = urls.first else { call.resolve(["text": NSNull()]); return }
        // asCopy gave us our own copy inside the app, so no special access is needed to read it
        if let text = try? String(contentsOf: url, encoding: .utf8) {
            call.resolve(["text": text])
        } else {
            call.reject("That file couldn't be read as text")
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        importCall?.resolve(["text": NSNull()])
        importCall = nil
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
