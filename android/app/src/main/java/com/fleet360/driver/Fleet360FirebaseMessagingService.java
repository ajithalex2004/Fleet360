package com.fleet360.driver;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Native Firebase Cloud Messaging (FCM) service for both Fleet360-Driver.apk
 * and Fleet360-Technician.apk.
 *
 * Delivers instant heads-up notifications even when Android Doze mode sleeps
 * background polling, and routes taps directly to the deep-link path inside
 * MainActivity's WebView.
 *
 * Safe when google-services.json is not bundled yet: `fetchAndCacheToken`
 * checks `FirebaseApp.getApps(context)` before touching FirebaseMessaging.
 */
public class Fleet360FirebaseMessagingService extends FirebaseMessagingService {
    private static final String TAG = "Fleet360FCM";
    public static final String KEY_FCM_TOKEN = "fcm_device_token";
    public static final String EXTRA_DEEP_LINK_URL = "fleet360_deep_link_url";

    public interface TokenCallback {
        void onToken(String token);
    }

    public static String getCachedToken(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(
                Fleet360DispatchService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String token = prefs.getString(KEY_FCM_TOKEN, "");
            return token != null ? token.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    public static void cacheToken(Context context, String token) {
        if (token == null || token.trim().isEmpty()) return;
        try {
            SharedPreferences prefs = context.getSharedPreferences(
                Fleet360DispatchService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs.edit().putString(KEY_FCM_TOKEN, token.trim()).apply();
        } catch (Exception ignored) {
        }
    }

    /** Safely fetch the current FCM token when Firebase is initialized (google-services.json present). */
    public static void fetchAndCacheToken(Context context, TokenCallback callback) {
        try {
            if (FirebaseApp.getApps(context).isEmpty()) {
                Log.i(TAG, "Firebase not configured (no google-services.json); native FCM inactive.");
                return;
            }
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (!task.isSuccessful()) {
                    Log.w(TAG, "Fetching FCM registration token failed", task.getException());
                    return;
                }
                String token = task.getResult();
                if (token != null && !token.trim().isEmpty()) {
                    cacheToken(context, token);
                    syncTokenToServerInBackground(context, token.trim());
                    if (callback != null) {
                        callback.onToken(token.trim());
                    }
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "FCM token initialization skipped: " + t.getMessage());
        }
    }

    /** Background registration of a refreshed FCM token when an authenticated session is stored. */
    private static void syncTokenToServerInBackground(Context context, String fcmToken) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(
                Fleet360DispatchService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String sessionToken = prefs.getString(Fleet360DispatchService.KEY_SESSION_TOKEN, "");
            String apiHost = prefs.getString(
                Fleet360DispatchService.KEY_API_HOST,
                Fleet360DispatchService.DEFAULT_API_HOST
            );
            String appMode = prefs.getString(Fleet360DispatchService.KEY_APP_MODE, "driver");
            if (sessionToken == null || sessionToken.trim().isEmpty() || apiHost == null || apiHost.trim().isEmpty()) {
                return;
            }
            final String endpoint = apiHost.replaceAll("/+$", "") + "/api/push/devices";
            final String surface = "technician".equalsIgnoreCase(appMode) ? "TECHNICIAN_APK" : "DRIVER_APK";
            final String label = "technician".equalsIgnoreCase(appMode)
                ? "Technician Android APK"
                : "Driver Android APK";
            final String authBearer = sessionToken.trim();

            Executors.newSingleThreadExecutor().execute(() -> {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(endpoint);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setConnectTimeout(10_000);
                    conn.setReadTimeout(10_000);
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json");
                    conn.setRequestProperty("Authorization", "Bearer " + authBearer);

                    JSONObject body = new JSONObject();
                    body.put("channel", "FCM");
                    body.put("platform", "ANDROID");
                    body.put("appSurface", surface);
                    body.put("token", fcmToken);
                    body.put("deviceLabel", label);

                    byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(bytes);
                        os.flush();
                    }
                    int code = conn.getResponseCode();
                    Log.i(TAG, "Background FCM device sync HTTP " + code);
                } catch (Exception e) {
                    Log.w(TAG, "Background FCM sync failed: " + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        cacheToken(getApplicationContext(), token);
        syncTokenToServerInBackground(getApplicationContext(), token);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        super.onMessageReceived(message);
        Map<String, String> data = message.getData();
        String title = null;
        String body = null;
        if (message.getNotification() != null) {
            title = message.getNotification().getTitle();
            body = message.getNotification().getBody();
        }
        if ((title == null || title.trim().isEmpty()) && data.containsKey("title")) {
            title = data.get("title");
        }
        if ((body == null || body.trim().isEmpty()) && data.containsKey("body")) {
            body = data.get("body");
        }
        if (title == null || title.trim().isEmpty()) {
            title = "Fleet360 Alert";
        }
        if (body == null) {
            body = "";
        }

        String deepLinkUrl = data.get("url");
        String tag = data.get("tag");
        showHeadsUpNotification(title, body, deepLinkUrl, tag);
    }

    private void showHeadsUpNotification(String title, String body, String deepLinkUrl, String tag) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            String channelId = Fleet360DispatchService.ALERT_CHANNEL_ID;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
                NotificationChannel ch = new NotificationChannel(
                    channelId,
                    Fleet360DispatchService.ALERT_CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                );
                ch.enableVibration(true);
                ch.setVibrationPattern(new long[]{0, 350, 150, 350});
                ch.setSound(soundUri, attrs);
                nm.createNotificationChannel(ch);
            }

            Intent intent = new Intent(this, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (deepLinkUrl != null && deepLinkUrl.startsWith("/")) {
                intent.putExtra(EXTRA_DEEP_LINK_URL, deepLinkUrl);
            }

            int notificationId = (tag != null && !tag.isEmpty())
                ? tag.hashCode()
                : (int) (System.currentTimeMillis() & 0x7FFFFFFF);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(this, notificationId, intent, flags);

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, channelId)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setSound(soundUri)
                .setVibrate(new long[]{0, 350, 150, 350})
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);

            nm.notify(notificationId, builder.build());
        } catch (Exception e) {
            Log.e(TAG, "Failed to render FCM notification", e);
        }
    }
}
