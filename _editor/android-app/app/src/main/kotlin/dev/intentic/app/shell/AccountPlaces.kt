package dev.intentic.app.shell

import android.app.Activity
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request

/**
 * The account's own places (redesign area 3; 3b put them in More too), as the web's account panel (`AccountPanel.vue`)
 * lists them: Account (its page's own name) with whose it is, a first run's checklist once put away and the phone the
 * reader carries for somebody else while the page tells of them ([PageShells]), Recently deleted while a deleted sandbox
 * can still come back, the community, and Sign out. The avatar's sheet and More's Account group draw the same [rows], each in its own
 * face. How many sandboxes can come back is asked of the platform once for both, each time either comes up, as the web's
 * panel asks; a new count redraws both.
 */
class AccountPlaces(private val activity: Activity, private val place: (path: String, title: String) -> Unit, private val signOut: () -> Unit) {
    /** Where a row's press goes: a page in the app, a page outside it, or nowhere, since it does something here. */
    enum class Goes { IN, OUT, ACTS }

    /** One place: its words, its glyph, the value beside them (whose account, how many), what TalkBack hears for it, and its press. */
    class Row(val title: String, val icon: Int, val goes: Goes, val value: String? = null, val described: String? = value, val open: () -> Unit)

    private val listeners = ArrayList<() -> Unit>()

    /** How many deleted sandboxes can come back, as the platform last said; Recently deleted shows while it is above 0. */
    var deleted = 0
        private set

    fun rows(email: String?): List<Row> {
        val account = activity.getString(R.string.shell_words_account)
        val rows = arrayListOf(Row(account, R.drawable.glyph_user, Goes.IN, email) { place(ACCOUNT, account) })
        val (start, phones) = told
        if (start?.press != null) {
            rows += Row(start.label, R.drawable.glyph_list_check, Goes.IN) {
                PageShells.press(start.press)
                place(start.path, start.label)
            }
        }
        if (phones != null) {
            val title = activity.getString(R.string.phone_rules_door_yours)
            rows += Row(title, R.drawable.glyph_mobile, Goes.IN) { place(phones, title) }
        }
        if (deleted > 0) {
            val title = activity.getString(R.string.sandbox_words_recently_deleted)
            val described = activity.resources.getQuantityString(R.plurals.sandbox_recently_deleted_to_restore, deleted, deleted)
            rows += Row(title, R.drawable.glyph_trash, Goes.IN, deleted.toString(), described) { place("/deleted-sandboxes", title) }
        }
        rows += Row(activity.getString(R.string.community_row), R.drawable.glyph_discord, Goes.OUT) {
            CustomTabsIntent.Builder().build().launchUrl(activity, Uri.parse(COMMUNITY_DISCORD_URL))
        }
        rows += Row(activity.getString(R.string.shell_words_sign_out), R.drawable.glyph_sign_out, Goes.ACTS, open = signOut)
        return rows
    }

    /** What the page tells that is a row here: another is another list. */
    val told: Pair<PageShell.Start?, String?> get() = PageShells.now?.start?.takeIf { it.press != null } to PageShells.phones

    /** [listener] runs when the rows change: a new count. */
    fun observe(listener: () -> Unit) {
        listeners += listener
    }

    /** Asks the platform again: a sandbox deleted on another screen is a row at once. */
    fun count() {
        ask { count ->
            if (count == deleted) return@ask
            deleted = count
            listeners.forEach { it() }
        }
    }

    companion object {
        private const val ACCOUNT = "/settings"

        // _tools/constants COMMUNITY_DISCORD_URL.
        private const val COMMUNITY_DISCORD_URL = "https://discord.gg/3veuzYp32T"

        /** How the count is asked: of the platform through the core (`Request.DeletedSandboxes`); the preview stands one in. */
        var ask: (answered: (Int) -> Unit) -> Unit = { answered ->
            Calls.send(Request.DeletedSandboxes) { outcome ->
                (outcome as? Outcome.Deleted)?.content?.count?.toInt()?.let(answered)
            }
        }
    }
}
