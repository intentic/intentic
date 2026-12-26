package dev.intentic.device.ui

import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.annotation.ColorInt
import androidx.annotation.ColorRes
import dev.intentic.device.R

/**
 * How the app carrying this library draws, so the phone's own screens look like the rest of it: its light or dark, its
 * inks, type, plates and buttons. What a screen holds and says is the library's ([Ui]); only its face is the app's. An
 * app that says nothing gets [PlainLook], Intentic Device's.
 */
interface Look {
    enum class Ink { CONTENT, MUTED, ACCENT, WARNING, DANGER }

    enum class Type {
        /** The screen's name in its bar. */
        PAGE,

        /** What a screen asks or says before anything else. */
        TITLE,

        /** Over a group of rows. */
        LABEL,

        /** A row's own words. */
        ROW,
        BODY,

        /** Under a row, beside it, or under a group. */
        NOTE,
        CODE,
    }

    enum class Tier {
        /** The one press a screen asks for. */
        ACCENT,
        BORING,

        /** Leave, cancel, undo: words with no plate. */
        QUIET,
    }

    /** Night or day over the phone's own setting, or null to follow it. */
    val night: Boolean? get() = null

    /** Moves on when the app's look changes: a screen drawn before that is made again as it is next shown. */
    val made: Int get() = 0

    /** What else [activity] wears over the phone's own configuration [base]: called before anything reads its resources. */
    fun dress(activity: ContextThemeWrapper, base: Configuration) = Unit

    /** What lies behind a screen, where it is more than the theme's background. */
    fun ground(activity: Activity) = Unit

    @ColorInt fun ink(context: Context, ink: Ink): Int

    /** The hairline between a group's rows. */
    @ColorInt fun line(context: Context): Int

    fun style(view: TextView, type: Type)

    fun button(context: Context, words: CharSequence, tier: Tier, press: () -> Unit): TextView

    /** A group's plate. */
    fun plate(context: Context): Drawable

    /** The press of a group's row, in the plate's shape: its [top] or [bottom] corners round where the row is first or last. */
    fun press(context: Context, top: Boolean, bottom: Boolean): Drawable

    /** A switch's face as it stands; its row is what is pressed. */
    fun mark(context: Context, on: Boolean): View

    /** A field to type into. */
    fun field(context: Context, hint: CharSequence): EditText = EditText(context).apply { this.hint = hint }
}

/** Intentic Device's own look: flat plates on a quiet ground, day and night as the phone is. */
object PlainLook : Look {
    private const val RADIUS = 16f

    override fun ink(context: Context, ink: Look.Ink): Int =
        context.getColor(
            when (ink) {
                Look.Ink.CONTENT -> R.color.device_content
                Look.Ink.MUTED -> R.color.device_muted
                Look.Ink.ACCENT -> R.color.device_accent
                Look.Ink.WARNING -> R.color.device_warning
                Look.Ink.DANGER -> R.color.device_danger
            },
        )

    override fun line(context: Context): Int = context.getColor(R.color.device_line)

    override fun style(view: TextView, type: Look.Type) {
        val (size, bold) = when (type) {
            Look.Type.PAGE -> 20f to true
            Look.Type.TITLE -> 20f to true
            Look.Type.LABEL -> 13f to true
            Look.Type.ROW -> 16f to false
            Look.Type.BODY -> 15f to false
            Look.Type.NOTE -> 13f to false
            Look.Type.CODE -> 12f to false
        }
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        view.typeface = if (type == Look.Type.CODE) Typeface.MONOSPACE else if (bold) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.DEFAULT
        view.setLineSpacing(0f, 1.1f)
    }

    override fun button(context: Context, words: CharSequence, tier: Look.Tier, press: () -> Unit): TextView =
        TextView(context).apply {
            text = words
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setTextColor(
                context.getColor(
                    when (tier) {
                        Look.Tier.ACCENT -> R.color.device_on_accent
                        Look.Tier.BORING -> R.color.device_content
                        Look.Tier.QUIET -> R.color.device_muted
                    },
                ),
            )
            minimumHeight = context.dp(48f).toInt()
            val face = when (tier) {
                Look.Tier.ACCENT -> R.color.device_accent
                Look.Tier.BORING -> R.color.device_wash
                Look.Tier.QUIET -> null
            }
            background = InsetDrawable(ripple(context, face?.let { context.round(it, 10f) }, context.round(android.R.color.white, 10f)), 0, context.dp(4f).toInt(), 0, context.dp(4f).toInt())
            val side = context.dp(if (tier == Look.Tier.QUIET) 8f else 16f).toInt()
            setPadding(side, context.dp(10f).toInt(), side, context.dp(10f).toInt())
            isClickable = true
            isFocusable = true
            setOnClickListener { press() }
        }

    override fun plate(context: Context): Drawable = context.round(R.color.device_card, RADIUS)

    override fun press(context: Context, top: Boolean, bottom: Boolean): Drawable {
        val t = if (top) context.dp(RADIUS) else 0f
        val b = if (bottom) context.dp(RADIUS) else 0f
        val mask = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadii = floatArrayOf(t, t, t, t, b, b, b, b)
        }
        return ripple(context, null, mask)
    }

    override fun mark(context: Context, on: Boolean): View = Mark(context, on)

    private fun ripple(context: Context, face: Drawable?, mask: Drawable) =
        RippleDrawable(ColorStateList.valueOf(context.getColor(R.color.device_press)), face, mask)

    private fun Context.dp(value: Float): Float = value * resources.displayMetrics.density

    private fun Context.round(@ColorRes fill: Int, radius: Float) =
        GradientDrawable().apply {
            setColor(getColor(fill))
            cornerRadius = dp(radius)
        }

    private class Mark(context: Context, private val on: Boolean) : View(context) {
        private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(if (on) R.color.device_accent else R.color.device_line) }
        private val thumb = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(if (on) R.color.device_on_accent else R.color.device_muted) }
        private val unit = resources.displayMetrics.density

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension((40 * unit).toInt(), (24 * unit).toInt())

        override fun onDraw(canvas: Canvas) {
            val radius = height / 2f
            canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, track)
            val end = on != (layoutDirection == LAYOUT_DIRECTION_RTL)
            canvas.drawCircle(if (end) width - radius else radius, radius, radius - 4 * unit, thumb)
        }
    }
}
