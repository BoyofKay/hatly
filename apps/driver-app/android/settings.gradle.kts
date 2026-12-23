pluginManagement {
    val flutterSdkPath =
        run {
            val properties = java.util.Properties()
            file("local.properties").inputStream().use { properties.load(it) }
            val flutterSdkPath = properties.getProperty("flutter.sdk")
            require(flutterSdkPath != null) { "flutter.sdk not set in local.properties" }
            flutterSdkPath
        }

    includeBuild("$flutterSdkPath/packages/flutter_tools/gradle")

    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    id("dev.flutter.flutter-plugin-loader") version "1.0.0"
    id("com.android.application") version "9.1.0" apply false
    id("org.jetbrains.kotlin.android") version "2.4.0" apply false
    // Firebase (push). Only APPLIED by app/build.gradle.kts when android/app/google-services.json exists — see docs/launch/RELEASE_SIGNING_AND_FIREBASE.md.
    id("com.google.gms.google-services") version "4.5.0" apply false
    // Crash reports (owner 2026-12-23): applied with google-services only, by app/build.gradle.kts.
    id("com.google.firebase.crashlytics") version "3.0.8" apply false
}

include(":app")
