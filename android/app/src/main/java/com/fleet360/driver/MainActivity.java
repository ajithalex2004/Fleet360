package com.fleet360.driver;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.json.JSONObject;

/**
 * MainActivity for the Fleet360 Driver app.
 *
 * Includes:
 * 1. Full HTTP disk cache wipe on cold start so WebView always loads fresh assets.
 * 2. High-importance Android NotificationChannel ("fleet360_dispatch_alerts_v2")
 *    + runtime POST_NOTIFICATIONS permission grant for Android 13+ (API 33+).
 * 3. Native @JavascriptInterface ("Fleet360Android") + automatic WebView localStorage
 *    session sync into SharedPreferences to power Fleet360DispatchService
 *    24/7 in the background (even when minimized, locked, or swiped closed).
 */
public class MainActivity extends BridgeActivity {
    private static final String CHANNEL_ID = Fleet360DispatchService.ALERT_CHANNEL_ID;
    private static final String CHANNEL_NAME = Fleet360DispatchService.ALERT_CHANNEL_NAME;
    private static final int REQ_POST_NOTIFICATIONS = 4360;
    private static final int REQ_CAMERA = 4361;
    private volatile boolean rfidScanActive = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        createDispatchNotificationChannel();
        requestNotificationPermissionIfNeeded();
        startDispatchServiceIfAuthenticated();
        Fleet360FirebaseMessagingService.fetchAndCacheToken(this, this::emitFcmTokenToWebView);

