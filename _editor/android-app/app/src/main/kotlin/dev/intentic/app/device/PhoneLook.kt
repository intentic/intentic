package dev.intentic.app.device

import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.ContextThemeWrapper
import android.view.View
import android.widget.EditText
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.conversation.SwitchMark
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import dev.intentic.device.ui.Look

/** The phone's own screens (`:device`, `:control`) in this app's look: its inks, type, group plates and buttons, as More's. */
object PhoneLook : Look {
    private const val GROUP_RADIUS = 18f

    override val night: Boolean? get() = Looks.night

    override val made: Int get() = Looks.generation

    override fun dress(activity: ContextThemeWrapper, base: Configuration) = Looks.apply(activity, base)

    override fun ground(activity: Activity) = Ui(activity).ground(activity)

    override fun ink(context: Context, ink: Look.Ink): Int =
        context.getColor(
            when (ink) {
                Look.Ink.CONTENT -> R.color.content
                Look.Ink.MUTED -> R.color.muted
                Look.Ink.ACCENT -> R.color.accent
                Look.Ink.WARNING -> R.color.warning
                Look.Ink.DANGER -> R.color.danger
            },
        )

    override fun line(context: Context): Int = context.getColor(R.color.line_subtle)

    override fun style(view: TextView, type: Look.Type) =
        Ui(view.context).style(
            view,
            when (type) {
                Look.Type.PAGE -> Ui.Type.PAGE_TITLE
                Look.Type.TITLE -> Ui.Type.QUESTION
                Look.Type.LABEL -> Ui.Type.LABEL
                Look.Type.ROW -> Ui.Type.ITEM
                Look.Type.BODY -> Ui.Type.BODY
                Look.Type.NOTE -> Ui.Type.META
                Look.Type.CODE -> Ui.Type.CODE
            },
        )

    override fun button(context: Context, words: CharSequence, tier: Look.Tier, press: () -> Unit): TextView =
        Ui(context).button(
            words,
            when (tier) {
                Look.Tier.ACCENT -> Ui.Tier.ACCENT
                Look.Tier.BORING -> Ui.Tier.BORING
                Look.Tier.QUIET -> Ui.Tier.QUIET
            },
            onClick = press,
        )

    override fun plate(context: Context): Drawable =
        Ui(context).run {
            Plate(
                corners = FloatArray(4) { px(GROUP_RADIUS) },
                colors = intArrayOf(color(R.color.card_face_top), color(R.color.card_face_bottom)),
                angle = 145f,
                lip = color(R.color.card_lip),
                hair = px(1f),
                shadow = Shadow.of(context, Lift.CARD, GROUP_RADIUS, night),
            )
        }

    override fun press(context: Context, top: Boolean, bottom: Boolean): Drawable {
        val ui = Ui(context)
        val t = if (top) ui.px(GROUP_RADIUS) else 0f
        val b = if (bottom) ui.px(GROUP_RADIUS) else 0f
        val mask = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadii = floatArrayOf(t, t, t, t, b, b, b, b)
        }
        return RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), null, mask)
    }

    override fun mark(context: Context, on: Boolean): View = SwitchMark(Ui(context), on)

    override fun field(context: Context, hint: CharSequence): EditText = Ui(context).field(hint)
}
