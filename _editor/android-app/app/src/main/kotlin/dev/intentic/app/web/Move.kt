package dev.intentic.app.web

/**
 * The app sending the page somewhere, from the ask to the route it lands on. Between the two the page may still be
 * finishing its last screen, or waiting for its session, so its words count only once it has been asked itself.
 */
internal class Move {
    /** A screen was asked for and the page has not landed on it. */
    var under = false
        private set

    /** The page itself was asked. */
    var hasBegun = false
        private set

    fun asked() {
        under = true
        hasBegun = false
    }

    fun begun() {
        under = true
        hasBegun = true
    }

    /** The page refused it: there is nothing to land on. */
    fun over() {
        under = false
    }

    /** The page routed. Whether that is the route it was sent to, and not one of its own steps before or after. */
    fun landed(): Boolean {
        val landed = under && hasBegun
        if (landed) under = false
        return landed
    }
}
