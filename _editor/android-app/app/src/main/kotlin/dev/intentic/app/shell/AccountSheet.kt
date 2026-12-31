package dev.intentic.app.shell

import android.app.Activity
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.board.Sheet
import dev.intentic.app.ui.Ui

/**
 * The account's sheet, from the board's avatar (redesign area 3): the web's account panel (`AccountPanel.vue`) as a
 * phone sheet, of the account's places ([AccountPlaces]) that More lists too. The shell keeps one and [prepare]s it while
 * the app is idle.
 */
class AccountSheet(activity: Activity, private val places: AccountPlaces) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private var email: String? = null
    private var drawn: Triple<String?, Int, Pair<PageShell.Start?, String?>>? = null

    init {
        places.observe(::fill)
    }

    fun prepare(email: String?) {
        this.email = email
        fill()
        sheet.prepare()
        places.count()
    }

    // The count is asked each time it comes up, as the web's panel asks.
    fun show(email: String?) {
        this.email = email
        fill()
        sheet.show()
        places.count()
    }

    private fun fill() {
        val next = Triple(email, places.deleted, places.told)
        if (next == drawn) return
        drawn = next
        sheet.clear()
        for (row in places.rows(email)) {
            // Whose account under its name; a count at the row's end.
            val whose = row.value.takeIf { it == email }
            val end = when {
                row.goes == AccountPlaces.Goes.OUT -> sheet.icon(R.drawable.glyph_external_link, R.color.subtle)
                row.value != null && whose == null -> ui.text(row.value, Ui.Type.META, R.color.subtle).apply {
                    fontFeatureSettings = "tnum"
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
                }
                else -> null
            }
            sheet.row(row.title, row.icon, hint = whose, end = end) { row.open() }
            row.described?.let { sheet.body.getChildAt(sheet.body.childCount - 1).contentDescription = "${row.title}, $it" }
        }
    }
}
