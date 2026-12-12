package com.jagdamba.safety;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.widget.RemoteViews;

/**
 * Home-screen SOS button.
 * Protection on  -> SOS countdown straight from the home screen (5 s to cancel in the notification).
 * Protection off -> opens Jagdamba straight into its SOS countdown.
 */
public class SosWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) mgr.updateAppWidget(id, views(ctx));
    }

    static RemoteViews views(Context ctx) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_sos);
        PendingIntent pi;
        if (GuardService.running) {
            Intent i = new Intent(ctx, GuardService.class).setAction(GuardService.ACTION_SOS).putExtra("source", "widget");
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            pi = Build.VERSION.SDK_INT >= 26
                    ? PendingIntent.getForegroundService(ctx, 40, i, flags)
                    : PendingIntent.getService(ctx, 40, i, flags);
            v.setTextViewText(R.id.widget_label, "Tap for SOS");
        } else {
            pi = GuardService.openApp(ctx, "sos", 41);
            v.setTextViewText(R.id.widget_label, "Jagdamba");
        }
        v.setOnClickPendingIntent(R.id.widget_root, pi);
        return v;
    }

    static void refreshAll(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, SosWidget.class));
            if (ids != null && ids.length > 0) for (int id : ids) mgr.updateAppWidget(id, views(ctx));
        } catch (Exception ignored) { }
    }

    static boolean requestPin(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return false;
        try {
            AppWidgetManager mgr = ctx.getSystemService(AppWidgetManager.class);
            if (mgr == null || !mgr.isRequestPinAppWidgetSupported()) return false;
            return mgr.requestPinAppWidget(new ComponentName(ctx, SosWidget.class), null, null);
        } catch (Exception e) { return false; }
    }
}
