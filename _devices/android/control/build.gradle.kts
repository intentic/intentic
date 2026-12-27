plugins {
    id("com.android.library")
}

// What a build downloaded from intentic.dev adds to the phone's side of the sandbox: touch and type, the rules a phone is
// held to, and updating itself (PhoneControl.kt). Google Play allows none of it, so only the `direct` flavors of the two
// apps carry this module: Intentic Device (../app) and the editor's app (_editor/android-app, which includes this
// directory as its `:control`).
android {
    namespace = "dev.intentic.device.control"
    compileSdk = 37

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests {
            // The rules and the touch policy only touch org.json and the JDK; this keeps an incidental android.* call from
            // throwing in a test instead of returning a default.
            isReturnDefaultValues = true
        }
    }
}

// As ../device/build.gradle.kts: each build that includes this directory keeps its own output.
layout.buildDirectory.set(rootProject.layout.buildDirectory.dir("control"))

// The tests assemble a phone from the library's fakes.
androidComponents {
    onVariants { variant ->
        variant.hostTests.values.forEach { it.sources.kotlin?.addStaticSourceDirectory("../device/src/sharedTest/kotlin") }
    }
}

// The rules' tests hold a phone to the same wire examples the sandbox is tested against, as the library's own tests do.
tasks.withType<Test>().configureEach {
    systemProperty("intentic.golden.phoneWire", projectDir.resolve("../../../_shared/sandbox-contract/golden/phone-wire.json").canonicalPath)
    // The certificate releases are signed with, as pairing links name it.
    systemProperty("intentic.assetlinks", projectDir.resolve("../../../_site/site/public/.well-known/assetlinks.json").canonicalPath)
}

dependencies {
    api(project(":device"))
    implementation("androidx.core:core:1.19.1")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity:1.13.0")
    // TLS 1.3 with key material out of the session, for pairing with the phone's own debugging daemon (adb/AdbTls.kt). Kept at
    // the version of the bcprov the :device library brings.
    implementation("org.bouncycastle:bctls-jdk18on:1.79")

    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is a stub in unit tests; the real library sits ahead of it on the test classpath.
    testImplementation("org.json:json:20260814")
}
