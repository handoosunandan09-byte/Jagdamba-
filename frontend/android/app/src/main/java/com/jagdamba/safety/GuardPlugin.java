package com.jagdamba.safety;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** JavaScript side: src/lib/nativeGuard.js */
@CapacitorPlugin(
        name = "JagdambaGuard",
        permissions = {@Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})}
)
public class GuardPlugin extends Plugin {
    static final String EXTRA_LAUNCH = "jagdamba_launch";
    private String pendingLaunch = null;

    @Override
    public void load() {
        if (getActivity() != null) pendingLaunch = takeLaunch(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String l = takeLaunch(intent);
        if (l != null) {
            JSObject d = new JSObject();
            d.put("action", l);
            notifyListeners("launch", d, true);
        }
    }

    private static String takeLaunch(Intent i) {
        if (i == null) return null;
        String l = i.getStringExtra(EXTRA_LAUNCH);
        if (l != null) i.removeExtra(EXTRA_LAUNCH);
        return l;
    }

    private Context ctx() { return getContext(); }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = ctx();
        SharedPreferences p = GuardService.prefs(c);
        JSObject r = new JSObject();
        r.put("available", true);
        r.put("running", GuardService.running);
        r.put("enabled", p.getBoolean("enabled", false));
        r.put("orb", p.getBoolean("orb", false));
        r.put("canDrawOverlays", Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c));
        r.put("notificationsAllowed", NotificationManagerCompat.from(c).areNotificationsEnabled());
        r.put("locationAllowed", GuardService.hasLocation(c));
        String sos = p.getString("sos_id", null);
        r.put("sosActive", sos != null);
        if (sos != null) {
            r.put("sosId", sos);
            r.put("sosStartedAt", p.getLong("sos_started", 0));
            r.put("trackUrl", p.getString("track_url", ""));
        }
        if (pendingLaunch != null) { r.put("launch", pendingLaunch); pendingLaunch = null; }
        call.resolve(r);
    }

    /** Saves where to send SOS (server address + this phone's id), so it works while the app is closed. */
    @PluginMethod
    public void configure(PluginCall call) {
        String api = call.getString("api");
        String device = call.getString("deviceId");
        if (api == null || device == null) { call.reject("api and deviceId are required"); return; }
        GuardService.prefs(ctx()).edit().putString("api", api).putString("device_id", device).apply();
        SosWidget.refreshAll(ctx());
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (!GuardService.hasLocation(ctx())) { call.reject("Allow location for Jagdamba first", "location"); return; }
        if (GuardService.prefs(ctx()).getString("device_id", null) == null) { call.reject("Not configured", "config"); return; }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotificationPermission");
            return;
        }
        doStart(call);
    }

    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            call.reject("Allow notifications so the SOS button can stay in your notification bar", "notifications");
            return;
        }
        doStart(call);
    }

    private void doStart(PluginCall call) {
        Context c = ctx();
        GuardService.prefs(c).edit().putBoolean("enabled", true).apply();
        try {
            ContextCompat.startForegroundService(c, new Intent(c, GuardService.class).setAction(GuardService.ACTION_START));
        } catch (Exception e) {
            call.reject("Could not start protection: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context c = ctx();
        GuardService.prefs(c).edit().putBoolean("enabled", false).apply();
        if (GuardService.running) {
            try { c.startService(new Intent(c, GuardService.class).setAction(GuardService.ACTION_STOP)); }
            catch (Exception e) { c.stopService(new Intent(c, GuardService.class)); }
        }
        call.resolve();
    }

    /** Ends a live-location SOS that was started from the notification, orb or widget. */
    @PluginMethod
    public void safe(PluginCall call) {
        Context c = ctx();
        if (GuardService.running) {
            try { c.startService(new Intent(c, GuardService.class).setAction(GuardService.ACTION_SAFE)); }
            catch (Exception e) { call.reject(e.getMessage()); return; }
        } else {
            GuardService.prefs(c).edit().remove("sos_id").remove("sos_started").remove("track_url").apply();
        }
        call.resolve();
    }

    @PluginMethod
    public void setOrb(PluginCall call) {
        Context c = ctx();
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        GuardService.prefs(c).edit().putBoolean("orb", on).apply();
        if (GuardService.running) {
            try { c.startService(new Intent(c, GuardService.class).setAction(GuardService.ACTION_ORB)); }
            catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx().startActivity(i);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx().startActivity(i);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** Asks the launcher to place the SOS widget (Android 8+, supported launchers only). */
    @PluginMethod
    public void pinWidget(PluginCall call) {
        call.resolve(new JSObject().put("requested", SosWidget.requestPin(ctx())));
    }
}
