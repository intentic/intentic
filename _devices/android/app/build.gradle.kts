plugins {
    id("com.android.application")
}

// Firebase Cloud Messaging is configured from Gradle properties, never from google-services.json. All four empty means
// the build never starts Firebase (see FirebaseSupport.kt).
fun fcm(name: String): String = providers.gradleProperty("intentic.fcm.$name").orElse("").get().trim()

// Intentic Device itself: the launcher, the Wear OS parts, the wake-up push, and per flavor the touch service and the
// self-updater. Everything the phone does for the sandbox is the `:device` library (../device), which the editor's app
// carries too.
android {
    // Not the application id: `dev.intentic.device` is the library's namespace, and two modules cannot share one. This one
    // only names the app's own R and BuildConfig, so the manifests spell out their classes in full.
    namespace = "dev.intentic.device.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.intentic.device"
        minSdk = 26
        targetSdk = 36
        versionCode = providers.gradleProperty("intentic.versionCode").orElse("1").get().toInt()
        versionName = providers.gradleProperty("intentic.versionName").orElse("0.1.0").get()

        buildConfigField("String", "FCM_API_KEY", "\"${fcm("apiKey")}\"")
        buildConfigField("String", "FCM_APP_ID", "\"${fcm("appId")}\"")
        buildConfigField("String", "FCM_PROJECT_ID", "\"${fcm("projectId")}\"")
        buildConfigField("String", "FCM_SENDER_ID", "\"${fcm("senderId")}\"")
    }

    // `direct` is the build downloaded from intentic.dev: it updates itself and is where the accessibility service will
    // live. `play` is the store build, which never carries either. The flavor name is what the phone reports as `build`.
    flavorDimensions += "distribution"
    productFlavors {
        create("direct") {
            dimension = "distribution"
            buildConfigField("String", "DISTRIBUTION", "\"direct\"")
        }
        create("play") {
            dimension = "distribution"
            buildConfigField("String", "DISTRIBUTION", "\"play\"")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        // BouncyCastle's Picnic tables and X.509 path-review messages (1.3 MB of resources R8 cannot strip): the
        // :device library uses its X25519 and ML-KEM, never either.
        resources.excludes += listOf("org/bouncycastle/pqc/crypto/picnic/**", "org/bouncycastle/x509/**")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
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

// The flavors' registry tests assemble a phone from the library's fakes.
androidComponents {
    onVariants { variant ->
        variant.hostTests.values.forEach { it.sources.kotlin?.addStaticSourceDirectory("../device/src/sharedTest/kotlin") }
    }
}

// The rules' tests hold a phone to the same wire examples the sandbox is tested against, as the library's own tests do.
tasks.withType<Test>().configureEach {
    systemProperty("intentic.golden.phoneWire", projectDir.resolve("../../../_shared/sandbox-contract/golden/phone-wire.json").canonicalPath)
}

dependencies {
    implementation(project(":device"))
    implementation("androidx.core:core:1.19.1")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity:1.13.0")

    // Wear OS. One APK serves phones and watches: on a watch it shows a round screen, a tile that pauses the agent and an
    // ongoing-activity chip on the watch face; on a phone it sends a watch's pairing code on to the watch beside it.
    implementation("androidx.wear.tiles:tiles:1.6.2")
    implementation("androidx.wear.protolayout:protolayout:1.4.2")
    implementation("androidx.wear:wear-ongoing:1.1.0")
    implementation("androidx.wear:wear-remote-interactions:1.2.0")
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
    implementation("androidx.concurrent:concurrent-futures:1.3.0")

    // Optional wake-up push; initialized from BuildConfig only when its four properties are set.
    implementation(platform("com.google.firebase:firebase-bom:34.19.0"))
    implementation("com.google.firebase:firebase-messaging")

    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is a stub in unit tests; the real library sits ahead of it on the test classpath.
    testImplementation("org.json:json:20260814")
}
