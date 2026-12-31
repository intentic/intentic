import java.net.URI
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("androidx.baselineprofile")
}

fun property(name: String, fallback: String): String = providers.gradleProperty("intentic.$name").orElse(fallback).get()

// The Google web client id the platform and every daemon accept ID tokens for, read from where the repository keeps it
// (_tools/constants/src/index.ts) so it is written once. A fork that signs in through its own Google project overrides it.
val googleClientId: String = property(
    "googleClientId",
    rootProject.projectDir.resolve("../../_tools/constants/src/index.ts").readText()
        .let { Regex("""export const GOOGLE_CLIENT_ID = "([^"]+)";""").find(it)?.groupValues?.get(1) }
        ?: error("no GOOGLE_CLIENT_ID in _tools/constants/src/index.ts"),
)

// The app's screens drawn on this computer with no phone or emulator (scripts/screens.mjs, src/screens): asked for with
// -Pintentic.screens=<what to draw, a JSON file>, and otherwise no part of any build or test.
val screens: String? = providers.gradleProperty("intentic.screens").orNull

// What only Android's own views can prove, on Robolectric's Android with no phone (src/proofs): that a recovery key's screen
// is sealed from screenshots, agents and other apps' services. Asked for with -Pintentic.proofs, which CI does; like the
// screens, no part of any other build or test.
val proofs: Boolean = providers.gradleProperty("intentic.proofs").isPresent

