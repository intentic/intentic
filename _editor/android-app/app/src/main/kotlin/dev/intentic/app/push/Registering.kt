package dev.intentic.app.push

import dev.intentic.app.core.SessionState
import dev.intentic.app.state.Snapshot

/** When this phone is registered for notifications, asked at every change of the app's state. */
internal class Registering {
    data class Target(val token: String, val sandboxes: Set<String>)

    private var registered: Target? = null
    // The registration that last failed, and when (elapsedRealtime). A sandbox asleep refuses it until something wakes
    // it, and every change of the app's state asked all of them again, through the platform and each daemon: on a phone
    // with eight sandboxes asleep, every few seconds (2026-12-16). Asked again a minute on, or as soon as the list changes.
    private var refused: Target? = null
    private var refusedAt = 0L

    /** What to register now, counted as registered from here on, or null when there is nothing to. */
    @Synchronized
    fun due(token: String?, snapshot: Snapshot, now: Long): Target? {
        if (snapshot.session !is SessionState.SignedIn) {
            // A sign-out takes the phone off the relay: whoever signs in next, the same account too, is registered anew.
            registered = null
            refused = null
            return null
        }
        if (token == null || snapshot.sandboxes.isEmpty()) return null
        val target = Target(token, snapshot.sandboxes.map { it.id }.toSet())
        if (target == registered) return null
        if (target == refused && now - refusedAt < RETRY_MS) return null
        registered = target
        return target
    }

    /** [target] was refused. One of a session that has ended since says nothing about the next. */
    @Synchronized
    fun failed(target: Target, now: Long) {
        if (registered != target) return
        registered = null
        refused = target
        refusedAt = now
    }

    companion object {
        const val RETRY_MS = 60_000L
    }
}
