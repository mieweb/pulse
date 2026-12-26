package expo.modules.pulseplayer

import android.content.Context
import android.graphics.Rect
import android.view.ViewTreeObserver
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class PulsePlayerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulsePlayerGestureExclusion")
    View(PlayerGestureExclusion::class) {
      Events("onGestureInset")
    }
  }
}

// Android posts gesture updates asynchronously. Publish each exclusion on the window's
// root view, which is still attached when the player is removed.
class PlayerGestureExclusion(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), ViewTreeObserver.OnPreDrawListener {
  private val bounds = Rect()
  private var exclusion: Rect? = null
  private val onGestureInset by EventDispatcher()

  init {
    // Android limits exclusions to 200 dp per edge. Keep the thread outside the
    // reported gesture insets so it doesn't compete with the scrubber for that space.
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val edges = insets.getInsets(WindowInsetsCompat.Type.systemGestures())
      val inset = maxOf(edges.left, edges.right) / resources.displayMetrics.density
      onGestureInset(mapOf("inset" to inset))
      insets
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    requestApplyInsets()
    viewTreeObserver.addOnPreDrawListener(this)
  }

  // React Native can position a screen without triggering Android's global layout.
  override fun onPreDraw(): Boolean {
    updateExclusion(if (isShown && getGlobalVisibleRect(bounds)) bounds else null)
    return true
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(this)
    updateExclusion(null)
    super.onDetachedFromWindow()
  }

  private fun updateExclusion(next: Rect?) {
    if (next == exclusion) return
    val root = rootView
    val rects = root.systemGestureExclusionRects.toMutableList()
    exclusion?.let { rects.remove(it) }
    exclusion = next?.let { Rect(it) }
    exclusion?.let { rects.add(it) }
    root.systemGestureExclusionRects = rects
  }
}
