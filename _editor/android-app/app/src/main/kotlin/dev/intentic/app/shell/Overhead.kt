package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.annotation.ColorInt
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.call.OnCall
import dev.intentic.app.core.AlertStands
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebHost
import kotlin.math.ceil

/**
 * One of the app's screens under what stands over every one of them, as the web's frame stands over its pages: the call
 * the page is in ([CallStrip]), a computer of the reader's being heard or seen ([SensingStrip]), an agent's alert
 * ([AlertStrip]). A strip pushes the screen down rather than covering its head, so while one is up it is
 * the strips that keep clear of the status bar.
 */
@SuppressLint("ViewConstructor")
class Overhead(private val activity: Activity, ui: Ui) : LinearLayout(activity) {
    private val call = CallStrip(activity, ui)
    private val sensing = SensingStrip(activity, ui)
    private val alert = AlertStrip(activity, ui)
    private val strips = LinearLayout(activity).apply {
        orientation = VERTICAL
        for (strip in listOf(call, sensing, alert)) addView(strip)
    }
    private val body = FrameLayout(activity)
    private val watching = ArrayList<() -> Unit>()

    init {
        orientation = VERTICAL
        addView(strips, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(body, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        strips.visibility = View.GONE
        ViewCompat.setOnApplyWindowInsetsListener(strips) { view, insets ->
            val bars = insets.getInsets(BARS)
            view.setPadding(bars.left, bars.top, bars.right, 0)
            insets
        }
        ViewCompat.setOnApplyWindowInsetsListener(body) { _, insets -> if (strips.visibility == View.GONE) insets else untopped(insets) }
    }

    fun show(view: View) {
        body.removeAllViews()
        body.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        val snapshots = AppState.watch { render() }
        watching.add { snapshots.close() }
        watching.add(AlertDesk.observe(::render))
        watching.add(WebHost.observeShown(::render))
        watching.add(PageShells.observe(::render))
        watching.add(OnCall.observe(::render))
    }

    override fun onDetachedFromWindow() {
        watching.forEach { it() }
        watching.clear()
        super.onDetachedFromWindow()
    }

    private fun render() {
        // The page on screen says its call and an alert itself.
        val page = WebHost.isShown
        call.show(if (page) null else OnCall.call)
        sensing.show(PageShells.now?.sensing)
        alert.show(if (page) null else AlertDesk.front(AppState.snapshot.barCounts?.alerts.orEmpty()))
        val up = (0 until strips.childCount).any { strips.getChildAt(it).visibility == View.VISIBLE }
        if (up == (strips.visibility == View.VISIBLE)) return
        strips.visibility = if (up) View.VISIBLE else View.GONE
        requestApplyInsets()
    }

    private fun untopped(insets: WindowInsetsCompat): WindowInsetsCompat {
        val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
        val without = WindowInsetsCompat.Builder(insets)
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.NONE)
            .setInsets(WindowInsetsCompat.Type.captionBar(), Insets.NONE)
            .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of(cutout.left, 0, cutout.right, cutout.bottom))
        // Before Android 11 the cutout is read from its own object, whichever side it is on.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) without.setDisplayCutout(null)
        return without.build()
    }

    private companion object {
        val BARS = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    }
}

/**
 * An agent's alert over a screen, in the one line the web's card folds to: who, their words, and how much of its time is
 * left. A press opens the page whose card answers it.
 */
@SuppressLint("ViewConstructor")
class AlertStrip(private val activity: Activity, private val ui: Ui) : FrameLayout(activity) {
    private val ages = AgeText(activity)
    private val mark = piece(18)
    private val words = stripWords(ui)
    private val ring = ClockRing(ui).apply { layoutParams = LinearLayout.LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(10) } }
    private val left = ui.text("", Ui.Type.META.weighted(500)).apply {
        fontFeatureSettings = "tnum"
        isSingleLine = true
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) }
    }
    private val row = stripRow(ui, mark, words, ring, left, piece(14).apply {
        setImageDrawable(ui.icon(R.drawable.glyph_chevron_right, R.color.muted))
        layoutParams = LinearLayout.LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(8) }
    })
    private val tick = Runnable(::tell)
    private var shown: AlertFront? = null

    init {
        row.setPadding(ui.dp(14), ui.dp(8), ui.dp(12), ui.dp(8))
        row.setOnClickListener { shown?.let { AlertDesk.open(activity, it) } }
        holdStrip(ui, row)
    }

    fun show(front: AlertFront?) {
        if (front == shown) return
        shown = front
        visibility = if (front == null) View.GONE else View.VISIBLE
        removeCallbacks(tick)
        if (front == null) return
        val row = front.row
        val open = row.stands == AlertStands.Open
        val failed = row.stands == AlertStands.Failed
        mark.setImageDrawable(ui.icon(if (failed) R.drawable.glyph_exclamation_circle else R.drawable.glyph_bell, if (failed) R.color.warning else if (open) R.color.link else R.color.muted))
        words.text = if (row.stands == AlertStands.Missed) {
            activity.resources.getQuantityString(R.plurals.alerts_missed_title, front.missed, front.missed)
        } else {
            stripSaid(ui, row.title, row.says)
        }
        for (part in listOf(ring, left)) part.visibility = if (open) View.VISIBLE else View.GONE
        this.row.contentDescription = if (open) null else words.text
        if (open) tell()
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(tick)
        super.onDetachedFromWindow()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (shown?.row?.stands == AlertStands.Open) tell()
    }

    private fun tell() {
        val row = shown?.row ?: return
        val clock = AlertClock.of(row, System.currentTimeMillis())
        val said = if (clock.leftMs > AlertClock.SECONDS_UNDER_MS) {
            ages.elapsed(ceil(clock.leftMs / 60_000.0).toLong() * 60)
        } else {
            val seconds = ceil(clock.leftMs / 1000.0).toInt()
            "%d:%02d".format(seconds / 60, seconds % 60)
        }
        if (left.text.toString() != said) left.text = said
        left.setTextColor(ui.color(if (clock.late) R.color.warning else R.color.content))
        ring.show(clock.part, ui.color(if (clock.late) R.color.warning else R.color.accent))
        this.row.contentDescription = "${words.text}, ${activity.getString(R.string.alerts_card_left, said)}"
        removeCallbacks(tick)
        if (clock.leftMs > 0) postDelayed(tick, TICK_MS)
    }

    private fun piece(side: Int) = ImageView(activity).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(ui.dp(side), ui.dp(side))
    }

    /** What is left of a time as an arc from the top, over a faint whole (the kit's ProgressRing). */
    private class ClockRing(ui: Ui) : View(ui.context) {
        private val stroke = ui.px(2f)
        private val rail = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            color = ui.color(R.color.line_strong)
        }
        private val arc = Paint(rail).apply { strokeCap = Paint.Cap.ROUND }
        private val box = RectF()
        private var degrees = 0f

        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        fun show(part: Float, @ColorInt ink: Int) {
            // A step nobody sees is no frame.
            val next = ceil(part * STEPS) * 360f / STEPS
            if (next == degrees && arc.color == ink) return
            degrees = next
            arc.color = ink
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            val edge = stroke / 2
            box.set(edge, edge, width - edge, height - edge)
            canvas.drawOval(box, rail)
            canvas.drawArc(box, -90f, degrees, false, arc)
        }

        private companion object {
            const val STEPS = 60
        }
    }

    private companion object {
        const val TICK_MS = 1_000L
    }
}
