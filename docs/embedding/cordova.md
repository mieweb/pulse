# Add Pulse to a Cordova app

Install `@mieweb/pulse-embed` (the client your page calls) and `cordova-plugin-pulse` (the native
plugin). Both platforms use the [same page code](README.md#4-configure-pulse-on-every-page-load).
Use Node 24 and Cordova 13. For iOS, use cordova-ios 8+, a deployment target of 16.4 or later,
Xcode 26+ and CocoaPods. For Android, see [Android](#android).

## Install

**Use the source packages until a release contains these changes.** The 0.1.0 Cordova plugin
returns `unsupported` on Android and its podspec fails to load with CocoaPods 1.16.2. You can
still use that release's native libraries with this checkout.

1. Follow [the local package steps](README.md#use-a-local-build-instead-of-npm) to pack the client
   and plugin. Copy both tarballs into your app's `vendor/` folder.
2. For Android, set up the [Maven repository](#android). For iOS, set `PULSEKIT_LOCAL` to
   the absolute path of the release's verified `PulseKit-xcframeworks.zip` or a directory of
   local XCFrameworks **before** adding the plugin. Leave it set for subsequent builds.
3. From the Cordova app, install both packages at the same version.

```sh
npm install --save-exact ./vendor/mieweb-pulse-embed-0.0.0-dev.tgz
npx cordova plugin add file:./vendor/cordova-plugin-pulse-0.0.0-dev.tgz
```

Cordova copies the plugin to `plugins/` and installs platform files under `platforms/`.
Reinstall the plugin when you change its native sources.

## Android

Use cordova-android 15+, JDK 17 or 21, SDK 36 and Build Tools 36.0.0. The host minimum is API 24.
Pulse opens on camera-equipped Android 10+ phones. Keep your fallback for other devices.

1. Download and [verify the Maven zip](android.md#add-pulsekits-repository). From your app's root,
   unpack it **outside** the generated `platforms/` folder.

   ```sh
   unzip PulseKit-android-maven.zip -d pulsekit-maven
   ```

2. Install the packages [above](#install). If needed, add the Android platform.

   ```sh
   npx cordova platform add android@15
   npx cordova build android
   ```

The plugin adds the repository to the app module. Set `PULSEKIT_ANDROID_LOCAL` to an absolute
repository path to override `pulsekit-maven/`. A development plugin requires one version under
`com/mieweb/pulse/pulsekit/`. A release plugin requires its exact version. Ignore the unpacked
repository in Git and provide it in CI. If you minify the host with the 0.1.0 Maven zip,
add the [PulseKit keep rules](android.md#release-builds-and-r8) before opening the recorder.

Review the [merged permissions](android.md#what-pulsekit-adds-to-your-app) and
[exclude PulseKit from backups](android.md#keep-pulses-videos-out-of-auto-backup). PulseKit
launches its own task. Recover results through `flowResult` and `pendingResults()` after a WebView
reload or [Android restart](android.md#when-android-stops-or-restarts-your-app).

## Set up your app

On iOS, run `npx cordova prepare ios` after configuring the following settings.

1. Set the deployment target, the Swift version and the `Info.plist` keys in `config.xml`. This is
   what the reference host's [`config.xml`](../../embed/hosts/cordova-host/config.xml) has, with
   your own app's words in the purpose strings:

   ```xml
   <preference name="deployment-target" value="16.4" />
   <preference name="SwiftVersion" value="5" />
   <platform name="ios">
     <config-file target="*-Info.plist" parent="NSCameraUsageDescription">
       <string>TimeHuddle records videos for your tickets and clock sessions.</string>
     </config-file>
     <config-file target="*-Info.plist" parent="NSMicrophoneUsageDescription">
       <string>TimeHuddle records sound with your videos.</string>
     </config-file>
     <config-file target="*-Info.plist" parent="NSPhotoLibraryUsageDescription">
       <string>TimeHuddle imports videos from Photos.</string>
     </config-file>
     <config-file target="*-Info.plist" parent="NSPhotoLibraryAddUsageDescription">
       <string>TimeHuddle saves videos to Photos.</string>
     </config-file>
     <edit-config file="*-Info.plist" mode="overwrite" target="UIViewControllerBasedStatusBarAppearance">
       <true />
     </edit-config>
   </platform>
   ```

2. Call the client from your page. The plugin sets `window.PulseKit`, and the client waits for
   `deviceready` before it answers `isAvailable()` (up to 10 s), so you can call it as your page
   starts. In a Meteor app, call it from `Meteor.startup`.

```ts
import { getPulse } from '@mieweb/pulse-embed';

const pulse = getPulse();
await pulse.configure({ hostName: 'TimeHuddle' }); // uploadMode 'pulse', the default
await pulse.setAccount({ serverOrigin: 'https://timehuddle.mieweb.org', userId: currentUser.id });
```

The rest is the same for every host: [steps 4 to 8](README.md#4-configure-pulse-on-every-page-load),
then [uploads.md](uploads.md) for your host services.

## Background uploads on iOS

`cordova-plugin-pulse` doesn't forward background URLSession events to PulseKit, and a Cordova
app's `AppDelegate` is generated by `cordova platform add`. Uploads still run in the background
without it; an upload iOS finishes while your app isn't running is picked up the next time Pulse
runs. To forward the events, add the `AppDelegate` method from
[uploads.md](uploads.md#forward-background-upload-events) to the generated project. That is
UNTESTED in a Cordova app.

## Files your page can load

A result's `export.webUrl`, and a draft's `poster.webUrl` and `export.webUrl`, are already
converted for the WebView. Use `fetch()` for the MP4 and project JSON. Read the result before
`acknowledge()` deletes its files and refresh a draft after `draftsChanged` names it.

Meteor's `WebAppLocalServer.localFileSystemUrl` takes precedence. Other iOS apps use
`WkWebView.convertFilePath`. Android uses Cordova's standard HTTP(S) asset loader at
`/__pulsekit__/` on the WebView origin. Keep that path free. The handler serves the active
account's result files, draft posters and exports, and the log after a successful `logFile()`.
It rejects symlinks, raw clips and private metadata. Reapply `configure` and `setAccount` on
each page load before reading files.

## Results while the page reloads

The plugin holds `flowResult` and `hostRequest` events while no page is subscribed and hands them
over once the reloaded page subscribes again. Reading `pendingResults()` on every page load covers
the rest.

## Try it in the reference host

`embed/hosts/cordova-host` in the Pulse repo is a one-page Android and iOS app with the same
transport test page as the Capacitor host. Its [README](../../embed/hosts/cordova-host/README.md)
has the steps. Tap **Configure**, **Set account**, then **Record**.

## Use a PulseKit you built

Set `PULSEKIT_LOCAL` to a folder of PulseKit `*.xcframework` files before `cordova prepare`. See
[dev-loop.md](dev-loop.md#cordova), and
[README.md](README.md#use-a-local-build-instead-of-npm) for installing the packages from local
copies.
