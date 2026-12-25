package expo.modules.pulsedesktopremote

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

class PulseDesktopRemoteModule : Module() {
  private val context: Context
    get() = checkNotNull(appContext.reactContext).applicationContext
  private var scanning = false

  override fun definition() = ModuleDefinition {
    Name("PulseDesktopRemote")

    AsyncFunction("scanInvitation") Coroutine { ->
      withContext(Dispatchers.Main) {
        check(!scanning) { "The scanner is already open." }
        scanning = true
        try {
          check(allowCamera()) { "Camera access is required to scan the pairing code." }
          scanDesktopInvitation(checkNotNull(appContext.currentActivity))
        } finally {
          scanning = false
        }
      }
    }

    AsyncFunction("discover") Coroutine { pin: String ->
      context.discoverDesktop(pin)
    }

    AsyncFunction("request") Coroutine {
      host: String, port: Int, pin: String, action: String, credential: String, takeId: String?, phoneMic: Boolean ->
      // A preview or long download must never block release, heartbeat or audio capture.
      withContext(Dispatchers.IO) {
        val request = DesktopRequest(host, port, pin, action, credential, takeId, phoneMic)
        val lan = checkNotNull(context.desktopNetworks(host).firstOrNull()) {
          "Connect to the same Wi-Fi or Ethernet network as your Mac."
        }
        request.execute(lan.socketFactory, context.cacheDir)
      }
    }
  }

  private suspend fun allowCamera(): Boolean {
    val camera = Manifest.permission.CAMERA
    if (context.checkSelfPermission(camera) == PackageManager.PERMISSION_GRANTED) return true
    val permissions = appContext.permissions ?: return false
    return suspendCancellableCoroutine { result ->
      permissions.askForPermissions({ response ->
        if (result.isActive) result.resume(response[camera]?.status == PermissionsStatus.GRANTED)
      }, camera)
    }
  }
}
