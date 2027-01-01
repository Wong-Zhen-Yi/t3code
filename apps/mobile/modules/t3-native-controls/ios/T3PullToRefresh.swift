import UIKit

/// UIRefreshControl needs the content to bounce. Recognize a downward pull at the top
/// independently so even a list shorter than the viewport can refresh without moving.
public final class T3PullToRefresh: UIActivityIndicatorView, UIGestureRecognizerDelegate {
  private let pull = UIPanGestureRecognizer()
  private let threshold: CGFloat
  private var onRefresh: (() -> Void)?
  private var top: NSLayoutConstraint?
  public var offset: CGFloat = 0 { didSet { updatePosition() } }
  public var refreshing = false {
    didSet { if oldValue != refreshing { show(progress: refreshing ? 1 : 0) } }
  }

  public init(threshold: CGFloat = 72) {
    self.threshold = threshold
    super.init(style: .medium)
    isUserInteractionEnabled = false
    translatesAutoresizingMaskIntoConstraints = false
    backgroundColor = .secondarySystemBackground
    layer.cornerRadius = 18
    layer.zPosition = 1
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 36), heightAnchor.constraint(equalToConstant: 36),
    ])
    pull.maximumNumberOfTouches = 1
    pull.delegate = self
    pull.addTarget(self, action: #selector(handlePull))
  }

  @available(*, unavailable)
  public required init?(coder: NSCoder) { fatalError() }

  public func attach(to scrollView: UIScrollView, onRefresh: @escaping () -> Void) {
    self.onRefresh = onRefresh
    guard superview !== scrollView else { return }
    detachFromScrollView()
    scrollView.addGestureRecognizer(pull)
    scrollView.addSubview(self)
    let guide = scrollView.frameLayoutGuide
    let top = topAnchor.constraint(equalTo: guide.topAnchor)
    self.top = top
    NSLayoutConstraint.activate([top, centerXAnchor.constraint(equalTo: guide.centerXAnchor)])
    show(progress: refreshing ? 1 : 0)
  }

  public func detach() {
    onRefresh = nil
    detachFromScrollView()
  }

  private func detachFromScrollView() {
    pull.view?.removeGestureRecognizer(pull)
    top = nil
    stopAnimating()
    removeFromSuperview()
  }

  public override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard let scroll = superview as? UIScrollView, scroll.isScrollEnabled, !refreshing,
          scroll.contentOffset.y <= -scroll.adjustedContentInset.top + 0.5 else { return false }
    let velocity = pull.velocity(in: scroll)
    return velocity.y > abs(velocity.x)
  }

  public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    other === (superview as? UIScrollView)?.panGestureRecognizer
  }

  @objc private func handlePull() {
    guard !refreshing, let scroll = superview as? UIScrollView else { return }
    let distance = pull.translation(in: scroll).y
    let atTop = scroll.contentOffset.y <= -scroll.adjustedContentInset.top + 0.5
    if pull.state == .began || pull.state == .changed {
      show(progress: atTop ? min(1, max(0, distance / threshold)) : 0)
    } else {
      show(progress: 0)
      if pull.state == .ended && atTop && distance >= threshold { onRefresh?() }
    }
  }

  private func updatePosition() {
    guard let scroll = superview as? UIScrollView else { return }
    top?.constant = scroll.adjustedContentInset.top + offset + 8
  }

  private func show(progress: CGFloat) {
    guard progress > 0, superview != nil else {
      stopAnimating()
      return
    }
    updatePosition()
    color = tintColor
    alpha = progress
    if !isAnimating { startAnimating() }
  }
}
