import ExpoModulesCore
import UIKit

public final class T3ScrollDefaultsSubscriber: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    // These native text inputs and markdown scrollers don't go through React's ScrollView.
    // Limit the defaults to the app's renderers so system sheets and pickers keep their gestures.
    for name in ["RCTUITextView", "ENRMHorizontalScrollView"] {
      if let type = NSClassFromString(name) as? UIScrollView.Type {
        type.appearance().bounces = false
      }
    }
  }
}
