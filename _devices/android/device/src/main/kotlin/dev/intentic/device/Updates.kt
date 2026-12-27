package dev.intentic.device

import android.app.Activity

/** What the About screen shows of the self-updater. Only the `direct` build has one; the `play` build leaves it to the store. */
interface Updates {
    /** Whether a published release can replace this copy. Not one built from source: another key signed it, and Android refuses. */
    fun possible(): Boolean

    /** Where it stands, in a few words ("Up to date", "Downloading…"), or null when there is nothing to say. */
    fun status(): String?

    /** Looks for a newer version now. Quiet when it cannot reach the server. */
    fun check()

    /** The newer version that waits, else null. */
    fun available(): String?

    /** Downloads the newer version, checks it, and hands it to Android's installer, which asks the owner to confirm. */
    fun install(activity: Activity)
}
