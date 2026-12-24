package com.hatly.customer

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createNotificationChannels()
    }

    /**
     * PD-059 (owner 2026-12-24): two notification kinds, so a customer can mute offers in Android settings and still get order updates.
     * The server names the channel in each push ("offers_reminders"); everything else uses "order_updates" (the manifest default).
     * Creating an existing channel again only refreshes its name (the language may have changed); the customer's own choices stay.
     */
    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel("order_updates", getString(R.string.channel_order_updates), NotificationManager.IMPORTANCE_HIGH).apply {
                description = getString(R.string.channel_order_updates_description)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel("offers_reminders", getString(R.string.channel_offers_reminders), NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = getString(R.string.channel_offers_reminders_description)
            },
        )
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Owner UAT 2026-11-28 (MT-04): open an installed transfer app itself (its launcher screen). Returns false when it is not
        // installed (or not visible: the packages are listed under <queries> in the manifest), so the app shows its store page instead.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hatly/apps").setMethodCallHandler { call, result ->
            // Promotions anti-abuse (2026-12-04): Android's per-app device id (survives reinstalling; changes on a factory reset).
            // The server keeps only a hash of it, to give one "new customer" deal per phone.
            if (call.method == "deviceId") {
                result.success(Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID))
                return@setMethodCallHandler
            }
            if (call.method != "launchApp") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val pkg = call.argument<String>("package")
            if (pkg.isNullOrBlank()) {
                result.success(false)
                return@setMethodCallHandler
            }
            // The standard launcher intent is shared by QA and production.
            // Android 13+ also offers a package-visibility-independent sender
            // if a release build cannot resolve that intent.
            try {
                val intent = packageManager.getLaunchIntentForPackage(pkg)
                if (intent != null) {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    result.success(true)
                    return@setMethodCallHandler
                }
            } catch (_: Exception) {
                // Try the platform sender before sending the user to the store.
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                try {
                    packageManager.getLaunchIntentSenderForPackage(pkg)
                        .sendIntent(this, 0, null, null, null)
                    result.success(true)
                    return@setMethodCallHandler
                } catch (_: Exception) {
                    // Not installed or Android refused to launch it.
                }
            }
            result.success(false)
        }
    }
}
