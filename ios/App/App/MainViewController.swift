import UIKit
import Capacitor

/// The app's main screen. It is the standard Capacitor web view, plus our own plugin
/// (WorkoutPlugin), which Capacitor doesn't find by itself because it lives in this app.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(WorkoutPlugin())
    }
}
