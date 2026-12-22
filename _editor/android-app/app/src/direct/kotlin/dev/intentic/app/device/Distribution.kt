package dev.intentic.app.device

import dev.intentic.device.DeviceControl
import dev.intentic.device.PhoneControl

/** The `direct` build, downloaded from intentic.dev: touch and type, rules and its own updates (`:control`). */
object Distribution {
    const val BUILD = "direct"
    val control: DeviceControl = PhoneControl

    /** Attached to every release beside the APK it names (.github/workflows/chat-android.yml). */
    val updateManifest: String? = "https://github.com/intentic/intentic/releases/latest/download/intentic.json"
}
