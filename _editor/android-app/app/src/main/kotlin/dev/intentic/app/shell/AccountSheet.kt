package dev.intentic.app.shell

import android.app.Activity
import android.text.TextUtils
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.board.Sheet
import dev.intentic.app.ui.Ui

/**
 * The account's sheet, from the board's avatar (redesign area 3): the web's account panel (`AccountPanel.vue`) as a
 * phone sheet. Whose account it is heads it, as words; then the account's places ([AccountPlaces], which More lists
 * too: Settings, Recently deleted while a deleted sandbox can still come back, the community), and Sign out. The shell
 * keeps one and [prepare]s it while the app is idle.
 */
class AccountSheet(
    private val activity: Activity,
    private val places: AccountPlaces,
    private val signOut: () -> Unit,
) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private var email: String? = null
    private var picture: String? = null
    private var drawn: Triple<String?, String?, Int>? = null

    init {
        places.observe(::fill)
    }

    fun prepare(email: String?, picture: String?) {
        this.email = email
        this.picture = picture
        fill()
        sheet.prepare()
        places.count()
    }

    // The count is asked each time it comes up, as the web's panel asks.
    fun show(email: String?, picture: String?) {
        this.email = email
        this.picture = picture
        fill()
        sheet.show()
        places.count()
    }

    private fun fill() {
        val next = Triple(email, picture, places.deleted)
        if (next == drawn) return
        drawn = next
        sheet.clear()
        sheet.body.addView(who())
        for (row in places.rows()) {
            val end = when {
                row.count != null -> ui.text(row.count.toString(), Ui.Type.META, R.color.subtle).apply {
                    fontFeatureSettings = "tnum"
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
                }
                row.outward -> sheet.icon(R.drawable.glyph_external_link, R.color.subtle)
                else -> null
            }
            sheet.row(row.title, row.icon, end = end) { row.open() }
            row.described?.let { sheet.body.getChildAt(sheet.body.childCount - 1).contentDescription = "${row.title}, $it" }
        }
        sheet.row(activity.getString(R.string.shell_words_sign_out), R.drawable.glyph_sign_out) { signOut() }
    }

    // Whose account: the avatar and the address, as words rather than a press (the panel's first row).
    private fun who(): View {
        val face = ImageView(activity).apply {
            setImageDrawable(AvatarFace(ui).apply { picture(this@AccountSheet.picture) })
            scaleType = ImageView.ScaleType.CENTER
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(30), ui.dp(30)).apply { marginEnd = ui.dp(12) }
        }
        val address = ui.text(email.orEmpty(), Ui.Type.ITEM).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.MIDDLE
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        return ui.row(face, address).apply {
            minimumHeight = ui.dp(52)
            setPadding(ui.dp(15), ui.dp(4), ui.dp(20), ui.dp(8))
            contentDescription = "${activity.getString(R.string.shell_words_account)}, ${email.orEmpty()}"
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
    }
}
