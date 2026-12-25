package dev.intentic.app.web

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.annotation.StringRes
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * What stands over the page while it has nothing of its own to show. [words] is what is true, for the ones a reader may
 * have to act on; [failed] ones stand until the page loads.
 */
internal enum class Veil(@StringRes val words: Int?, val failed: Boolean = false) {
    /** The look's canvas alone: a page already up moves under it in a moment. */
    PLAIN(null),

    LOADING(null),

    /** Still loading, for longer than it should: the reader may start it again. */
    SLOW(R.string.sandbox_wait_late),

    /** This phone has no network. */
    OFFLINE(R.string.sandbox_diagnosis_offline_title, failed = true),

    /** There is a network, and the web editor does not answer on it, or answers with a failure of its own. */
    UNREACHABLE(R.string.sandbox_diagnosis_platform_down_title, failed = true),

    /** The page itself keeps dying. */
    BROKEN(R.string.ui_await_couldnt_load, failed = true),
}

/**
 * The cover [WebHost] holds over the shared page, in the canvas of the look [context] wears: a mark that it is loading,
 * or what is wrong and the one way forward. It takes the presses meant for the page it hides, and is made again for each
 * screen that shows the page.
 */
@SuppressLint("ViewConstructor")
internal class WebCover(context: Context, retry: () -> Unit) : FrameLayout(context) {
    private val ui = Ui(context)
    private val spinner = ProgressBar(context).apply {
        isIndeterminate = true
        indeterminateTintList = ColorStateList.valueOf(ui.color(R.color.subtle))
        layoutParams = centred(ui.dp(28), ui.dp(28))
    }
    private val words = ui.text("", Ui.Type.LEAD).apply {
        gravity = Gravity.CENTER
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        layoutParams = centred().apply { topMargin = ui.dp(16) }
    }
    private val again = context.getString(R.string.ui_action_try_again)
    // Starting a load again that may still come is a tool; from a failure it is the way forward.
    private val wait = ui.button(again, Ui.Tier.BORING, onClick = retry).apply { layoutParams = centred().apply { topMargin = ui.dp(8) } }
    private val forward = ui.button(again, Ui.Tier.ACCENT, onClick = retry).apply { layoutParams = centred().apply { topMargin = ui.dp(8) } }

    init {
        setBackgroundColor(ui.color(R.color.canvas))
        isClickable = true
        addView(
            ui.column(spinner, words, wait, forward).apply { setPadding(ui.dp(24), 0, ui.dp(24), ui.dp(48)) },
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER),
        )
        wear(null)
    }

    /** Stands over the page saying [veil], or is gone for null. */
    fun wear(veil: Veil?) {
        visibility = if (veil == null) GONE else VISIBLE
        spinner.visibility = if (veil == Veil.LOADING || veil == Veil.SLOW) VISIBLE else GONE
        words.visibility = if (veil?.words == null) GONE else VISIBLE
        words.text = veil?.words?.let(context::getString).orEmpty()
        wait.visibility = if (veil == Veil.SLOW) VISIBLE else GONE
        forward.visibility = if (veil?.failed == true) VISIBLE else GONE
    }

    private fun centred(width: Int = LinearLayout.LayoutParams.WRAP_CONTENT, height: Int = LinearLayout.LayoutParams.WRAP_CONTENT) =
        LinearLayout.LayoutParams(width, height).apply { gravity = Gravity.CENTER_HORIZONTAL }
}
