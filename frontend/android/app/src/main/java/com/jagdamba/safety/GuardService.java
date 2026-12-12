package com.jagdamba.safety;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * "Protection when the app is closed".
 *
 * Runs as a foreground service (Android shows a permanent notification, which is what keeps it alive):
 *  - The notification has an SOS button. SOS starts a 5-second countdown with a Cancel button
 *    (so a pocket press can be undone), then sends the alert to the Jagdamba server and shares
 *    live location every 15 seconds until "I'm safe" is pressed (max 24 hours).
 *  - Optional floating Jagdamba orb on top of other apps: tap = open Jagdamba, hold = SOS.
 *
 * The service is only ever started while the app is on screen (the user switches it on),
 * which is what Android requires for background location in a foreground service.
 */
public class GuardService extends Service {
    private static final String TAG = "JagdambaGuard";

    public static final String ACTION_START = "com.jagdamba.safety.GUARD_START";
    public static final String ACTION_STOP = "com.jagdamba.safety.GUARD_STOP";
    public static final String ACTION_SOS = "com.jagdamba.safety.GUARD_SOS";
    public static final String ACTION_CANCEL = "com.jagdamba.safety.GUARD_CANCEL";
    public static final String ACTION_SAFE = "com.jagdamba.safety.GUARD_SAFE";
    public static final String ACTION_ORB = "com.jagdamba.safety.GUARD_ORB";

    static final String PREFS = "jagdamba_guard";
    static final String CH_GUARD = "guard";
    static final String CH_SOS = "sos_alert";
    static final int NOTIF_ID = 4711;
    static final int COUNTDOWN_S = 5;
    static final long LIVE_EVERY_MS = 15_000;
    static final long LIVE_MAX_MS = 24L * 3600 * 1000;

    static volatile boolean running = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private HandlerThread locThread;
    private LocationManager lm;
    private Location best;
    private boolean locUpdates = false;

    // state: "guard" | "countdown" | "sending" | "active"
    private String state = "guard";
    private int countdownLeft = 0;
    private String sosId = null;
    private long sosStartedAt = 0;
    private String source = "notification";
    private boolean alertNext = false; // make the next notification update pop up / buzz

    private WindowManager wm;
    private TextView orb;

    // ---------------- lifecycle ----------------

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        SharedPreferences p = prefs(this);
        sosId = p.getString("sos_id", null);
        sosStartedAt = p.getLong("sos_started", 0);
        if (sosId != null && System.currentTimeMillis() - sosStartedAt < LIVE_MAX_MS) state = "active";
        else clearSos();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Always go to the foreground first (Android gives a service 5 seconds to do this)
        if (!goForeground()) { stopSelf(); return START_NOT_STICKY; }
        boolean wasRunning = running;
        running = true;
        if (!wasRunning) SosWidget.refreshAll(this);
        String action = intent != null ? intent.getAction() : null;
        if (action == null) action = ACTION_START;

        switch (action) {
            case ACTION_STOP:
                stopEverything();
                return START_NOT_STICKY;
            case ACTION_SOS:
                String src = intent != null ? intent.getStringExtra("source") : null;
                startCountdown(src != null ? src : "notification");
                break;
            case ACTION_CANCEL:
                cancelCountdown();
                break;
            case ACTION_SAFE:
                markSafe();
                break;
            case ACTION_ORB:
            case ACTION_START:
            default:
                // After Android restarts the service on its own, only continue if the user still wants it
                if (!prefs(this).getBoolean("enabled", false) && !"active".equals(state)) { stopEverything(); return START_NOT_STICKY; }
                break;
        }
        syncOrb();
        if ("active".equals(state)) { startLocation(); scheduleLive(); }
        refresh();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        SosWidget.refreshAll(this);
        main.removeCallbacksAndMessages(null);
        stopLocation();
        removeOrb();
        net.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private boolean goForeground() {
        try {
            int type = 0;
            if (Build.VERSION.SDK_INT >= 29 && hasLocation(this)) type = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
            ServiceCompat.startForeground(this, NOTIF_ID, buildNotification(), type);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Could not start foreground service", e);
            return false;
        }
    }

