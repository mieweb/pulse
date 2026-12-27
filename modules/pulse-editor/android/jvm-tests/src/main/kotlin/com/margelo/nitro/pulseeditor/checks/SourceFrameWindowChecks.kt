package com.margelo.nitro.pulseeditor.checks

import com.margelo.nitro.pulseeditor.preview.SourceFrameWindow

fun main() {
  fun window(targetUs: Long, vararg pts: Long, durationUs: Long? = null): SourceFrameWindow? {
    var i = 0
    return SourceFrameWindow.read(targetUs, durationUs) { pts.getOrNull(i++) }
  }

  var count = 0
  fun verify(name: String, ok: Boolean) {
    check(ok) { "FAIL $name" }
    println("ok $name")
    count++
  }

  // Synthetic sparse video. A future reference frame can arrive before the two nearest samples.
  val sparse = window(1_270_000, 0, 2_300_000, 1_130_000, 2_132_277, 1_140_000, 2_132_277)
  verify("nearest neighbours in presentation order", sparse == SourceFrameWindow(1_140_000, 2_132_277, null))
  verify("hold spans the actual sample interval", sparse?.gapUs == 992_277L)
  verify("sample at the target starts a new interval",
    window(40_000, 0, 80_000, 40_000, 40_000) == SourceFrameWindow(40_000, 80_000, null))
  verify("ignore preroll without shifting a delayed first frame",
    window(1_000, -20_000, 10_000) == SourceFrameWindow(null, 10_000, null))
  verify("no usable samples", window(50_000, -20_000, durationUs = 100_000) == null)
  val last = window(1_500_000, 0, 1_000_000, durationUs = 2_000_000)
  verify("EOF duration bounds a hold without inventing another sample",
    last == SourceFrameWindow(1_000_000, null, 2_000_000) && last.gapUs == 1_000_000L)
  verify("unknown or expired duration does not prove a hold",
    window(1_500_000, 1_000_000)?.gapUs == null && window(1_500_000, 1_000_000, durationUs = 1_500_000)?.gapUs == null)

  var reads = 0
  val normal = SourceFrameWindow.read(100_000, 100_000_000) { 40_000L * reads++ }
  verify("stop after bounded lookahead", normal == SourceFrameWindow(80_000, 120_000, null) && reads < 40)
  reads = 0
  val partial = SourceFrameWindow.read(10_000_000, 20_000_000) { 1_000L * reads++ }
  verify("a long GOP exhausts the budget without reporting EOF", partial == null && reads <= 240)
  println("$count checks, 0 failed")
}
