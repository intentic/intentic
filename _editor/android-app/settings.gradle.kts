pluginManagement {
    repositories {
        google {
            content { excludeModule("org.jetbrains.kotlin", "kotlin-serialization") }
        }
        mavenCentral()
        gradlePluginPortal()
    }
    resolutionStrategy {
        eachPlugin {
            // The Kotlin marker has intermittently failed to resolve on CI. Use the same implementation directly.
            val version = requested.version
            if (requested.id.id == "org.jetbrains.kotlin.plugin.serialization" && version != null) {
                useModule("org.jetbrains.kotlin:kotlin-serialization:$version")
            }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "intentic-app"
include(":app", ":baselineprofile", ":benchmark")
// The phone's side of the sandbox (its tools, pairing, the pause switch, Passwords), the same library Intentic Device is
// built on: one source, two apps. It lives with Intentic Device; this build compiles it from there.
include(":device")
project(":device").projectDir = file("../../_devices/android/device")
// What only the build downloaded from intentic.dev adds to it: touch and type, rules, its own updates. Google Play allows
// none of it, so the `play` flavor never depends on this one.
include(":control")
project(":control").projectDir = file("../../_devices/android/control")
