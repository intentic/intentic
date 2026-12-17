pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "intentic-device"
// `device`, the phone's side of the sandbox as a library, which the editor's app (_editor/android-app) includes too; and
// `app`, Intentic Device, the APK built on it.
include(":device", ":app")
