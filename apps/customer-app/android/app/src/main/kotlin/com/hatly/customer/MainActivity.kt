package com.hatly.customer

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Owner UAT 2026-11-28 (MT-04): open an installed transfer app itself (its launcher screen). Returns false when it is not
        // installed (or not visible: the packages are listed under <queries> in the manifest), so the app shows its store page instead.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hatly/apps").setMethodCallHandler { call, result ->
            if (call.method != "launchApp") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val pkg = call.argument<String>("package")
            val intent = pkg?.let { packageManager.getLaunchIntentForPackage(it) }
            if (intent == null) {
                result.success(false)
            } else {
                try {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    result.success(true)
                } catch (e: Exception) {
                    result.success(false)
                }
            }
        }
    }
}
