package dev.intentic.app.recovery

import android.content.Context
import android.view.Gravity
import android.view.View
import android.view.ViewTreeObserver
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * The way to the recovery keys kept here, from every place the app can be in when a PC will not unlock: This phone in More,
 * the assistant's menu, and, where there is no menu, the sign-in screen and an account with no sandbox. Each shows it only
 * while this phone keeps a key (or keys it can no longer open, which the screen then says).
 */
object KeysPress {
    /** Whether there is anything to lead to. */
    fun shown(context: Context): Boolean = KeptKeys.on(context).count() != 0

    /** How many are kept, as a row's value; empty when they cannot be counted. */
    fun count(context: Context): String = KeptKeys.on(context).count()?.toString().orEmpty()

    fun open(context: Context) = context.startActivity(RecoveryKeyActivity.intent(context))

    /** A screen's own press for it: quiet words with the key's glyph, there while a key is kept, said again as the screen comes back. */
    fun on(ui: Ui): TextView =
        ui.button(ui.context.getString(R.string.recovery_keys_title), Ui.Tier.QUIET, glyph = R.drawable.glyph_key) { open(ui.context) }.apply {
            // As wide as its words, in the middle of the screen's column: a glyph at the far edge would stand apart from them.
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.CENTER_HORIZONTAL }
            val say = { visibility = if (shown(context)) View.VISIBLE else View.GONE }
            val back = ViewTreeObserver.OnWindowFocusChangeListener { focused -> if (focused) say() }
            say()
            // Back from the key's own screen, where one may have been kept or removed; held only while on the screen.
            addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(view: View) {
                    say()
                    view.viewTreeObserver.addOnWindowFocusChangeListener(back)
                }

                override fun onViewDetachedFromWindow(view: View) = view.viewTreeObserver.removeOnWindowFocusChangeListener(back)
            })
        }
}
