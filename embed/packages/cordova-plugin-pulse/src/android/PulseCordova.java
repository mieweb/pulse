package com.mieweb.pulse.cordova;

import android.app.Activity;
import android.content.Context;

import androidx.annotation.Keep;

import com.mieweb.pulse.kit.PulseKit;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.apache.cordova.CordovaPluginPathHandler;
import org.apache.cordova.PluginResult;
import org.json.JSONArray;

import java.util.HashMap;
import java.util.Map;

/** Cordova loads the class by name from config.xml, including in a minified host. */
@Keep
public final class PulseCordova extends CordovaPlugin {
    // PulseKit has one process-wide listener. An old Activity may be destroyed after its
    // replacement subscribes. Only the owner may detach that listener.
    private static Page listening;
    private PulseKit kit;
    private volatile Page page;

    @Override
    protected void pluginInitialize() {
        // onload=true: register PulseKit's Activity callbacks before the first onResume.
        Context context = cordova.getContext().getApplicationContext();
        kit = PulseKit.shared(context);
        page = new Page(context);
    }

    @Override
    public CordovaPluginPathHandler getPathHandler() {
        Page current = page;
        return current == null ? null : current.files.handler();
    }

    @Override
    public boolean execute(String action, JSONArray args, CallbackContext callback) {
        if (!"call".equals(action) && !"subscribe".equals(action) && !"unsubscribe".equals(action)) {
            return false;
        }
        // execute runs on the WebView thread. Serialize with reset, destroy and PulseKit's
        // callbacks, including the synchronous delivery of events queued before subscribe.
        Page current = page;
        Activity activity = cordova.getActivity();
        activity.runOnUiThread(() -> {
            if (current == null || current != page) return;
            switch (action) {
                case "call":
                    Object json = args.opt(0);
                    if (json instanceof String) {
                        current.call(kit, activity, (String) json, callback);
                    } else {
                        callback.error("Pulse.call takes one JSON string.");
                    }
                    break;
                case "subscribe":
                    if (listening != null) listening.unsubscribe(kit, true);
                    current.subscriber = callback;
                    listening = current;
                    kit.setEventListener(current::emit);
                    break;
                case "unsubscribe":
                    current.unsubscribe(kit, true);
                    callback.success();
                    break;
            }
        });
        return true;
    }

    @Override
    public void onReset() {
        if (page == null) return; // Cordova can navigate to about:blank after onDestroy.
        discardPage();
        page = new Page(cordova.getContext().getApplicationContext());
    }

    @Override
    public void onDestroy() {
        discardPage();
    }

    private void discardPage() {
        Page old = page;
        page = null;
        if (old != null) {
            old.unsubscribe(kit, false);
            old.calls.clear();
            old.files.release();
        }
    }

    // A long-running open must not retain the old Activity or reply into a reloaded WebView.
    // PulseActivity runs in a separate task, so the facade replies directly. After a reload the
    // result reaches the new page through flowResult and the durable pendingResults inbox.
    private static final class Page {
        final Map<String, CallbackContext> calls = new HashMap<>();
        final PulseFiles files;
        CallbackContext subscriber;

        Page(Context app) {
            files = new PulseFiles(app);
        }

        void call(PulseKit kit, Activity activity, String json, CallbackContext callback) {
            String id = callback.getCallbackId();
            calls.put(id, callback);
            kit.call(activity, json, reply -> {
                CallbackContext target = calls.remove(id);
                if (target == null) return;
                files.observe(json, reply);
                // An ok:false envelope is still a successful transport.
                target.success(reply);
            });
        }

        void emit(String json) {
            PluginResult event = new PluginResult(PluginResult.Status.OK, json);
            event.setKeepCallback(true);
            subscriber.sendPluginResult(event);
        }

        void unsubscribe(PulseKit kit, boolean releaseCallback) {
            if (listening != this) return;
            listening = null;
            kit.setEventListener(null); // PulseKit holds flowResult and live hostRequest events.
            if (releaseCallback) {
                subscriber.sendPluginResult(new PluginResult(PluginResult.Status.NO_RESULT));
            }
            subscriber = null;
        }
    }
}
