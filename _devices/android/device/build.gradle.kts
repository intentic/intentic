import java.io.File

plugins {
    id("com.android.library")
}

// The phone's side of the sandbox as a library: the wire, the gate, the tools, the link, pairing, Passwords and the
// phone's own screens. Two apps carry it: Intentic Device (../app, this Gradle build) and the editor's app
// (_editor/android-app, which includes this directory as its `:device`). Each tells it about itself through DeviceHost.
android {
    namespace = "dev.intentic.device"
    compileSdk = 37

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests {
            // The protocol layer only touches org.json and the JDK; this keeps an incidental android.* call from
            // throwing in a test instead of returning a default.
            isReturnDefaultValues = true
        }
    }
}

// Each build that includes this directory keeps its own output under its own build directory, so Intentic Device's
// build and the editor's never read each other's half-built classes.
layout.buildDirectory.set(rootProject.layout.buildDirectory.dir("device"))

// The fakes the unit tests assemble a phone from, which Intentic Device's flavor tests use too (app/build.gradle.kts).
androidComponents {
    onVariants { variant ->
        variant.hostTests.values.forEach { it.sources.kotlin?.addStaticSourceDirectory("src/sharedTest/kotlin") }
    }
}

// The wire examples the sandbox and this library both test against; the unit tests read them from here.
val contract: File = projectDir.resolve("../../../_shared/sandbox-contract/golden").canonicalFile

tasks.withType<Test>().configureEach {
    systemProperty("intentic.golden.phoneWire", contract.resolve("phone-wire.json").path)
    systemProperty("intentic.golden.keyringSeal", contract.resolve("keyring-seal.json").path)
    systemProperty("intentic.golden.cryptoSuites", contract.resolve("crypto-suites.json").path)
}

dependencies {
    implementation("androidx.core:core:1.19.1")
    // PairActivity's public superclass, which a consumer's manifest lint must resolve.
    api("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity:1.13.0")
    // BiometricPrompt with a CryptoObject, to unlock the presence key for one signature per fill.
    implementation("androidx.biometric:biometric:1.1.0")
    // `api`: OkHttpSockets.client() hands its OkHttpClient to the app (the direct build's updater downloads with it).
    api("com.squareup.okhttp3:okhttp:5.5.0")
    // X25519 for Passwords sealing on API 26–30; the platform exposes XDH only from API 31.
    implementation("org.bouncycastle:bcprov-jdk18on:1.79")

    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is a stub in unit tests; the real library sits ahead of it on the test classpath.
    testImplementation("org.json:json:20260814")
}
