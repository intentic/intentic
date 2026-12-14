package dev.intentic.app.board

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.annotation.ColorRes
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * A sheet up from the bottom of the screen: the board's menus (a card's long press, the ⋮ menu, the sandbox switcher)
 * as the web draws its phone menus. A plain Dialog rather than Material's bottom sheet, which would bring the Material
 * Components theme with it. Rows are 48dp at least and each one TalkBack stop; headings are headings.
 */
class Sheet(private val activity: Activity) {
    val ui = Ui(activity)
    private val dialog = Dialog(activity)
    val body: LinearLayout = ui.column().apply { setPadding(0, ui.dp(8), 0, ui.dp(24)) }

    fun heading(text: CharSequence, end: View? = null): Sheet {
        val label = ui.text(text, 13f, 600, R.color.muted).apply {
            ViewCompat.setAccessibilityHeading(this, true)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        body.addView(
            ui.row(label).apply {
                end?.let(::addView)
                minimumHeight = ui.dp(40)
                setPadding(ui.dp(20), ui.dp(12), ui.dp(8), ui.dp(4))
            },
        )
        return this
    }

    /** Words that are not a press: the signed-in address at the top of the menu. */
    fun note(text: CharSequence): Sheet {
        body.addView(
            ui.text(text, 14f, 500, R.color.muted).apply {
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.MIDDLE
                setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(8))
            },
        )
        return this
    }

    /**
     * A press: its icon, its label and the hint under it, and what sits at its end (a pill, a tick, a chevron). The
     * sheet shuts before [onClick] runs, so a press that opens a screen or a dialog opens it over the board.
     */
    fun row(
        label: CharSequence,
        icon: Int? = null,
        hint: CharSequence? = null,
        @ColorRes ink: Int = R.color.content,
        @ColorRes iconInk: Int = R.color.muted,
        end: View? = null,
        selected: Boolean = false,
        onClick: () -> Unit,
    ): Sheet {
        val texts = ui.column(
            ui.text(label, 16f, if (selected) 600 else 500, ink).apply {
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            },
        ).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            hint?.let { addView(ui.text(it, 13f, 400, R.color.muted)) }
        }
        val row = ui.row().apply {
            if (icon != null) {
                addView(
                    ImageView(activity).apply {
                        setImageDrawable(ui.icon(icon, iconInk))
                        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                        layoutParams = LinearLayout.LayoutParams(ui.dp(20), ui.dp(20)).apply { marginEnd = ui.dp(16) }
                        scaleType = ImageView.ScaleType.FIT_CENTER
                    },
                )
            }
            addView(texts)
            end?.let(::addView)
            minimumHeight = ui.dp(52)
            setPadding(ui.dp(20), ui.dp(8), ui.dp(16), ui.dp(8))
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            isSelected = selected
            setOnClickListener {
                dialog.dismiss()
                onClick()
            }
        }
        body.addView(row)
        return this
    }

    fun divider(): Sheet {
        if (body.childCount == 0) return this
        body.addView(
            View(activity).apply {
                setBackgroundColor(ui.color(R.color.line_subtle))
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(1)).apply {
                    setMargins(0, ui.dp(6), 0, ui.dp(6))
                }
            },
        )
        return this
    }

    /** A small pill at a row's end: "Shared", a placement. */
    fun pill(text: CharSequence, @ColorRes ink: Int = R.color.muted, @ColorRes wash: Int = R.color.overlay): View =
        ui.text(text, 12f, 600, ink).apply {
            setPadding(ui.dp(8), ui.dp(2), ui.dp(8), ui.dp(2))
            background = ui.surface(wash, radius = 999, stroke = R.color.line_subtle)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ui.dp(8)
            }
        }

    fun icon(drawable: Int, @ColorRes tint: Int = R.color.muted): View =
        ImageView(activity).apply {
            setImageDrawable(ui.icon(drawable, tint))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(20), ui.dp(20)).apply { marginStart = ui.dp(8) }
        }

    fun dismiss() = dialog.dismiss()

    fun show() {
        body.background = GradientDrawable().apply {
            setColor(ui.color(R.color.overlay))
            val radius = ui.dp(16).toFloat()
            cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
        }
        dialog.setContentView(ScrollView(activity).apply { addView(body) })
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM)
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setWindowAnimations(android.R.style.Animation_InputMethod)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        }
        dialog.show()
    }
}