    private void stopEverything() {
        prefs(this).edit().putBoolean("enabled", false).apply();
        running = false;
        SosWidget.refreshAll(this);
        main.removeCallbacksAndMessages(null);
        stopLocation();
        removeOrb();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    // ---------------- SOS flow ----------------

    private void startCountdown(String src) {
        if (!"guard".equals(state)) return; // already counting down or active
        source = src;
        state = "countdown";
        alertNext = true;
        countdownLeft = COUNTDOWN_S;
        startLocation(); // get a fresh fix during the countdown
        vibrate(new long[]{0, 200, 100, 200});
        main.post(tick);
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!"countdown".equals(state)) return;
            if (countdownLeft <= 0) { sendSos(); return; }
            refresh();
            vibrate(new long[]{0, 60});
            countdownLeft--;
            main.postDelayed(this, 1000);
        }
    };

    private void cancelCountdown() {
        if (!"countdown".equals(state)) return;
        main.removeCallbacks(tick);
        state = "guard";
        stopLocation();
        vibrate(null);
    }

    private void sendSos() {
        state = "sending";
        refresh();
        final Location loc = best;
        final int battery = battery();
        final String src = source;
        net.execute(() -> {
            try {
                JSONObject body = new JSONObject();
                if (loc != null) {
                    body.put("lat", loc.getLatitude());
                    body.put("lng", loc.getLongitude());
                    if (loc.hasAccuracy()) body.put("accuracy", (double) loc.getAccuracy());
                }
                body.put("reason", "sos");
                body.put("channel", "sms");
                body.put("source", src);
                if (battery >= 0) body.put("battery", battery);
                JSONObject res = post("/sos", body);
                final String id = res.optString("id", null);
                main.post(() -> {
                    if (id == null) { failed(); return; }
                    sosId = id;
                    sosStartedAt = System.currentTimeMillis();
                    prefs(this).edit().putString("sos_id", id).putLong("sos_started", sosStartedAt)
                            .putString("track_url", res.optString("track_url", "")).apply();
                    state = "active";
                    alertNext = true;
                    vibrate(new long[]{0, 500});
                    scheduleLive();
                    refresh();
                    syncOrb();
                });
            } catch (Exception e) {
                Log.w(TAG, "SOS send failed", e);
                main.post(this::failed);
            }
        });
    }

    private void failed() {
        // No internet: say so loudly and point to the phone's own call/SMS options
        state = "guard";
        stopLocation();
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        Intent dial = new Intent(Intent.ACTION_DIAL, android.net.Uri.parse("tel:112"));
        PendingIntent pDial = PendingIntent.getActivity(this, 31, dial, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, CH_SOS)
                .setSmallIcon(R.drawable.ic_stat_jagdamba)
                .setContentTitle("SOS could not be sent")
                .setContentText("No internet. Open Jagdamba to send by SMS, or call 112.")
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(openApp(this, "sos", 32))
                .addAction(0, "Call 112", pDial)
                .setAutoCancel(true)
                .build();
        nm.notify(NOTIF_ID + 1, n);
        refresh();
    }

    private final Runnable live = new Runnable() {
        @Override
        public void run() {
            if (!"active".equals(state) || sosId == null) return;
            if (System.currentTimeMillis() - sosStartedAt > LIVE_MAX_MS) { finishSos(false); return; }
            final Location loc = best;
            final String id = sosId;
            final int battery = battery();
            if (loc != null) {
                net.execute(() -> {
                    try {
                        JSONObject body = new JSONObject();
                        body.put("lat", loc.getLatitude());
                        body.put("lng", loc.getLongitude());
                        if (loc.hasAccuracy()) body.put("accuracy", (double) loc.getAccuracy());
                        if (battery >= 0) body.put("battery", battery);
                        JSONObject res = post("/sos/" + id + "/location", body);
                        if (!res.optBoolean("live", true)) main.post(() -> finishSos(false));
                    } catch (Exception e) {
                        Log.w(TAG, "live location update failed (will retry)", e);
                    }
                });
            }
            main.postDelayed(this, LIVE_EVERY_MS);
        }
    };

    private void scheduleLive() {
        main.removeCallbacks(live);
        main.post(live);
    }

    private void markSafe() {
        if ("countdown".equals(state)) { cancelCountdown(); return; }
        if (!"active".equals(state)) return;
        finishSos(true);
    }

    private void finishSos(boolean tellServer) {
        final String id = sosId;
        main.removeCallbacks(live);
        clearSos();
        state = "guard";
        stopLocation();
        if (tellServer && id != null) {
            net.execute(() -> {
                try { post("/sos/" + id + "/end", new JSONObject()); } catch (Exception e) { Log.w(TAG, "end failed", e); }
            });
        }
        refresh();
        syncOrb();
    }

    private void clearSos() {
        sosId = null;
        sosStartedAt = 0;
        prefs(this).edit().remove("sos_id").remove("sos_started").remove("track_url").apply();
    }

    // ---------------- networking ----------------

    private JSONObject post(String path, JSONObject body) throws Exception {
        SharedPreferences p = prefs(this);
        String api = p.getString("api", null);
        String device = p.getString("device_id", null);
        if (api == null || device == null) throw new IllegalStateException("Guard not set up");
        HttpURLConnection c = (HttpURLConnection) new URL(api + path).openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(20_000);
            c.setReadTimeout(75_000); // the free server can take up to a minute to wake up
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("X-Device-Id", device);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = c.getOutputStream()) { os.write(bytes); }
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
            return sb.length() > 0 ? new JSONObject(sb.toString()) : new JSONObject();
        } finally {
            c.disconnect();
        }
    }

    // ---------------- location ----------------

    private final LocationListener listener = new LocationListener() {
        @Override public void onLocationChanged(Location l) { consider(l); }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
        @Override public void onProviderEnabled(String provider) { }
        @Override public void onProviderDisabled(String provider) { }
    };

    private void consider(Location l) {
        if (l == null) return;
        Location b = best;
        // Prefer newer fixes; among fixes less than 30 s apart, prefer the more accurate one
        if (b == null || l.getTime() - b.getTime() > 30_000
                || (Math.abs(l.getTime() - b.getTime()) <= 30_000 && l.getAccuracy() <= b.getAccuracy())) {
            best = l;
        }
    }

    @SuppressLint("MissingPermission")
    private void startLocation() {
        if (locUpdates || !hasLocation(this) || lm == null) return;
        try {
            for (String prov : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
                try { consider(lm.getLastKnownLocation(prov)); } catch (Exception ignored) { }
            }
            if (locThread == null) { locThread = new HandlerThread("guard-loc"); locThread.start(); }
            for (String prov : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
                try {
                    if (lm.isProviderEnabled(prov)) lm.requestLocationUpdates(prov, 5000, 5f, listener, locThread.getLooper());
                } catch (Exception ignored) { }
            }
            locUpdates = true;
        } catch (Exception e) {
            Log.w(TAG, "location start failed", e);
        }
    }

    private void stopLocation() {
        if (lm != null && locUpdates) {
            try { lm.removeUpdates(listener); } catch (Exception ignored) { }
        }
        locUpdates = false;
        if (locThread != null) { locThread.quitSafely(); locThread = null; }
    }

    // ---------------- notification ----------------

    static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel g = new NotificationChannel(CH_GUARD, "Protection status", NotificationManager.IMPORTANCE_LOW);
        g.setDescription("Keeps the SOS button in your notifications while protection is on");
        g.setShowBadge(false);
        nm.createNotificationChannel(g);
        NotificationChannel s = new NotificationChannel(CH_SOS, "SOS alerts", NotificationManager.IMPORTANCE_HIGH);
        s.setDescription("SOS countdown and SOS sent");
        s.enableVibration(true);
        nm.createNotificationChannel(s);
    }

    private void refresh() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(NOTIF_ID, buildNotification());
        } catch (Exception e) { Log.w(TAG, "notify failed", e); }
        updateOrb();
    }

    private Notification buildNotification() {
        boolean alarm = !"guard".equals(state);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, alarm ? CH_SOS : CH_GUARD)
                .setSmallIcon(R.drawable.ic_stat_jagdamba)
                .setOngoing(true)
                .setOnlyAlertOnce(!alertNext)
                .setShowWhen(false)
                .setColor(Color.parseColor(alarm ? "#DC2626" : "#56E6FF"))
                .setContentIntent(openApp(this, null, 20));
        alertNext = false;
        switch (state) {
            case "countdown":
                b.setContentTitle("Sending SOS in " + Math.max(countdownLeft, 1) + "…")
                        .setContentText("Tap Cancel if this was a mistake")
                        .setPriority(NotificationCompat.PRIORITY_MAX)
                        .setCategory(NotificationCompat.CATEGORY_ALARM)
                        .addAction(0, "Cancel", service(this, ACTION_CANCEL, 21));
                break;
            case "sending":
                b.setContentTitle("Sending SOS…")
                        .setContentText("Contacting the Jagdamba command centre")
                        .setPriority(NotificationCompat.PRIORITY_MAX)
                        .setCategory(NotificationCompat.CATEGORY_ALARM);
                break;
            case "active":
                b.setContentTitle("SOS sent · sharing live location")
                        .setContentText("Open Jagdamba to message your contacts. Tap I'm safe when you are.")
                        .setPriority(NotificationCompat.PRIORITY_HIGH)
                        .setCategory(NotificationCompat.CATEGORY_ALARM)
                        .setContentIntent(openApp(this, "sos-active", 22))
                        .addAction(0, "I'm safe", service(this, ACTION_SAFE, 23))
                        .addAction(0, "Open Jagdamba", openApp(this, "sos-active", 24));
                break;
            default:
                b.setContentTitle("Jagdamba protection is on")
                        .setContentText("Press SOS to alert help. You get 5 seconds to cancel.")
                        .setPriority(NotificationCompat.PRIORITY_LOW)
                        .addAction(0, "SOS", sosIntent(this, "notification", 25))
                        .addAction(0, "Open Jagdamba", openApp(this, null, 26));
        }
        return b.build();
    }

    static PendingIntent service(Context ctx, String action, int req) {
        Intent i = new Intent(ctx, GuardService.class).setAction(action);
        return PendingIntent.getService(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent sosIntent(Context ctx, String source, int req) {
        Intent i = new Intent(ctx, GuardService.class).setAction(ACTION_SOS).putExtra("source", source);
        return PendingIntent.getService(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent openApp(Context ctx, String launch, int req) {
        Intent i = new Intent(ctx, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (launch != null) i.putExtra(GuardPlugin.EXTRA_LAUNCH, launch);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    // ---------------- floating orb ----------------

    private void syncOrb() {
        boolean want = prefs(this).getBoolean("orb", false)
                && (Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this));
        if (want && orb == null) addOrb();
        else if (!want && orb != null) removeOrb();
        updateOrb();
    }

    @SuppressLint("ClickableViewAccessibility")
    private void addOrb() {
        try {
            wm = (WindowManager) getSystemService(WINDOW_SERVICE);
            int size = dp(56);
            orb = new TextView(this);
            orb.setGravity(Gravity.CENTER);
            orb.setTextColor(Color.WHITE);
            orb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            orb.setTypeface(orb.getTypeface(), android.graphics.Typeface.BOLD);
            orb.setContentDescription("Jagdamba. Tap to open, hold for SOS");
            orb.setElevation(dp(6));

            int type = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            final WindowManager.LayoutParams lp = new WindowManager.LayoutParams(size, size, type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            SharedPreferences p = prefs(this);
            lp.x = p.getInt("orb_x", getResources().getDisplayMetrics().widthPixels - size - dp(8));
            lp.y = p.getInt("orb_y", getResources().getDisplayMetrics().heightPixels / 3);

            final int slop = dp(8);
            orb.setOnTouchListener(new View.OnTouchListener() {
                float downX, downY; int startX, startY; boolean moved, held;
                final Runnable hold = () -> {
                    held = true;
                    if ("active".equals(state)) return;
                    if ("countdown".equals(state)) return;
                    startCountdown("orb");
                    refresh();
                };

                @Override
                public boolean onTouch(View v, MotionEvent e) {
                    switch (e.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            downX = e.getRawX(); downY = e.getRawY();
                            startX = lp.x; startY = lp.y; moved = false; held = false;
                            main.postDelayed(hold, 1200);
                            return true;
                        case MotionEvent.ACTION_MOVE:
                            float dx = e.getRawX() - downX, dy = e.getRawY() - downY;
                            if (!moved && (Math.abs(dx) > slop || Math.abs(dy) > slop)) { moved = true; main.removeCallbacks(hold); }
                            if (moved) {
                                lp.x = startX + (int) dx; lp.y = startY + (int) dy;
                                try { wm.updateViewLayout(orb, lp); } catch (Exception ignored) { }
                            }
                            return true;
                        case MotionEvent.ACTION_UP:
                            main.removeCallbacks(hold);
                            if (moved) {
                                prefs(GuardService.this).edit().putInt("orb_x", lp.x).putInt("orb_y", lp.y).apply();
                            } else if (!held) {
                                if ("countdown".equals(state)) { cancelCountdown(); refresh(); }
                                else {
                                    openAppNow("active".equals(state) ? "sos-active" : null);
                                }
                            }
                            return true;
                        case MotionEvent.ACTION_CANCEL:
                            main.removeCallbacks(hold);
                            return true;
                    }
                    return false;
                }
            });
            wm.addView(orb, lp);
        } catch (Exception e) {
            Log.w(TAG, "orb failed", e);
            orb = null;
        }
    }

    private void updateOrb() {
        if (orb == null) return;
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        String text;
        switch (state) {
            case "countdown": bg.setColor(Color.parseColor("#DC2626")); text = Math.max(countdownLeft, 1) + "\nCANCEL"; break;
            case "sending": bg.setColor(Color.parseColor("#DC2626")); text = "SOS…"; break;
            case "active": bg.setColor(Color.parseColor("#DC2626")); text = "SOS\nLIVE"; break;
            default:
                bg.setColors(new int[]{Color.parseColor("#FF9933"), Color.parseColor("#E5603C")});
                bg.setGradientType(GradientDrawable.RADIAL_GRADIENT);
                bg.setGradientRadius(dp(40));
                text = "जय";
        }
        bg.setStroke(dp(2), Color.argb(200, 255, 255, 255));
        orb.setBackground(bg);
        orb.setText(text);
        orb.setTextSize(TypedValue.COMPLEX_UNIT_SP, "guard".equals(state) ? 16 : 10);
    }

    private void removeOrb() {
        if (orb != null && wm != null) {
            try { wm.removeView(orb); } catch (Exception ignored) { }
        }
        orb = null;
    }

    // Allowed from the background because the user granted "display over other apps"
    private void openAppNow(String launch) {
        try {
            Intent i = new Intent(this, MainActivity.class)
                    .setAction(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            if (launch != null) i.putExtra(GuardPlugin.EXTRA_LAUNCH, launch);
            startActivity(i);
        } catch (Exception e) { Log.w(TAG, "open app failed", e); }
    }

    // ---------------- helpers ----------------

    static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    static boolean hasLocation(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private int battery() {
        try {
            BatteryManager bm = (BatteryManager) getSystemService(BATTERY_SERVICE);
            int v = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            return v > 0 && v <= 100 ? v : -1;
        } catch (Exception e) { return -1; }
    }

    private void vibrate(long[] pattern) {
        try {
            Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (v == null) return;
            if (pattern == null) { v.cancel(); return; }
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(pattern, -1));
            else v.vibrate(pattern, -1);
        } catch (Exception ignored) { }
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
