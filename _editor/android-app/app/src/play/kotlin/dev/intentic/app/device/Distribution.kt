package dev.intentic.app.device

import dev.intentic.device.DeviceControl

/** The `play` build, from the store: none of what `:control` does, and not a class of it (app/build.gradle.kts). */
object Distribution {
    const val BUILD = "play"
    val control: DeviceControl = DeviceControl.None
    val updateManifest: String? = null
}
