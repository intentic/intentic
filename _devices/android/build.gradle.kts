// Two modules, `device` (a library) and `app`. AGP 9 compiles Kotlin itself, so no Kotlin plugin is applied here.
plugins {
    id("com.android.application") version "9.4.1" apply false
    id("com.android.library") version "9.4.1" apply false
}