        Bridge b = getBridge();
        if (b == null) {
            return;
        }
        WebView webView = b.getWebView();
        if (webView == null) {
            return;
        }
        webView.clearCache(true);
        webView.clearHistory();
        webView.clearFormData();
        webView.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new Fleet360NotificationBridge(this), "Fleet360Android");
        handleNotificationDeepLinkIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNotificationDeepLinkIntent(intent);
    }

    private void handleNotificationDeepLinkIntent(Intent intent) {
        if (intent == null) return;
        String deepLink = intent.getStringExtra(Fleet360FirebaseMessagingService.EXTRA_DEEP_LINK_URL);
        if (deepLink == null || !deepLink.startsWith("/")) return;
        intent.removeExtra(Fleet360FirebaseMessagingService.EXTRA_DEEP_LINK_URL);
        final String safePath = deepLink.replace("'", "").replace("\"", "").replace("\n", "").replace("\r", "");
        runOnUiThread(() -> {
            try {
                Bridge b = getBridge();
                if (b != null && b.getWebView() != null) {
                    String js = "if (window.location && window.location.pathname !== '" + safePath + "') { window.location.href = '" + safePath + "'; }";
                    b.getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void emitFcmTokenToWebView(String token) {
        if (token == null || token.trim().isEmpty()) return;
        final String escaped = token.trim().replace("\\", "\\\\").replace("'", "\\'");
        runOnUiThread(() -> {
            try {
                Bridge b = getBridge();
                if (b != null && b.getWebView() != null) {
                    String js = "window.dispatchEvent(new CustomEvent('fleet360:fcm-token',{detail:{token:'" + escaped + "',platform:'ANDROID'}}));";
                    b.getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        syncWebViewTokenToNativeService();
    }

    @Override
    public void onPause() {
        disableRfidReaderMode();
        syncWebViewTokenToNativeService();
        super.onPause();
        // Keep WebView JS timers running when the driver switches to Google Maps
        // or locks the screen so new job assignment notifications fire immediately.
        Bridge b = getBridge();
        if (b != null && b.getWebView() != null) {
            b.getWebView().onResume();
            b.getWebView().resumeTimers();
        }
    }

    @Override
    public void onStop() {
        super.onStop();
        // Prevent Capacitor's BridgeActivity.onStop() from freezing WebView network/timers
        // when the app is minimized to the background.
        Bridge b = getBridge();
        if (b != null && b.getWebView() != null) {
            b.getWebView().onResume();
            b.getWebView().resumeTimers();
        }
        startDispatchServiceIfAuthenticated();
    }

    private String extractSessionCookie(String apiHost) {
        try {
            String host = (apiHost != null && !apiHost.trim().isEmpty())
                ? apiHost.trim()
                : Fleet360DispatchService.DEFAULT_API_HOST;
            String cookieHeader = CookieManager.getInstance().getCookie(host);
            if (cookieHeader == null || cookieHeader.trim().isEmpty()) {
                return "";
            }
            String fallbackDriver = "";
            for (String part : cookieHeader.split(";")) {
                String trimmed = part.trim();
                int eq = trimmed.indexOf('=');
                if (eq <= 0) continue;
                String name = trimmed.substring(0, eq).trim();
                String val = trimmed.substring(eq + 1).trim();
                if ("xl-session".equals(name) && !val.isEmpty()) {
                    return val;
                }
                if ("xl-driver-session".equals(name) && !val.isEmpty()) {
                    fallbackDriver = val;
                }
            }
            return fallbackDriver;
        } catch (Exception ignored) {
            return "";
        }
    }

    private void syncWebViewTokenToNativeService() {
        try {
            Bridge b = getBridge();
            if (b == null || b.getWebView() == null) return;
            String script = "(function(){"
                + "try {"
                + "  return JSON.stringify({"
                + "    token: localStorage.getItem('fleet360_session_token') || '',"
                + "    apiHost: localStorage.getItem('fleet360_api_host') || (window.location.origin && window.location.origin.indexOf('http') === 0 ? window.location.origin : ''),"
                + "    driverName: localStorage.getItem('fleet360_driver_name') || '',"
                + "    appMode: localStorage.getItem('fleet360_app_mode') || '',"
                + "    techId: localStorage.getItem('fleet360_tech_id') || '',"
                + "    pathname: window.location.pathname || ''"
                + "  });"
                + "} catch(e) { return ''; }"
                + "})()";
            b.getWebView().evaluateJavascript(script, value -> {
                try {
                    if (value == null || value.isEmpty() || "null".equals(value) || "\"\"".equals(value)) {
                        return;
                    }
                    String unquoted = value;
                    if (unquoted.startsWith("\"") && unquoted.endsWith("\"")) {
                        unquoted = unquoted.substring(1, unquoted.length() - 1)
                            .replace("\\\"", "\"")
                            .replace("\\\\", "\\");
                    }
                    if (!unquoted.startsWith("{")) return;
                    JSONObject obj = new JSONObject(unquoted);
                    String apiHost = obj.optString("apiHost", "").trim();
                    if (apiHost.isEmpty() || apiHost.contains("localhost")) {
                        apiHost = Fleet360DispatchService.DEFAULT_API_HOST;
                    }
                    String token = obj.optString("token", "").trim();
                    if (token.isEmpty()) {
                        token = extractSessionCookie(apiHost);
                    }
                    String driverName = obj.optString("driverName", "").trim();
                    String appMode = obj.optString("appMode", "").trim();
                    String techId = obj.optString("techId", "").trim();
                    String pathname = obj.optString("pathname", "").trim();

                    boolean isTechPkg = getPackageName().toLowerCase(Locale.US).contains("technician");
                    if (isTechPkg || pathname.startsWith("/technician-app") || "technician".equalsIgnoreCase(appMode)) {
                        appMode = Fleet360DispatchService.APP_MODE_TECHNICIAN;
                    }
                    if (!token.isEmpty()) {
                        saveAuthAndStartService(token, apiHost, driverName, appMode, techId);
                    }
                } catch (Exception ignored) {
                }
            });
        } catch (Exception ignored) {
        }
    }

    private void saveAuthAndStartService(String token, String apiHost, String driverName) {
        String defaultMode = getPackageName().toLowerCase(Locale.US).contains("technician")
            ? Fleet360DispatchService.APP_MODE_TECHNICIAN
            : "";
        saveAuthAndStartService(token, apiHost, driverName, defaultMode, "");
    }

    private void saveAuthAndStartService(
        String token,
        String apiHost,
        String driverName,
        String appMode,
        String technicianId
    ) {
        try {
            String effectiveHost = (apiHost != null && !apiHost.trim().isEmpty() && !apiHost.contains("localhost"))
                ? apiHost.trim()
                : Fleet360DispatchService.DEFAULT_API_HOST;
            String effectiveToken = (token != null && !token.trim().isEmpty())
                ? token.trim()
                : extractSessionCookie(effectiveHost);
            if (effectiveToken.isEmpty()) {
                return;
            }
            SharedPreferences prefs = getSharedPreferences(Fleet360DispatchService.PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            editor.putString(Fleet360DispatchService.KEY_SESSION_TOKEN, effectiveToken);
            editor.putString(Fleet360DispatchService.KEY_API_HOST, effectiveHost);
            if (driverName != null && !driverName.trim().isEmpty()) {
                editor.putString(Fleet360DispatchService.KEY_DRIVER_NAME, driverName.trim());
            }
            if (appMode != null && !appMode.trim().isEmpty()) {
                editor.putString(Fleet360DispatchService.KEY_APP_MODE, appMode.trim().toLowerCase(Locale.US));
            }
            if (technicianId != null && !technicianId.trim().isEmpty()) {
                editor.putString(Fleet360DispatchService.KEY_TECHNICIAN_ID, technicianId.trim());
            }
            editor.apply();

            startDispatchServiceIfAuthenticated();
        } catch (Exception ignored) {
        }
    }

    private void startDispatchServiceIfAuthenticated() {
        try {
            SharedPreferences prefs = getSharedPreferences(Fleet360DispatchService.PREFS_NAME, Context.MODE_PRIVATE);
            String token = prefs.getString(Fleet360DispatchService.KEY_SESSION_TOKEN, null);
            if (token != null && !token.trim().isEmpty()) {
                Intent serviceIntent = new Intent(this, Fleet360DispatchService.class);
                ContextCompat.startForegroundService(this, serviceIntent);
            }
        } catch (Exception ignored) {
        }
    }

    private void createDispatchNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes audioAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();

            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Immediate alerts when a new container job is assigned or Port Operations sends a message");
            channel.enableLights(true);
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[]{0, 350, 150, 350});
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            if (soundUri != null) {
                channel.setSound(soundUri, audioAttrs);
            }
            nm.createNotificationChannel(channel);
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        List<String> permsToRequest = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                permsToRequest.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            permsToRequest.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            permsToRequest.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (!permsToRequest.isEmpty()) {
            ActivityCompat.requestPermissions(
                this,
                permsToRequest.toArray(new String[0]),
                REQ_POST_NOTIFICATIONS
            );
        }
    }

    private void requestCameraPermissionIfNeeded() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                this,
                new String[]{Manifest.permission.CAMERA},
                REQ_CAMERA
            );
        }
    }

    private String enableRfidReaderMode() {
        try {
            NfcAdapter adapter = NfcAdapter.getDefaultAdapter(this);
            if (adapter == null) {
                return "{\"ok\":false,\"status\":\"NO_NFC_HARDWARE\"}";
            }
            if (!adapter.isEnabled()) {
                return "{\"ok\":false,\"status\":\"NFC_DISABLED\"}";
            }
            int flags = NfcAdapter.FLAG_READER_NFC_A
                | NfcAdapter.FLAG_READER_NFC_B
                | NfcAdapter.FLAG_READER_NFC_F
                | NfcAdapter.FLAG_READER_NFC_V
                | NfcAdapter.FLAG_READER_NFC_BARCODE;
            rfidScanActive = true;
            runOnUiThread(() -> {
                try {
                    adapter.enableReaderMode(this, this::handleRfidTagDiscovered, flags, null);
                } catch (Exception ignored) {
                    rfidScanActive = false;
                }
            });
            return "{\"ok\":true,\"status\":\"SCANNING\"}";
        } catch (Exception e) {
            rfidScanActive = false;
            return "{\"ok\":false,\"status\":\"ERROR\"}";
        }
    }

    private void disableRfidReaderMode() {
        rfidScanActive = false;
        try {
            NfcAdapter adapter = NfcAdapter.getDefaultAdapter(this);
            if (adapter != null) {
                runOnUiThread(() -> {
                    try {
                        adapter.disableReaderMode(this);
                    } catch (Exception ignored) {
                    }
                });
            }
        } catch (Exception ignored) {
        }
    }

    private void handleRfidTagDiscovered(Tag tag) {
        if (tag == null) return;
        String uidHex = bytesToHex(tag.getId());
        String ndefText = extractNdefText(tag);
        String tagId = (ndefText != null && !ndefText.isEmpty()) ? ndefText : uidHex;
        String[] techList = tag.getTechList();
        String tech = (techList != null && techList.length > 0) ? techList[0] : "NFC_RFID";

        disableRfidReaderMode();
        vibrateBrief();

        try {
            JSONObject payload = new JSONObject();
            payload.put("tagId", tagId);
            payload.put("uid", uidHex);
            payload.put("ndef", ndefText != null ? ndefText : "");
            payload.put("tech", tech);
            payload.put("source", "RFID_NFC");
            String js = "window.dispatchEvent(new CustomEvent('fleet360:rfid-scan', { detail: "
                + payload.toString() + " }));";
            runOnUiThread(() -> {
                Bridge b = getBridge();
                if (b != null && b.getWebView() != null) {
                    b.getWebView().evaluateJavascript(js, null);
                }
            });
        } catch (Exception ignored) {
        }
    }

    private static String bytesToHex(byte[] bytes) {
        if (bytes == null || bytes.length == 0) return "";
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02X", b & 0xFF));
        }
        return sb.toString();
    }

    private static String extractNdefText(Tag tag) {
        Ndef ndef = null;
        try {
            ndef = Ndef.get(tag);
            if (ndef == null) return null;
            ndef.connect();
            NdefMessage msg = ndef.getNdefMessage();
            if (msg == null) return null;
            for (NdefRecord record : msg.getRecords()) {
                if (record == null) continue;
                short tnf = record.getTnf();
                byte[] type = record.getType();
                byte[] payload = record.getPayload();
                if (payload == null || payload.length == 0) continue;

                // Well-known Text Record (RTD_TEXT)
                if (tnf == NdefRecord.TNF_WELL_KNOWN && Arrays.equals(type, NdefRecord.RTD_TEXT)) {
                    int langLen = payload[0] & 0x3F;
                    if (payload.length > 1 + langLen) {
                        boolean isUtf16 = (payload[0] & 0x80) != 0;
                        String decoded = new String(
                            payload,
                            1 + langLen,
                            payload.length - 1 - langLen,
                            isUtf16 ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8
                        ).trim();
                        if (!decoded.isEmpty()) return decoded;
                    }
                }
                // URI Record
                Uri uri = record.toUri();
                if (uri != null && !uri.toString().trim().isEmpty()) {
                    return uri.toString().trim();
                }
                // Fallback printable UTF-8 payload
                String raw = new String(payload, StandardCharsets.UTF_8).replaceAll("[\\p{Cntrl}]", "").trim();
                if (!raw.isEmpty()) return raw;
            }
        } catch (Exception ignored) {
        } finally {
            if (ndef != null) {
                try {
                    ndef.close();
                } catch (Exception ignored) {
                }
            }
        }
        return null;
    }

    private void vibrateBrief() {
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(80, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                v.vibrate(80);
            }
        } catch (Exception ignored) {
        }
    }

    // ── Native Android Hardware BiometricPrompt + AndroidKeyStore ECDSA P-256 ──

    private boolean isStrongBiometricAvailable() {
        try {
            BiometricManager bm = BiometricManager.from(this);
            return bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isAnyBiometricAvailable() {
        try {
            BiometricManager bm = BiometricManager.from(this);
            int res = bm.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG
                    | BiometricManager.Authenticators.BIOMETRIC_WEAK
            );
            return res == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void emitBiometricResult(JSONObject detail) {
        final String json = detail.toString();
        runOnUiThread(() -> {
            try {
                Bridge b = getBridge();
                if (b != null && b.getWebView() != null) {
                    String js = "window.dispatchEvent(new CustomEvent('fleet360:biometric-result',{detail:"
                        + json + "}));";
                    b.getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void emitBiometricError(String action, boolean cancelled, String code, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", false);
            obj.put("action", action);
            obj.put("cancelled", cancelled);
            if (code != null) obj.put("code", code);
            obj.put("error", message != null ? message : "Biometric authentication failed");
            emitBiometricResult(obj);
        } catch (Exception ignored) {
        }
    }

    private void deleteKeystoreAliasQuietly(String keyId) {
        if (keyId == null || keyId.trim().isEmpty()) return;
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(keyId)) {
                ks.deleteEntry(keyId);
            }
        } catch (Exception ignored) {
        }
    }

    private String friendlyAndroidDeviceName() {
        String mfr = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "Android";
        if (!mfr.isEmpty() && !model.toLowerCase(Locale.US).startsWith(mfr.toLowerCase(Locale.US))) {
            return (mfr.substring(0, 1).toUpperCase(Locale.US) + mfr.substring(1) + " " + model).trim();
        }
        return model;
    }

    private void runNativeBiometricEnroll(String challenge, String userLabel) {
        if (challenge == null || challenge.trim().isEmpty()) {
            emitBiometricError("enroll", false, "INVALID_CHALLENGE", "Missing server enrollment challenge.");
            return;
        }
        if (!isAnyBiometricAvailable()) {
            emitBiometricError("enroll", false, "UNAVAILABLE", "No fingerprint or face unlock is enrolled on this device.");
            return;
        }

        final boolean useStrongCrypto = isStrongBiometricAvailable();
        final String keyId = "f360_bio_" + UUID.randomUUID().toString().replace("-", "");

        runOnUiThread(() -> {
            try {
                KeyPairGenerator kpg = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_EC,
                    "AndroidKeyStore"
                );
                KeyGenParameterSpec.Builder specBuilder = new KeyGenParameterSpec.Builder(
                    keyId,
                    KeyProperties.PURPOSE_SIGN
                )
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256);

                if (useStrongCrypto) {
                    specBuilder.setUserAuthenticationRequired(true);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        specBuilder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
                    } else {
                        specBuilder.setUserAuthenticationValidityDurationSeconds(-1);
                    }
                }

                kpg.initialize(specBuilder.build());
                KeyPair kp = kpg.generateKeyPair();
                final String publicKeySpkiBase64 = Base64.encodeToString(
                    kp.getPublic().getEncoded(),
                    Base64.NO_WRAP
                );
                final PrivateKey privateKey = kp.getPrivate();

                BiometricPrompt prompt = new BiometricPrompt(
                    MainActivity.this,
                    ContextCompat.getMainExecutor(MainActivity.this),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            try {
                                Signature sig;
                                if (useStrongCrypto && result.getCryptoObject() != null && result.getCryptoObject().getSignature() != null) {
                                    sig = result.getCryptoObject().getSignature();
                                } else {
                                    sig = Signature.getInstance("SHA256withECDSA");
                                    sig.initSign(privateKey);
                                }
                                sig.update(challenge.getBytes(StandardCharsets.UTF_8));
                                byte[] signedBytes = sig.sign();
                                String sigB64 = Base64.encodeToString(signedBytes, Base64.NO_WRAP);

                                JSONObject out = new JSONObject();
                                out.put("ok", true);
                                out.put("action", "enroll");
                                out.put("keyId", keyId);
                                out.put("publicKeySpkiBase64", publicKeySpkiBase64);
                                out.put("signatureBase64", sigB64);
                                out.put("deviceName", friendlyAndroidDeviceName());
                                emitBiometricResult(out);
                            } catch (Exception e) {
                                deleteKeystoreAliasQuietly(keyId);
                                emitBiometricError("enroll", false, "SIGN_FAILED", "Could not sign enrollment challenge.");
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            deleteKeystoreAliasQuietly(keyId);
                            boolean cancelled = errorCode == BiometricPrompt.ERROR_USER_CANCELED
                                || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                                || errorCode == BiometricPrompt.ERROR_CANCELED;
                            emitBiometricError("enroll", cancelled, "BIOMETRIC_" + errorCode, errString.toString());
                        }
                    }
                );

                String subtitle = (userLabel != null && !userLabel.trim().isEmpty())
                    ? "Enable fast biometric login for " + userLabel.trim()
                    : "Confirm your fingerprint or face to enable biometric sign-in";

                BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Enable Biometric Sign-In")
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Cancel")
                    .setAllowedAuthenticators(
                        useStrongCrypto
                            ? BiometricManager.Authenticators.BIOMETRIC_STRONG
                            : (BiometricManager.Authenticators.BIOMETRIC_STRONG
                                | BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    )
                    .build();

                if (useStrongCrypto) {
                    Signature sig = Signature.getInstance("SHA256withECDSA");
                    sig.initSign(privateKey);
                    prompt.authenticate(promptInfo, new BiometricPrompt.CryptoObject(sig));
                } else {
                    prompt.authenticate(promptInfo);
                }
            } catch (Exception e) {
                deleteKeystoreAliasQuietly(keyId);
                emitBiometricError("enroll", false, "KEYSTORE_ERROR", "Unable to initialize hardware biometric key.");
            }
        });
    }

    private void runNativeBiometricAuth(String keyId, String challenge, String title, String subtitle) {
        if (keyId == null || keyId.trim().isEmpty() || challenge == null || challenge.trim().isEmpty()) {
            emitBiometricError("auth", false, "INVALID_ARGS", "Missing biometric key or server challenge.");
            return;
        }
        if (!isAnyBiometricAvailable()) {
            emitBiometricError("auth", false, "UNAVAILABLE", "Biometric hardware is unavailable on this device.");
            return;
        }

        runOnUiThread(() -> {
            try {
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                if (!ks.containsAlias(keyId)) {
                    emitBiometricError(
                        "auth",
                        false,
                        "KEY_NOT_FOUND",
                        "Biometric key not found on this device. Please sign in with your password and re-enable biometrics."
                    );
                    return;
                }
                KeyStore.Entry entry = ks.getEntry(keyId, null);
                if (!(entry instanceof KeyStore.PrivateKeyEntry)) {
                    emitBiometricError("auth", false, "KEY_INVALID", "Stored biometric key is invalid.");
                    return;
                }
                final PrivateKey privateKey = ((KeyStore.PrivateKeyEntry) entry).getPrivateKey();

                // Detect whether this key requires a CryptoObject (BIOMETRIC_STRONG) or weak prompt
                Signature cryptoSig = null;
                boolean cryptoBound = false;
                if (isStrongBiometricAvailable()) {
                    try {
                        Signature candidate = Signature.getInstance("SHA256withECDSA");
                        candidate.initSign(privateKey);
                        cryptoSig = candidate;
                        cryptoBound = true;
                    } catch (Exception ignored) {
                        cryptoSig = null;
                        cryptoBound = false;
                    }
                }
                final boolean useCryptoObject = cryptoBound;

                BiometricPrompt prompt = new BiometricPrompt(
                    MainActivity.this,
                    ContextCompat.getMainExecutor(MainActivity.this),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            try {
                                Signature sig;
                                if (useCryptoObject && result.getCryptoObject() != null && result.getCryptoObject().getSignature() != null) {
                                    sig = result.getCryptoObject().getSignature();
                                } else {
                                    sig = Signature.getInstance("SHA256withECDSA");
                                    sig.initSign(privateKey);
                                }
                                sig.update(challenge.getBytes(StandardCharsets.UTF_8));
                                byte[] signedBytes = sig.sign();
                                String sigB64 = Base64.encodeToString(signedBytes, Base64.NO_WRAP);

                                JSONObject out = new JSONObject();
                                out.put("ok", true);
                                out.put("action", "auth");
                                out.put("keyId", keyId);
                                out.put("signatureBase64", sigB64);
                                emitBiometricResult(out);
                            } catch (Exception e) {
                                emitBiometricError("auth", false, "SIGN_FAILED", "Biometric key could not sign login challenge. Sign in with password and re-enable biometrics.");
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            boolean cancelled = errorCode == BiometricPrompt.ERROR_USER_CANCELED
                                || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                                || errorCode == BiometricPrompt.ERROR_CANCELED;
                            emitBiometricError("auth", cancelled, "BIOMETRIC_" + errorCode, errString.toString());
                        }
                    }
                );

                BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title != null && !title.trim().isEmpty() ? title.trim() : "Fleet360 Biometric Sign-In")
                    .setSubtitle(subtitle != null && !subtitle.trim().isEmpty() ? subtitle.trim() : "Confirm your fingerprint or face to sign in")
                    .setNegativeButtonText("Use Password")
                    .setAllowedAuthenticators(
                        useCryptoObject
                            ? BiometricManager.Authenticators.BIOMETRIC_STRONG
                            : (BiometricManager.Authenticators.BIOMETRIC_STRONG
                                | BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    )
                    .build();

                if (useCryptoObject && cryptoSig != null) {
                    prompt.authenticate(promptInfo, new BiometricPrompt.CryptoObject(cryptoSig));
                } else {
                    prompt.authenticate(promptInfo);
                }
            } catch (Exception e) {
                emitBiometricError("auth", false, "KEYSTORE_ERROR", "Biometric sign-in unavailable. Please use your password.");
            }
        });
    }

    public class Fleet360NotificationBridge {
        private final Context context;

        public Fleet360NotificationBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public void syncAuthSession(String token, String apiHost, String driverName) {
            saveAuthAndStartService(token, apiHost, driverName);
        }

        @JavascriptInterface
        public void syncTechnicianSession(String token, String apiHost, String technicianId, String techName) {
            saveAuthAndStartService(
                token,
                apiHost,
                techName,
                Fleet360DispatchService.APP_MODE_TECHNICIAN,
                technicianId
            );
        }

        @JavascriptInterface
        public void stopBackgroundService() {
            try {
                SharedPreferences prefs = context.getSharedPreferences(
                    Fleet360DispatchService.PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                prefs.edit()
                    .remove(Fleet360DispatchService.KEY_SESSION_TOKEN)
                    .remove(Fleet360DispatchService.KEY_TECHNICIAN_ID)
                    .remove(Fleet360DispatchService.KEY_NOTIFIED_VISITS)
                    .putBoolean(Fleet360DispatchService.KEY_INITIAL_JOB_SYNC, false)
                    .putBoolean(Fleet360DispatchService.KEY_INITIAL_MSG_SYNC, false)
                    .putBoolean(Fleet360DispatchService.KEY_INITIAL_VISIT_SYNC, false)
                    .apply();
                Intent serviceIntent = new Intent(context, Fleet360DispatchService.class);
                context.stopService(serviceIntent);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean isJobKeyNotified(String jobKey) {
            if (jobKey == null || jobKey.isEmpty()) return false;
            try {
                SharedPreferences prefs = context.getSharedPreferences(
                    Fleet360DispatchService.PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                Set<String> set = prefs.getStringSet(Fleet360DispatchService.KEY_NOTIFIED_JOBS, new HashSet<>());
                return set != null && set.contains(jobKey);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void markJobKeyNotified(String jobKey) {
            if (jobKey == null || jobKey.isEmpty()) return;
            try {
                SharedPreferences prefs = context.getSharedPreferences(
                    Fleet360DispatchService.PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                Set<String> copy = new HashSet<>(
                    prefs.getStringSet(Fleet360DispatchService.KEY_NOTIFIED_JOBS, new HashSet<>())
                );
                copy.add(jobKey);
                prefs.edit().putStringSet(Fleet360DispatchService.KEY_NOTIFIED_JOBS, copy).apply();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean isMsgIdNotified(String msgId) {
            if (msgId == null || msgId.isEmpty()) return false;
            try {
                SharedPreferences prefs = context.getSharedPreferences(
                    Fleet360DispatchService.PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                Set<String> set = prefs.getStringSet(Fleet360DispatchService.KEY_NOTIFIED_MSGS, new HashSet<>());
                return set != null && set.contains(msgId);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void markMsgIdNotified(String msgId) {
            if (msgId == null || msgId.isEmpty()) return;
            try {
                SharedPreferences prefs = context.getSharedPreferences(
                    Fleet360DispatchService.PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                Set<String> copy = new HashSet<>(
                    prefs.getStringSet(Fleet360DispatchService.KEY_NOTIFIED_MSGS, new HashSet<>())
                );
                copy.add(msgId);
                prefs.edit().putStringSet(Fleet360DispatchService.KEY_NOTIFIED_MSGS, copy).apply();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void postNotification(String title, String body, int notificationId) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;

                Intent intent = new Intent(context, MainActivity.class);
                intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    flags |= PendingIntent.FLAG_IMMUTABLE;
                }
                PendingIntent pendingIntent = PendingIntent.getActivity(context, notificationId, intent, flags);

                Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

                NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(context.getApplicationInfo().icon)
                    .setContentTitle(title != null ? title : "Fleet360 Dispatch Alert")
                    .setContentText(body != null ? body : "New job assignment or dispatch update")
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body : ""))
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setDefaults(NotificationCompat.DEFAULT_ALL)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setSound(soundUri)
                    .setVibrate(new long[]{0, 350, 150, 350})
                    .setAutoCancel(true)
                    .setContentIntent(pendingIntent);

                nm.notify(notificationId, builder.build());
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void requestPermission() {
            runOnUiThread(MainActivity.this::requestNotificationPermissionIfNeeded);
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(MainActivity.this::requestNotificationPermissionIfNeeded);
        }

        @JavascriptInterface
        public String getFcmToken() {
            return Fleet360FirebaseMessagingService.getCachedToken(context);
        }

        @JavascriptInterface
        public String getAppVariant() {
            return context.getPackageName().toLowerCase(Locale.US).contains("technician")
                ? "technician"
                : "driver";
        }

        @JavascriptInterface
        public boolean isBiometricAvailable() {
            return isAnyBiometricAvailable();
        }

        @JavascriptInterface
        public boolean hasNativeBiometricKey(String keyId) {
            if (keyId == null || keyId.trim().isEmpty()) return false;
            try {
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                return ks.containsAlias(keyId.trim());
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void deleteNativeBiometricKey(String keyId) {
            deleteKeystoreAliasQuietly(keyId);
        }

        @JavascriptInterface
        public void enrollNativeBiometric(String challenge, String userLabel) {
            runNativeBiometricEnroll(challenge, userLabel);
        }

        @JavascriptInterface
        public void authenticateNativeBiometric(String keyId, String challenge, String title, String subtitle) {
            runNativeBiometricAuth(keyId, challenge, title, subtitle);
        }

        @JavascriptInterface
        public String getLastKnownLocationJson() {
            return Fleet360DispatchService.getLatestLocationJson(context);
        }

        @JavascriptInterface
        public void requestCameraPermission() {
            runOnUiThread(MainActivity.this::requestCameraPermissionIfNeeded);
        }

        @JavascriptInterface
        public boolean isNfcSupported() {
            try {
                return NfcAdapter.getDefaultAdapter(context) != null;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean isNfcEnabled() {
            try {
                NfcAdapter a = NfcAdapter.getDefaultAdapter(context);
                return a != null && a.isEnabled();
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public String startRfidScan() {
            return enableRfidReaderMode();
        }

        @JavascriptInterface
        public void stopRfidScan() {
            disableRfidReaderMode();
        }

        @JavascriptInterface
        public String saveAndOpenPdf(String rawFilename, String base64Data) {
            try {
                if (base64Data == null || base64Data.trim().isEmpty()) {
                    return "{\"ok\":false,\"error\":\"Empty PDF data\"}";
                }
                String cleanBase64 = base64Data.contains(",")
                    ? base64Data.substring(base64Data.indexOf(',') + 1)
                    : base64Data;
                byte[] pdfBytes = Base64.decode(cleanBase64, Base64.DEFAULT);
                if (pdfBytes == null || pdfBytes.length == 0) {
                    return "{\"ok\":false,\"error\":\"Invalid PDF bytes\"}";
                }

                String safeName = (rawFilename == null || rawFilename.trim().isEmpty())
                    ? "Fleet360-Report.pdf"
                    : rawFilename.trim().replaceAll("[^A-Za-z0-9._-]", "_");
                if (!safeName.toLowerCase(Locale.US).endsWith(".pdf")) {
                    safeName = safeName + ".pdf";
                }

                boolean savedToDownloads = false;
                Uri shareUri = null;

                // 1. Save into Android public Downloads folder (Android 10+ requires zero storage permissions)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                        values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Fleet360");
                        ContentResolver resolver = context.getContentResolver();
                        Uri dlUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (dlUri != null) {
                            try (OutputStream os = resolver.openOutputStream(dlUri)) {
                                if (os != null) {
                                    os.write(pdfBytes);
                                    os.flush();
                                    savedToDownloads = true;
                                    shareUri = dlUri;
                                }
                            }
                        }
                    } catch (Exception ignored) {
                    }
                }

                // 2. Always write a FileProvider-backed cache copy so PDF viewers & Share sheet can open it reliably
                File cacheFile = new File(context.getCacheDir(), safeName);
                try (FileOutputStream fos = new FileOutputStream(cacheFile)) {
                    fos.write(pdfBytes);
                    fos.flush();
                }
                Uri fileProviderUri = FileProvider.getUriForFile(
                    context,
                    context.getPackageName() + ".fileprovider",
                    cacheFile
                );
                if (shareUri == null) {
                    shareUri = fileProviderUri;
                }

                final Uri viewUri = fileProviderUri;
                final String finalName = safeName;
                runOnUiThread(() -> {
                    try {
                        Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                        viewIntent.setDataAndType(viewUri, "application/pdf");
                        viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        if (viewIntent.resolveActivity(context.getPackageManager()) != null) {
                            context.startActivity(Intent.createChooser(viewIntent, "Open " + finalName));
                        } else {
                            Intent shareIntent = new Intent(Intent.ACTION_SEND);
                            shareIntent.setType("application/pdf");
                            shareIntent.putExtra(Intent.EXTRA_STREAM, viewUri);
                            shareIntent.putExtra(Intent.EXTRA_SUBJECT, finalName);
                            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                            context.startActivity(Intent.createChooser(shareIntent, "Share " + finalName));
                        }
                    } catch (Exception ignored) {
                    }
                });

                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("filename", safeName);
                res.put("savedToDownloads", savedToDownloads);
                return res.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"Failed to save PDF\"}";
            }
        }
    }
}
