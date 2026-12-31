package dev.intentic.app.web

import android.content.Context
import android.content.SharedPreferences

/**
 * What only the page knows of each sandbox and tells the app, kept for the screen drawn before the page has said it again
 * (a cold start, a switch): the places its views add ([dev.intentic.app.shell.Sections]), the board's cards that are no
 * agent's ([dev.intentic.app.board.PageBoards]). Main thread only.
 */
abstract class Told<T : Any>(private val name: String, private val nothing: T) {
    private var prefs: SharedPreferences? = null
    private val known = HashMap<String, T>()
    private val watchers = LinkedHashSet<() -> Unit>()

    /** The sandbox the page stood on when it last spoke: the only one of which everything it said is true now. */
    var spoken: String? = null
        private set

    /** What stays worth showing with the page gone from the sandbox: what is only true while it looks is left out. */
    protected abstract fun kept(told: T): T

    abstract fun written(told: T): String

    /** What [written] wrote and what the page posts alike; the empty telling for words that are neither. */
    abstract fun read(text: String): T

    fun load(context: Context) {
        prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
    }

    fun of(sandbox: String): T = known.getOrPut(sandbox) { prefs?.getString(sandbox, null)?.let(::read) ?: nothing }

    fun heard(sandbox: String, told: T) {
        val before = of(sandbox)
        spoken?.takeIf { it != sandbox }?.let { left -> known[left] = kept(of(left)) }
        val moved = spoken != sandbox
        spoken = sandbox
        known[sandbox] = told
        val keep = kept(told)
        if (keep != kept(before)) prefs?.edit()?.putString(sandbox, written(keep))?.apply()
        if (moved || told != before) tell()
    }

    /** Signed out: the next person's sandboxes are not these. */
    open fun forget() {
        known.clear()
        spoken = null
        prefs?.edit()?.clear()?.apply()
        tell()
    }

    /** Calls [changed] after each change, until the answer is called. */
    fun observe(changed: () -> Unit): () -> Unit {
        watchers.add(changed)
        return { watchers.remove(changed) }
    }

    protected fun tell() = watchers.toList().forEach { it() }
}
