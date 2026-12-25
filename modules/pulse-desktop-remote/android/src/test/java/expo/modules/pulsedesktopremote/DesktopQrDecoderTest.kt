package expo.modules.pulsedesktopremote

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DesktopQrDecoderTest {
  @Test fun decodesOnlyDesktopInvitesFromPaddedCameraFrames() {
    val decoder = DesktopQrDecoder()
    val size = 480
    val stride = size + 16
    fun scan(payload: String): String? {
      val qr = QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, size, size)
      val frame = ByteArray(stride * size)
      for (y in 0 until size) for (x in 0 until size) {
        frame[y * stride + x] = if (qr[x, y]) 0 else -1
      }
      return decoder.decode(frame, stride, size, size)
    }

    assertNull(decoder.decode(ByteArray(stride * size), stride, size, size))
    assertNull(scan("pulsecam://?server=test"))
    assertNull(scan("pulsecam://desktop.evil.example?host=10.0.0.4"))
    val invite = "pulsecam://desktop?host=10.0.0.4&port=5555&pin=${"a".repeat(64)}&invite=${"x".repeat(48)}"
    assertEquals(invite, scan(invite))
  }
}
