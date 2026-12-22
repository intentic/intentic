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
// `device`, the phone's side of the sandbox as a library; `control`, what a build downloaded from intentic.dev adds to it
// (touch, rules, its own updates); and `app`, Intentic Device, the APK built on them. The editor's app
// (_editor/android-app) includes the first two as well.
include(":device", ":control", ":app")
