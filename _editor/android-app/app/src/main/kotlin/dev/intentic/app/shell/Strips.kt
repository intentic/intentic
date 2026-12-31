package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.Chronometer
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import dev.intentic.app.R
import dev.intentic.app.call.OnCall
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost

/** One line over a screen, on the overlay's face: 48 tall at least, a gap from the window's sides and from the next. */
internal fun stripRow(ui: Ui, vararg parts: View): LinearLayout = ui.row(*parts).apply {
    setPadding(ui.dp(14), 0, ui.dp(4), 0)
    minimumHeight = ui.dp(48)
    background = ui.press(ui.surface(R.color.overlay, radius = STRIP_CORNER, stroke = R.color.line_strong), STRIP_CORNER.toFloat())
}

internal fun FrameLayout.holdStrip(ui: Ui, row: View) {
    setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(4))
    addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
    visibility = View.GONE
}

internal fun stripWords(ui: Ui): TextView = ui.text("", Ui.Type.ITEM, R.color.muted).apply {
    isSingleLine = true
    ellipsize = TextUtils.TruncateAt.END
    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(10) }
}

/** What the strip is, in the full ink, and what more there is to say of it. */
internal fun stripSaid(ui: Ui, title: String, more: String?, @ColorRes ink: Int = R.color.content): CharSequence = SpannableStringBuilder(title).apply {
    setSpan(ForegroundColorSpan(ui.color(ink)), 0, length, 0)
    more?.let { append("  ").append(it.replace('\n', ' ')) }
}

internal const val STRIP_CORNER = 14

/**
 * The sandbox hears or sees one of the reader's computers: the red light a microphone wears while it is on, which one,
 * and Stop (the web rail's `ListeningTile.vue`). Over the page's screens too, as the page draws no rail in the app.
 */
@SuppressLint("ViewConstructor")
class SensingStrip(activity: Activity, private val ui: Ui) : FrameLayout(activity) {
    private val words = stripWords(ui)
    private val stop = ui.button("", Ui.Tier.BORING) { shown?.press?.let { PageShells.press(it.id) } }
    private var shown: PageShell.Sensing? = null

    init {
        holdStrip(ui, stripRow(ui, ui.dot(R.color.danger, DOT), words, stop))
    }

    fun show(sensing: PageShell.Sensing?) {
        if (sensing == shown) return
        shown = sensing
        visibility = if (sensing == null) View.GONE else View.VISIBLE
        if (sensing == null) return
        words.text = sensing.failure?.let { stripSaid(ui, it, null, R.color.danger) } ?: stripSaid(ui, sensing.title, sensing.what)
        stop.visibility = if (sensing.press == null) View.GONE else View.VISIBLE
        stop.text = sensing.press?.label
        stop.isEnabled = !sensing.busy
        stop.alpha = if (sensing.busy) BUSY else 1f
    }

    private companion object {
        const val DOT = 10
        const val BUSY = 0.5f
    }
}

/** The call the page is in, while it is out of sight (`CallLine.vue`): with whom, how long, a press back to it, and Hang up. */
@SuppressLint("ViewConstructor")
class CallStrip(private val activity: Activity, private val ui: Ui) : FrameLayout(activity) {
    private val words = stripWords(ui)
    private val clock = Chronometer(activity).apply {
        ui.style(this, Ui.Type.META)
        setTextColor(ui.color(R.color.muted))
        fontFeatureSettings = "tnum"
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val row = stripRow(
        ui,
        ui.dot(R.color.success, DOT),
        words,
        clock,
        ui.iconButton(R.drawable.glyph_phone_down, activity.getString(R.string.calls_hang_up)) { OnCall.hangUp() }.apply {
            setImageDrawable(ui.icon(R.drawable.glyph_phone_down, R.color.fill_content))
            // A finger's 48 with its plate 36 inside.
            background = ui.press(GradientDrawable().apply { setColor(ui.color(R.color.danger_fill)); cornerRadius = ui.px(18f) }, 18f, insetX = 6, insetY = 6)
            setPadding(ui.dp(15), ui.dp(15), ui.dp(15), ui.dp(15))
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            layoutParams = LinearLayout.LayoutParams(ui.dp(48), ui.dp(48)).apply { marginStart = ui.dp(6) }
        },
    )
    private var shown: OnCall.Call? = null

    init {
        holdStrip(ui, row)
        row.setOnClickListener { WebHost.at?.let { WebActivity.open(activity, it) } }
    }

    fun show(call: OnCall.Call?) {
        if (call == shown) return
        shown = call
        visibility = if (call == null) View.GONE else View.VISIBLE
        if (call == null) return clock.stop()
        val name = call.name.ifEmpty { activity.getString(R.string.app_name) }
        words.text = stripSaid(ui, name, null)
        clock.base = SystemClock.elapsedRealtime() - (System.currentTimeMillis() - call.since)
        clock.start()
        row.contentDescription = "$name, ${activity.getString(R.string.calls_open)}"
    }

    private companion object {
        const val DOT = 10
    }
}
