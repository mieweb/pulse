# cordova-host

An iOS and Android app for trying `embed/packages/cordova-plugin-pulse`. It
shows the transport test page `cap-host` started with (`www/host.js` is an earlier copy of cap-host's,
without its test-server host services, open/close ×10 run and deep-link queue), reaching the plugin
through `window.PulseKit` after `deviceready`.

Only the sources are committed. `node_modules/`, `platforms/` and `plugins/` are generated (see
`embed/hosts/.gitignore`). The plugin comes from this repo through a relative `file:` dependency, and
`config.xml` adds the Info.plist keys PulseKit needs.

Use Node 24. Run `npm ci` in the Pulse root first. Each platform copies the native plugin
during installation. Reinstall it after changing its native code.

## Android

Use cordova-android 15 and the [Android prerequisites](../../../docs/embedding/cordova.md#android).
Point Gradle at the unpacked PulseKit Maven repository. The source plugin accepts one version,
including the checked [0.1.0 release](https://github.com/mieweb/pulse/releases/tag/pulsekit-v0.1.0).

```sh
cd embed/hosts/cordova-host
npm install
export PULSEKIT_ANDROID_LOCAL=/absolute/path/to/pulsekit-maven
npx cordova platform add android@15
npx cordova build android
```

Install the debug APK on a dedicated ARM64 phone emulator (API 29+). Tap **Configure**,
**Set account**, then **Record**. With a current source build, choose **More → Record video**,
tap the shutter to stop, then choose **More → Export**. With the 0.1.0 native library, tap
the record button to start and stop, then tap **Export**. In both versions, tap **Use this
video** and leave the result unacknowledged. From this directory, pass the emulator serial
to the file check.

```sh
node check-android.mjs emulator-5554
```

The check runs the source client in the debug host's WebView. It reads the MP4 and v2 project,
checks that private metadata stays inaccessible, signs the test account out and back in to check
access, then reloads the page. It leaves the result in the inbox. Tap **Configure**, **Set account**,
**Pending**, **Acknowledge all**, then **Pending** again to check cleanup.

## iOS

PulseKit reaches the app through the plugin's `PulseKit.podspec`. Until the release workflow fills in
its download URL, point `PULSEKIT_LOCAL` at a folder of PulseKit `*.xcframework` files (the output of
`embed/scripts/package-ios.mjs`, or a staged `expo-brownfield` build). The podspec zips that folder
into the system temp folder and uses the zip.

```sh
cd embed/hosts/cordova-host
npm install
export PULSEKIT_LOCAL=/absolute/path/to/xcframeworks
npx cordova platform add ios    # first time only; installs the plugin and runs pod install
npx cordova build ios --emulator
open platforms/ios/App.xcworkspace
```

- After rebuilding PulseKit, run `pod cache clean PulseKit --all` and `npx cordova prepare ios`, so
  CocoaPods takes the new zip instead of its cached copy.

## Check either host

The page logs `ready (Cordova)` and an `info` reply. Tap **Configure**, **Set account**, then
**Record**: Pulse opens, and when the flow ends, its reply and a `flowResult` event arrive. Without an
account, **Record** and **Pending** answer `no_account`. The data API buttons work as in
[cap-host](../cap-host/README.md#ios). **Reload page** while a result is
unacknowledged, then **Pending** lists it. A `flowResult` sent while the page was reloading reaches
the page once it subscribes again.
