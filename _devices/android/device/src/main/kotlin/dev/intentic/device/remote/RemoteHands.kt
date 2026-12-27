package dev.intentic.device.remote

/** What a mouse button, or a finger, just did to the picture. */
enum class Press { DOWN, MOVE, UP }

/** One key going down, by its DOM name (`a`, `Enter`, `GoBack`), with what was held beside it. */
data class KeyPress(val key: String, val ctrl: Boolean = false, val shift: Boolean = false, val alt: Boolean = false)

/**
 * A person's pointer and keyboard on this phone, every point in the phone's own pixels. The Android implementation is the
 * touch service's, which only a `direct` build carries; [None] is every other phone, where a person can only watch.
 */
interface RemoteHands {
    /** Whether anything here would land: the touch service is on. */
    fun ready(): Boolean

    /** The finger: down, along, up. */
    fun finger(press: Press, x: Int, y: Int)

    /** A wheel or a trackpad at a point, in phone pixels; down and right are positive, as in a browser. */
    fun scroll(x: Int, y: Int, dx: Double, dy: Double)

    /** [copied] hears the text a copy or a cut put on this phone's clipboard. */
    fun key(press: KeyPress, copied: (String) -> Unit)

    fun text(text: String)

    /** Puts text on this phone's clipboard. */
    fun clipboard(text: String)

    /** The person let go of everything, or left. */
    fun release()

    /** Whether anybody who may touch is here at all. */
    fun attended(here: Boolean)

    object None : RemoteHands {
        override fun ready(): Boolean = false

        override fun finger(press: Press, x: Int, y: Int) = Unit

        override fun scroll(x: Int, y: Int, dx: Double, dy: Double) = Unit

        override fun key(press: KeyPress, copied: (String) -> Unit) = Unit

        override fun text(text: String) = Unit

        override fun clipboard(text: String) = Unit

        override fun release() = Unit

        override fun attended(here: Boolean) = Unit
    }
}

/** The DOM names of the keys only a phone has, as a browser on one reports them. */
object PhoneKeys {
    const val BACK = "GoBack"
    const val HOME = "GoHome"
    const val RECENTS = "AppSwitch"
    const val NOTIFICATIONS = "Notification"
    const val WAKE = "WakeUp"

    /** Asks Android, on the phone, for the live picture in place of stills. */
    const val SHARE = "ScreenShare"
}
