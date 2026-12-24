package com.mieweb.pulse.cordova;

import android.content.Context;
import android.util.JsonReader;
import android.webkit.WebResourceResponse;

import org.apache.cordova.CordovaPluginPathHandler;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.StringReader;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

/** Serves Pulse FileRefs to this page at the Cordova WebView's origin. */
final class PulseFiles {
    // WebViewAssetLoader passes a decoded path without the leading slash or query string.
    private static final String PREFIX = "__pulsekit__/";
    private static final Pattern NAMESPACE = Pattern.compile("[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}");
    private static final Pattern RESULT =
            Pattern.compile("results/[A-Za-z0-9._-]{1,64}\\.(mp4|project\\.json)");
    // A catalog poster can be a clip thumbnail or an edited cover (src/utils/media-paths.ts).
    private static final Pattern DRAFT = Pattern.compile(
            "drafts/[A-Za-z0-9_-][A-Za-z0-9._-]*/(export\\.mp4|poster\\.jpg|"
                    + "segments/[A-Za-z0-9._-]+\\.(thumb|cover\\.[0-9]+)\\.jpg)");

    // Like PulseKit's account, access belongs to the process. A replacement page must revoke
    // the previous WebView's handler even if Android has yet to destroy its Activity.
    private static volatile PulseFiles owner;
    private final File filesDir;
    private final CordovaPluginPathHandler handler = new CordovaPluginPathHandler(this::serve);
    private String namespace;
    private volatile String logPath;

    PulseFiles(Context context) {
        filesDir = context.getFilesDir();
    }

    CordovaPluginPathHandler handler() {
        return handler;
    }

    void release() {
        if (owner == this) owner = null;
    }

    // PulseJson keeps the first occurrence of a key. JSONObject would keep the last, so a
    // repeated method could hide an account switch. Skip arguments without materializing them.
    private static String methodOf(String request) throws IOException {
        try (JsonReader reader = new JsonReader(new StringReader(request))) {
            reader.beginObject();
            while (reader.hasNext()) {
                if ("method".equals(reader.nextName())) return reader.nextString();
                reader.skipValue();
            }
            return null;
        }
    }

    /** Main-thread replies update what the WebView's request thread can read. */
    synchronized void observe(String requestJson, String replyJson) {
        try {
            String method = methodOf(requestJson);
            if (!"configure".equals(method) && !"info".equals(method)
                    && !"setAccount".equals(method) && !"logFile".equals(method)) return;
            JSONObject reply = new JSONObject(replyJson);
            if ("configure".equals(method)) {
                if (reply.optBoolean("ok") && owner != null) owner.logPath = null;
                return;
            }
            JSONObject result = reply.optJSONObject("result");
            if ("logFile".equals(method)) {
                logPath = reply.optBoolean("ok") && result != null ? result.optString("path") : null;
                return;
            }
            if (!reply.optBoolean("ok")) {
                // setAccount switches reads even when the running editor needs a restart.
                JSONObject error = reply.optJSONObject("error");
                if (!"setAccount".equals(method) || error == null
                        || !"restart_required".equals(error.optString("code"))) return;
                result = error.optJSONObject("details");
            }
            Object value = result == null ? null : result.opt("namespace");
            String next = value instanceof String && NAMESPACE.matcher((String) value).matches()
                    ? (String) value : null;
            if (owner != this || !Objects.equals(namespace, next)) logPath = null;
            namespace = next;
            owner = this;
        } catch (IOException | IllegalStateException | JSONException ignored) {
            // Malformed calls are handled by PulseKit. They grant no access here.
        }
    }

    private synchronized String mimeType(String path) {
        if (owner != this || namespace == null || !path.startsWith(namespace + "/")) return null;
        String rel = path.substring(namespace.length() + 1);
        if ("logs/pulse.log".equals(rel)) {
            File log = new File(filesDir, "PulseKit/" + path);
            return log.getPath().equals(logPath) ? "text/plain" : null;
        }
        if (!RESULT.matcher(rel).matches() && !DRAFT.matcher(rel).matches()) return null;
        if (rel.endsWith(".mp4")) return "video/mp4";
        if (rel.endsWith(".jpg")) return "image/jpeg";
        return "application/json";
    }

    private WebResourceResponse serve(String path) {
        if (!path.startsWith(PREFIX)) return null; // Another plugin or a bundled asset.
        String relative = path.substring(PREFIX.length());
        String mime = mimeType(relative);
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        if (mime != null) {
            try {
                File file = new File(filesDir.getCanonicalFile(), "PulseKit/" + relative);
                // Reject symlinks at every level, including a link to another account's file.
                if (file.equals(file.getCanonicalFile()) && file.isFile()) {
                    headers.put("Content-Length", Long.toString(file.length()));
                    return new WebResourceResponse(
                            mime, null, 200, "OK", headers, new FileInputStream(file));
                }
            } catch (IOException | SecurityException ignored) {
                // A draft may have been deleted or a result acknowledged since the reply.
            }
        }
        return new WebResourceResponse("text/plain", null, 404, "Not Found", headers, null);
    }
}