android {
    namespace = "dev.intentic.app"
    compileSdk = 37
    // One NDK for both jobs it has: the core is linked with it, and AGP strips that core with it.
    ndkVersion = "29.0.14206865"

    defaultConfig {
        applicationId = "dev.intentic.app"
        minSdk = 26
        targetSdk = 36
        // A store build stamps both (mobile-release.yml). The code is that workflow's run number, which the Trusted Web
        // Activity this app replaces already counted up with, so an upload never goes below one Play has seen.
        versionCode = property("versionCode", "1").toInt()
        versionName = property("versionName", "0.1.0")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        buildConfigField("String", "API_URL", "\"${property("apiUrl", "https://api.intentic.dev")}\"")
        buildConfigField("String", "WEB_URL", "\"${property("webUrl", "https://app.intentic.dev")}\"")
        manifestPlaceholders["webHost"] = URI(property("webUrl", "https://app.intentic.dev")).host
        manifestPlaceholders["appLabel"] = "@string/app_name"
        buildConfigField("String", "GOOGLE_CLIENT_ID", "\"$googleClientId\"")
        // Firebase Messaging, for notifications (src/main/kotlin/.../push): the app registered in Firebase project
        // intentic-device, as its google-services.json states it. These are public identifiers that ship inside every
        // APK, the API key included (Google restricts it to this package); the secret that can SEND is the platform's
        // service account (FCM_SERVICE_ACCOUNT), never here. An `intentic.fcm.*` property overrides each.
        buildConfigField("String", "FCM_API_KEY", "\"${property("fcm.apiKey", "AIzaSyDUbgFyQL0Fh8eY3V8twqv1Ru4OKMnhC_w")}\"")
        buildConfigField("String", "FCM_APP_ID", "\"${property("fcm.appId", "1:912688827811:android:37a02648a658388d2ede16")}\"")
        buildConfigField("String", "FCM_PROJECT_ID", "\"${property("fcm.projectId", "intentic-device")}\"")
        buildConfigField("String", "FCM_SENDER_ID", "\"${property("fcm.senderId", "912688827811")}\"")

        ndk {
            // arm64 for phones, x86_64 for the emulator. 32-bit phones are left out: Play serves them nothing.
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    // Two ways to get the same app. `play` is the store's. `direct` is downloaded from intentic.dev and carries `:control`
    // as well, so an agent can touch and type on this phone, a phone can be held to rules, and the app updates itself. One
    // application id: a phone has one of them, and what differs is Distribution.kt in src/play and src/direct.
    flavorDimensions += "distribution"
    productFlavors {
        create("play") {
            dimension = "distribution"
            isDefault = true
        }
        create("direct") { dimension = "distribution" }
    }

    buildFeatures {
        buildConfig = true
    }

    // The five languages the web ships. Play services' libraries carry dozens more, which the app would only half speak.
    androidResources {
        localeFilters += listOf("en", "de", "es", "fr", "pl")
    }

    packaging {
        // Kotlin's reflection tables and the coroutine debugger's: nothing here reflects on Kotlin or attaches one.
        // BouncyCastle's Picnic tables and X.509 path-review messages (1.3 MB of resources R8 cannot strip): the
        // :device library uses its X25519 and ML-KEM, never either.
        resources.excludes += listOf("kotlin/**", "DebugProbesKt.bin", "org/bouncycastle/pqc/crypto/picnic/**", "org/bouncycastle/x509/**")
    }

    signingConfigs {
        // One debug key for every checkout, where the caller has one (scripts/gradle.sh finds the workspace's): a key
        // made afresh per checkout cannot update the build a phone already has. Left out, AGP makes its own.
        getByName("debug") {
            providers.gradleProperty("intentic.debugKeystore").orNull?.let { storeFile = file(it) }
        }
    }

    buildTypes {
        // Its own id and name, so it sits beside the store app and a debugger can attach to it. Google sign-in and
        // passkeys do not work in it: neither knows this id. Sign in by email or through the browser.
        debug {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["appLabel"] = "intentic debug"
        }
        release {
            // R8 in full mode (AGP's default since 8.0) and resource shrinking.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // The debug key signs a local release build so it installs; CI replaces it with the upload key through
            // AGP's injected signing properties (-Pandroid.injected.signing.*), which win over this, so no key path is
            // ever committed.
            signingConfig = signingConfigs.getByName("debug")
            // The core's symbol table rides in the bundle, so Play shows a native crash with its function names.
            ndk { debugSymbolLevel = "SYMBOL_TABLE" }
        }
    }

    // The screens filled from fixtures (src/preview: the board, the conversation over the spike's fixture, the app's own
    // light or dark) ride in every build but `release` (androidComponents below): debug, and `bench`, a release build in
    // all but its id and key, which is what a phone's frame times say anything about. A debuggable build runs slower code
    // than the one people get. The Baseline Profile plugin's own builds of release and bench (nonMinified*, benchmark*)
    // carry them too, since the profile is recorded on those screens: no account is needed to reach them.
    buildTypes {
        create("bench") {
            initWith(getByName("release"))
            applicationIdSuffix = ".bench"
            signingConfig = signingConfigs.getByName("debug")
            // Its own name in the launcher: beside the store app on one phone, two "intentic" icons hid which was
            // which, and Google sign-in cannot work in this one (no OAuth client is registered for its id).
            manifestPlaceholders["appLabel"] = "intentic bench"
            matchingFallbacks += listOf("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        // The strings come from the web's catalogs (scripts/strings.mjs), where a language not yet translated falls
        // back to English on purpose; Android does the same, so a missing translation is not an error here.
        disable += "MissingTranslation"
    }

    testOptions {
        unitTests {
            // The tests reach android.util.Log through the event hub; a stub returning nothing keeps them on the JVM.
            isReturnDefaultValues = true
            // The screens and the proofs need the app's own resources and manifest, which every other test does without.
            isIncludeAndroidResources = screens != null || proofs
            // What the web page says to the app, held on both sides to one file (NativeMessagesTest).
            all { test ->
                val said = rootProject.projectDir.resolve("../../_shared/sandbox-contract/golden/native-messages.json").canonicalFile
                test.inputs.file(said).withPathSensitivity(PathSensitivity.NONE)
                test.systemProperty("intentic.golden.messages", said.path)
            }
        }
    }
}

// The core (../mobile-core), one library an ABI, into directories every variant reads its native libraries from. Phones
// run the Blood one. An emulator on a PC gets the Rust one, since Blood cannot build for x86-64 Android yet
// (https://github.com/anomalyco/blood/issues/335). Always optimised: a debug core is too slow to judge the app by.
abstract class CoreLibrary : Exec() {
    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Internal
    abstract val ndkDir: DirectoryProperty

    init {
        // Minutes to build and the same for every checkout with the same sources, so Gradle's build cache keeps it.
        outputs.cacheIf { true }
    }

    override fun exec() {
        environment("ANDROID_NDK_HOME", ndkDir.get().asFile.path)
        super.exec()
    }
}

val core: File = rootProject.projectDir.resolve("../mobile-core").canonicalFile

val repository: File = core.resolve("../..").canonicalFile

// What a build of the Blood core reads.
fun bloodSources(task: CoreLibrary) = with(task) {
    inputs.files(
        listOf(core, repository.resolve("_shared/awslc"), repository.resolve("_shared/fetch"), repository.resolve("_shared/jsonx")).map { folder ->
            fileTree(folder) { include("**/*.blood", "**/*.c", "**/*.h", "**/*.sh", "assets/**") }
        },
    ).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.dir(repository.resolve("_tools/blood")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.files(repository.resolve("workspace.blood"), repository.resolve("package.lock")).withPathSensitivity(PathSensitivity.RELATIVE)
}

val phoneCore = tasks.register<CoreLibrary>("phoneCore") {
    outputDir.set(layout.buildDirectory.dir("core/phone"))
    ndkDir.set(androidComponents.sdkComponents.ndkDirectory)
    bloodSources(this)
    workingDir = repository
    executable = "bash"
    argumentProviders.add(CommandLineArgumentProvider {
        val library = outputDir.get().file("arm64-v8a/libintentic_mobile.so").asFile.path
        listOf("_tools/blood/build.sh", "android-arm64", "_editor/mobile-core", library, "--emit", "cdylib")
    })
}

val emulatorCore = tasks.register<CoreLibrary>("emulatorCore") {
    outputDir.set(layout.buildDirectory.dir("core/emulator"))
    ndkDir.set(androidComponents.sdkComponents.ndkDirectory)
    inputs.files(fileTree(core.resolve("src")) { include("**/*.rs") }).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.files(core.resolve("Cargo.toml"), core.resolve("Cargo.lock")).withPathSensitivity(PathSensitivity.RELATIVE)
    workingDir = core
    executable = "cargo"
    argumentProviders.add(CommandLineArgumentProvider {
        listOf("ndk", "-t", "x86_64", "-P", "26", "-o", outputDir.get().asFile.path, "build", "--release", "--lib")
    })
}

// The core for this computer, the same Blood a phone runs, which the screens load as a phone loads its own.
val hostCore = tasks.register<CoreLibrary>("hostCore") {
    outputDir.set(layout.buildDirectory.dir("core/host"))
    ndkDir.set(androidComponents.sdkComponents.ndkDirectory)
    bloodSources(this)
    workingDir = repository
    executable = "bash"
    argumentProviders.add(CommandLineArgumentProvider {
        val library = outputDir.get().file(System.mapLibraryName("intentic_mobile")).asFile.path
        val machine = if (System.getProperty("os.arch") == "aarch64") "linux-arm64" else "linux-x64"
        listOf("_tools/blood/build.sh", machine, "_editor/mobile-core", library, "--emit", "cdylib")
    })
}

// The spike's fixture conversation, carried by the preview builds only: PreviewConversation has the core open it.
abstract class FixtureAssets : Sync() {
    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty
}

val fixtureAssets = tasks.register<FixtureAssets>("fixtureAssets") {
    outputDir.set(layout.buildDirectory.dir("generated/fixture"))
    from(rootProject.projectDir.resolve("../mobile-core/fixtures/soft-deletes.json"))
    // One of every kind of transcript row, which PreviewConversation shows with `--ez specimen true`.
    from(rootProject.projectDir.resolve("../mobile-core/fixtures/specimen.json"))
    into(outputDir)
}

// Redesign area 6: the launcher's static shortcuts (shortcuts.xml), written for each variant with its application id.
// A shortcut's intent names its package literally (the system reads it with its own resources, not the app's), and the
// bench build is `dev.intentic.app.bench`.
abstract class ShortcutsXml : DefaultTask() {
    @get:Input
    abstract val applicationId: Property<String>

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val template: RegularFileProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val xml = outputDir.get().asFile.resolve("xml").apply { mkdirs() }
        xml.resolve("shortcuts.xml").writeText(template.get().asFile.readText().replace("\${applicationId}", applicationId.get()))
    }
}

if (screens != null || proofs) {
    // Android itself for the JVM, resolved here like any dependency rather than fetched by Robolectric as it runs.
    val android = configurations.create("robolectricAndroid") { isTransitive = false }
    dependencies {
        testImplementation("org.robolectric:robolectric:4.18.1")
        // Android 16, the app's targetSdk: the version in Robolectric's DefaultSdkProvider.
        android("org.robolectric:android-all-instrumented:16-robolectric-13921718-2-i7")
    }
    // `direct`, the build that carries :control, whose agents the proofs keep away from a key.
    androidComponents.onVariants(androidComponents.selector().withName("directDebug")) { variant ->
        variant.hostTests.values.forEach { it.sources.kotlin?.addStaticSourceDirectory(if (screens != null) "src/screens/kotlin" else "src/proofs/kotlin") }
    }
}

if (proofs) {
    tasks.withType<Test>().configureEach {
        val sdk = files(configurations.getByName("robolectricAndroid"))
        filter.includeTestsMatching("dev.intentic.app.proofs.*")
        testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
        systemProperty("robolectric.offline", "true")
        doFirst { systemProperty("robolectric.dependency.dir", sdk.singleFile.parent) }
    }
}

if (screens != null) {
    tasks.withType<Test>().configureEach {
        dependsOn(hostCore)
        val library = layout.buildDirectory.dir("core/host")
        val sdk = files(configurations.getByName("robolectricAndroid"))
        filter.includeTestsMatching("dev.intentic.app.screens.Screens")
        outputs.upToDateWhen { false }
        maxHeapSize = "2g"
        // Too short a run for the second compiler and a parallel collector to pay for themselves: a third less processor time.
        jvmArgs("-XX:TieredStopAtLevel=1", "-XX:+UseSerialGC")
        // Said on the console, where scripts/screens.mjs finds it.
        testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
        systemProperty("robolectric.offline", "true")
        systemProperty("robolectric.useRealDrawTraversals", "true")
        systemProperty("robolectric.pixelCopyRenderMode", "hardware")
        // A window stands where it asks to, a sheet at the foot, rather than at the top left.
        systemProperty("robolectric.windowManager.useRequestedSize", "true")
        // A window with a shadow is drawn by its own renderer that shadow's width off to the left; by a plain one, in place.
        systemProperty("robolectric.useEmbeddedViewRoot", "false")
        systemProperty("intentic.screens", screens)
        doFirst {
            systemProperty("robolectric.dependency.dir", sdk.singleFile.parent)
            systemProperty("java.library.path", library.get().asFile.path)
        }
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.jniLibs?.addGeneratedSourceDirectory(phoneCore, CoreLibrary::outputDir)
        variant.sources.jniLibs?.addGeneratedSourceDirectory(emulatorCore, CoreLibrary::outputDir)
        val shortcuts = tasks.register<ShortcutsXml>("${variant.name}ShortcutsXml") {
            applicationId.set(variant.applicationId)
            template.set(layout.projectDirectory.file("shortcuts.xml"))
            outputDir.set(layout.buildDirectory.dir("generated/shortcuts/${variant.name}"))
        }
        variant.sources.res?.addGeneratedSourceDirectory(shortcuts, ShortcutsXml::outputDir)
        if (variant.buildType != "release") {
            variant.sources.assets?.addGeneratedSourceDirectory(fixtureAssets, FixtureAssets::outputDir)
            variant.sources.kotlin?.addStaticSourceDirectory("src/preview/kotlin")
            variant.sources.res?.addStaticSourceDirectory("src/preview/res")
            variant.sources.assets?.addStaticSourceDirectory("src/preview/assets")
            variant.sources.manifests.addStaticManifestFile("src/preview/AndroidManifest.xml")
        }
    }
}

// The Baseline Profile: the classes and methods a start and a conversation's scrolling and streaming run, compiled ahead
// of time on install instead of interpreted until the JIT gets to them. Recorded by :baselineprofile on an emulator
// (`bash scripts/gradle.sh :app:generateBaselineProfile`), committed under src/main/baselineProfiles, and read by every
// build from there; nothing records one during a build.
baselineProfile {
    automaticGenerationDuringBuild = false
    saveInSrc = true
    mergeIntoMain = true
    // src/main/baselineProfiles, which AGP reads by itself (the plugin's default, generated/, is ignored by git here).
    baselineProfileOutputDir = "baselineProfiles"
    // The profile keeps the preview screens' own few rules (dev/intentic/app/Preview*): the plugin's `filter` left them
    // in (1.5.0 under AGP 9), and they match nothing in a release build's dex, so its compiled profile drops them.
}

dependencies {
    // The phone's side of the sandbox, shared with Intentic Device (device/IntenticPhone.kt says what this app adds).
    implementation(project(":device"))
    "directImplementation"(project(":control"))
    implementation("androidx.core:core:1.19.1")
    implementation("androidx.activity:activity:1.13.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")
    implementation("androidx.recyclerview:recyclerview:1.4.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.2.0")
    // Draws a sandbox logo uploaded as an SVG (shell/DrawnLogo.kt): Android decodes none.
    implementation("com.caverock:androidsvg-aar:1.4")
    // Custom Tabs: the browser sign-in, and the web's agent page until the native conversation lands.
    implementation("androidx.browser:browser:1.10.0")
    // The shared WebView's message channel (addWebMessageListener), which only the web editor's own origin can reach.
    implementation("androidx.webkit:webkit:1.17.1")
    // Sign in with Google through Credential Manager; the Play services half is what answers on phones before Android 14.
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.2.1")
    // Play services brings Fragment 1.0, whose activity-result plumbing the WebView screen's file picker would trip over
    // (lint's InvalidFragmentVersionForActivityResult); the app uses no fragments itself.
    implementation("androidx.fragment:fragment:1.9.1")
    // Installs the Baseline Profile where the store does not (a sideloaded build, Play before it has compiled one).
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    // Notifications: data-only messages from the platform's relay, which wake the app to fetch the words itself.
    implementation(platform("com.google.firebase:firebase-bom:34.19.0"))
    implementation("com.google.firebase:firebase-messaging")
    baselineProfile(project(":baselineprofile"))

    testImplementation("junit:junit:4.13.2")

    // The accessibility checks Accessibility Scanner runs (labels, touch targets, contrast), on every screen an instrumented
    // test acts on: src/androidTest.
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-accessibility:3.7.0")
}
