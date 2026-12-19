import WidgetKit
import SwiftUI

/// The entry point of the Live Activity extension. An extension is a tiny separate program that
/// iOS runs just to draw our card. "@main" marks where it starts. It lists what it can draw.
@main
struct IntervalLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        IntervalLiveActivity()
    }
}
