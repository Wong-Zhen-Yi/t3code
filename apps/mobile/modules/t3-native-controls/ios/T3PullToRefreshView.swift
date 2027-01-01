import ExpoModulesCore
import UIKit

final class T3PullToRefreshView: ExpoView {
  let onRefresh = EventDispatcher()
  let control = T3PullToRefresh()
  var enabled = false {
    didSet { if oldValue != enabled { updateAttachment() } }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateAttachment()
  }

  private func updateAttachment() {
    guard enabled, window != nil else {
      control.detach()
      return
    }
    var ancestor = superview
    while let view = ancestor {
      if let scroll = view as? UIScrollView {
        control.attach(to: scroll) { [weak self] in self?.onRefresh([:]) }
        return
      }
      ancestor = view.superview
    }
  }
}
