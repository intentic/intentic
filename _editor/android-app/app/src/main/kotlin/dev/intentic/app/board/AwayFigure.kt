package dev.intentic.app.board

import android.annotation.SuppressLint
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.graphics.ColorUtils
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * Who answers while you are gone, drawn: a question goes to the agents (or is kept for you, as the guardrails say), a
 * permission comes to you, in the amber a waiting card's press wears. Two captions a side is all it says, as on the web
 * (`AwayFigure.vue`).
 */
@SuppressLint("ViewConstructor")
class AwayFigure(private val ui: Ui) : LinearLayout(ui.context) {
    private val questions = Path(R.drawable.glyph_question_circle, R.string.agents_board_away_questions)
    private val permissions = Path(R.drawable.glyph_shield, R.string.agents_board_away_permissions)

    init {
        orientation = HORIZONTAL
        addView(questions.view, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        addView(View(context).apply { setBackgroundColor(ui.color(R.color.line_subtle)) }, LayoutParams(ui.dp(1), LayoutParams.MATCH_PARENT))
        addView(permissions.view, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        permissions.to(you = true, R.string.agents_board_away_wait_for_you)
    }

    /** Whether a question is saved for the reader rather than decided by the agent that would have asked it. */
    fun show(savesQuestions: Boolean) =
        questions.to(you = savesQuestions, if (savesQuestions) R.string.agents_board_away_saved_for_you else R.string.agents_board_away_agents_decide)

    /** One side: what is asked, an arrow, and who answers it, over the two in words. One stop for TalkBack. */
    private inner class Path(@DrawableRes asks: Int, @StringRes private val what: Int) {
        private val who = ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_INSIDE }
        private val then: TextView = ui.text("", Ui.Type.BODY.weighted(500)).apply { gravity = Gravity.CENTER_HORIZONTAL }
        val view: LinearLayout = ui.column(
            ui.row(glyph(asks, 24, R.color.muted), glyph(R.drawable.glyph_arrow_right, 14, R.color.subtle), who).apply {
                gravity = Gravity.CENTER
                (getChildAt(1).layoutParams as LayoutParams).run {
                    marginStart = ui.dp(10)
                    marginEnd = ui.dp(10)
                }
                who.layoutParams = LayoutParams(ui.dp(DISC), ui.dp(DISC))
            },
            ui.spaced(ui.text(context.getString(what), Ui.Type.META, R.color.subtle).apply { gravity = Gravity.CENTER_HORIZONTAL }, top = 12),
            ui.spaced(then, top = 2),
        ).apply {
            setPadding(ui.dp(8), 0, ui.dp(8), 0)
            isFocusable = true
        }

        fun to(you: Boolean, @StringRes said: Int) {
            who.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(if (you) ui.color(R.color.warning_tint) else ColorUtils.setAlphaComponent(ui.color(R.color.content), QUIET))
            }
            who.setImageDrawable(ui.icon(if (you) R.drawable.glyph_user else R.drawable.glyph_robot, if (you) R.color.warning else R.color.content))
            who.setPadding(ui.dp(12), ui.dp(12), ui.dp(12), ui.dp(12))
            then.setText(said)
            view.contentDescription = "${context.getString(what)}: ${context.getString(said)}"
        }

        private fun glyph(@DrawableRes drawable: Int, size: Int, @ColorRes ink: Int) = ImageView(context).apply {
            setImageDrawable(ui.icon(drawable, ink))
            layoutParams = LayoutParams(ui.dp(size), ui.dp(size))
        }
    }

    private companion object {
        const val DISC = 48
        /** The web's `bg-content/8`. */
        const val QUIET = 20
    }
}
