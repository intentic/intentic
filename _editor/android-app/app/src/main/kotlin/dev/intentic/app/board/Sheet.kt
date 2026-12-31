package dev.intentic.app.board

import android.app.Activity
import android.app.Dialog
import android.graphics.drawable.Drawable
import android.text.TextUtils
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.annotation.ColorRes
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.SheetFrame
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox

/**
 * A sheet up from the bottom of the screen: the board's menus (a card's long press, the sandbox sheet, the account's)
 * as the web draws its phone menus. A plain Dialog rather than Material's bottom sheet, which would bring the Material
 * Components theme with it. Rows are 48dp at least and each one TalkBack stop; headings are headings. One the shell
 * keeps is [prepare]d while the app is idle and [clear]ed for its next rows, so its first press builds no window.
 */
class Sheet(private val activity: Activity) {
    val ui = Ui(activity)
    private val dialog = Dialog(activity)
    private var prepared = false
    val body: LinearLayout = ui.column(ui.handle()).apply { setPadding(0, 0, 0, ui.dp(24)) }
    // Where the next row goes: the sheet's end, or a part of it kept for rows that come later ([part]).
    private var into = body

    /** A part of the sheet at this place, empty until [fill]ed, for rows not known as it opens. */
    fun part(): LinearLayout = ui.column().also(body::addView)

    /** Draws [rows] into [part], in place of what it held. */
    fun fill(part: LinearLayout, rows: Sheet.() -> Unit) {
        part.removeAllViews()
        into = part
        rows()
        into = body
    }

    /** The sheet's name, as its first row: the mock's `.sh-title`, with what sits at its end (Add). */
    fun title(text: CharSequence, end: View? = null): Sheet {
        val label = ui.text(text, Ui.Type.HEADER).apply {
            ViewCompat.setAccessibilityHeading(this, true)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        body.addView(
            ui.row(label).apply {
                end?.let(::addView)
                minimumHeight = ui.dp(48)
                setPadding(ui.dp(20), ui.dp(4), ui.dp(16), ui.dp(4))
            },
        )
        return this
    }

    /**
     * A row drawn by its owner (a sandbox with its logo and badge), made a press as [row]'s are: raised when
     * [selected], the sheet shut before [onClick] runs.
     */
    fun add(view: View, selected: Boolean = false, onClick: () -> Unit): Sheet {
        body.addView(pressable(view, selected, onClick))
        return this
    }

    /** Every row gone but the handle, for the next showing's. */
    fun clear(): Sheet {
        if (body.childCount > 1) body.removeViews(1, body.childCount - 1)
        return this
    }

    /** Its window built and its face drawn, without showing it: the shell does this while the app is idle. */
    fun prepare() {
        if (prepared) return
        prepared = true
        body.background = ui.sheetFace()
        dialog.setContentView(SheetFrame(activity, 1f, shut = dialog::dismiss).apply { addView(ScrollView(activity).apply { addView(body) }) })
        dialog.window?.let { ui.sheetWindow(it, body) }
    }

    val showing: Boolean get() = dialog.isShowing

    fun heading(text: CharSequence, end: View? = null): Sheet {
        val label = ui.text(text, Ui.Type.LABEL, R.color.muted).apply {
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
            ui.text(text, Ui.Type.META, R.color.muted).apply {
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
    ): Sheet = row(label, icon?.let { ui.icon(it, iconInk) }, hint, ink, end, selected, onClick)

    /** One whose icon is drawn already: the web's own, which come as strokes rather than as the app's drawables. */
    fun row(label: CharSequence, icon: Drawable?, hint: CharSequence?, @ColorRes ink: Int, end: View?, selected: Boolean, onClick: () -> Unit): Sheet {
        val texts = ui.column(
            ui.text(label, if (selected) Ui.Type.ITEM.weighted(600) else Ui.Type.ITEM, ink).apply {
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            },
        ).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            hint?.let { addView(ui.text(it, Ui.Type.META, R.color.muted)) }
        }
        val row = ui.row().apply {
            if (icon != null) {
                addView(
                    ImageView(activity).apply {
                        setImageDrawable(icon)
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
        }
        into.addView(pressable(row, selected, onClick))
        return this
    }

    private fun pressable(row: View, selected: Boolean, onClick: () -> Unit): View =
        row.apply {
            // The picked one is raised out of the sheet (the web's "a picked thing is raised"): the open sandbox.
            background = if (selected) ui.press(ui.raisedFace(), 14f, insetX = 8, insetY = 2) else ui.ripple()
            isClickable = true
            isFocusable = true
            isSelected = selected
            setOnClickListener {
                dialog.dismiss()
                onClick()
            }
        }

    fun divider(): Sheet {
        if (into === body && body.childCount <= 1) return this
        into.addView(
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
        ui.text(text, Ui.Type.LABEL, ink).apply {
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
        prepare()
        dialog.showOverSandbox(activity)
    }
}
