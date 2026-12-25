package expo.modules.pulsewatch

import android.content.Context
import android.graphics.Rect
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class PulseWatchModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulseWatchScrubber")
    View(ScrubberGestureExclusion::class) {}
  }
}

// Android posts gesture updates asynchronously. Publish the row on the window's
// root view, which is still attached when the player is removed.
class ScrubberGestureExclusion(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), ViewTreeObserver.OnPreDrawListener {
  private val bounds = Rect()
  private var row: Rect? = null

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(this)
  }

  // React Native can position a screen without triggering Android's global layout.
  override fun onPreDraw(): Boolean {
    updateRow(if (isShown && getGlobalVisibleRect(bounds)) bounds else null)
    return true
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(this)
    updateRow(null)
    super.onDetachedFromWindow()
  }

  private fun updateRow(next: Rect?) {
    if (next == row) return
    val root = rootView
    val rects = root.systemGestureExclusionRects.toMutableList()
    row?.let { rects.remove(it) }
    row = next?.let { Rect(it) }
    row?.let { rects.add(it) }
    root.systemGestureExclusionRects = rects
  }
}
