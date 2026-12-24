# PulseKit's consumer R8 rules (G2). They ship in the AAR (proguard.txt) and apply when a host
# builds with minify on; PulseKit's own build doesn't minify. AGP's fused library bundles no
# consumer rules, so pulsekit-android-gradle.js joins these, expo-brownfield's consumer-rules.pro
# (Expo modules, services, records, views) and every fused module's own into the fused AAR's
# proguard.txt. package-android.mjs refuses an AAR without these rules.

# The public API (PulseKit.kt, PulseKitApi.kt). Hosts and the Capacitor and Cordova plugins call
# it by name; Java callers use PulseKit.shared(context) and the fun interfaces.
-keep class com.mieweb.pulse.kit.PulseKit { public *; }
-keep class com.mieweb.pulse.kit.PulseKit$Companion { public *; }
-keep interface com.mieweb.pulse.kit.PulseReply { *; }
-keep interface com.mieweb.pulse.kit.PulseEventListener { *; }
-keep interface com.mieweb.pulse.kit.PulseOpenLauncher { *; }

# The components the library manifest declares (PR4-D, PR4-E), and their Intent extras' names.
-keep class com.mieweb.pulse.kit.PulseActivity { *; }
-keep class com.mieweb.pulse.kit.PulseUploadService { *; }

# BuildConfig: the stamps info() reports (with-pulsekit-android.js writes them on prebuild).
-keep class com.mieweb.pulse.kit.BuildConfig { *; }

# expo-brownfield's messaging: Pulse JS looks BrownfieldMessaging up by its JS module name.
-keep class expo.modules.brownfield.** { *; }

# whisper.rn: its JNI callbacks resolve these classes by name (the rule app.json's
# expo-build-properties `extraProguardRules` gives the standalone app).
-keep class com.rnwhisper.** { *; }

# VisionCamera registers this helper by its JNI descriptor when the recorder opens. R8 can
# otherwise remove the entire class even when the native method names are preserved.
-keep class com.margelo.nitro.camera.utils.NativeBufferHelper { *; }

# The fused build joins project rules but omits consumer rules from prebuilt AARs. CameraX
# looks up the default provider by its manifest name, and the GIF decoder calls Java via JNI.
# Mirror camera-camera2, camera-core and com.github.penfeizhou.android.animation:gif.
-keep public class androidx.camera.camera2.Camera2Config$DefaultProvider { *; }
-keepclassmembers class * extends android.hardware.camera2.CameraCaptureSession$CaptureCallback {
    public void onReadoutStarted(android.hardware.camera2.CameraCaptureSession,android.hardware.camera2.CaptureRequest,long,long);
}
-keep,allowshrinking class ** extends androidx.camera.core.impl.Quirk
-keep class com.github.penfeizhou.animation.io.Reader { *; }
-keep class com.github.penfeizhou.animation.gif.io.GifReader { *; }
-keep class com.github.penfeizhou.animation.gif.decode.GifFrame { *; }

# Media3's PlayerView and PlayerControlView reflect on these ExoPlayer methods. Without
# media3-ui's rules the preview can crash as playback ends and the controls reappear.
-keep interface androidx.media3.exoplayer.ExoPlayer {
    void setImageOutput(androidx.media3.exoplayer.image.ImageOutput);
    void setScrubbingModeEnabled(boolean);
    boolean isScrubbingModeEnabled();
}
-keep interface androidx.media3.exoplayer.image.ImageOutput {
    void onImageAvailable(long, android.graphics.Bitmap);
}
-keep class androidx.media3.transformer.CompositionPlayer {
    void setScrubbingModeEnabled(boolean);
    boolean isScrubbingModeEnabled();
}

# Media3's frame extractor loads these video effects by reflection to make thumbnails.
# Keep the members from media3-exoplayer even when a host never calls setVideoEffects.
-keep class androidx.media3.effect.SingleInputVideoGraph$Factory {
    <init>(androidx.media3.common.VideoFrameProcessor$Factory);
}
-keep class androidx.media3.effect.DefaultVideoFrameProcessor$Factory$Builder {
    <init>();
    androidx.media3.effect.DefaultVideoFrameProcessor$Factory build();
    androidx.media3.effect.DefaultVideoFrameProcessor$Factory$Builder setEnableReplayableCache(boolean);
}
