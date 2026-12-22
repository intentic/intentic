package dev.intentic.device

/** The `play` build, from the store: none of what `:control` does, and not a class of it (app/build.gradle.kts). */
object Distribution {
    val control: DeviceControl = DeviceControl.None
}
