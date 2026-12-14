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
