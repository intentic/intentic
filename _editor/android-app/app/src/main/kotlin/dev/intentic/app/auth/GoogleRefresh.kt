package dev.intentic.app.auth

import android.app.Activity
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestGoogleTokenInner
import java.lang.ref.WeakReference

/**
 * Answers the core when a sandbox needs a fresh Google ID token (`Event.GoogleTokenWanted`): a sandbox its owner bound
 * with Google signs this person in only with Google's proof, and the one from the sign-in lives an hour. The token is
 * asked of Credential Manager without a chooser ([GoogleSignIn.silent]), and only while one of the app's screens is in
 * front, since Credential Manager draws over an activity. An ask that comes while none is (the phone locked, the app
 * in the background) waits for the next screen to come to the front rather than answering nothing: the core holds off
 * asking again for ten minutes after an empty answer. When Google gives none, the core is answered with nothing and
 * the sandbox says why it could not connect. Main thread.
 */
object GoogleRefresh {
    private var front: WeakReference<Activity>? = null
    private var waiting = false

    /** The activity in front, or null when it leaves: IntenticApp tells this as activities resume and pause. */
    fun inFront(activity: Activity?) {
        front = activity?.let(::WeakReference)
        if (waiting && activity != null) wanted()
    }

    fun leaves(activity: Activity) {
        if (front?.get() === activity) front = null
    }

    fun wanted() {
        val activity = front?.get()?.takeUnless { it.isFinishing || it.isDestroyed }
        waiting = activity == null
        if (activity == null) return
        GoogleSignIn(activity).silent(::answer)
    }

    private fun answer(token: String?) = Calls.send(Request.GoogleToken(RequestGoogleTokenInner(idToken = token)))
}
