package dev.intentic.app.board

import android.app.Activity
import android.content.Context
import android.text.TextUtils
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.core.Placement
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.shell.countBadge
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.ui.Ui

/**
 * The sandbox sheet (redesign area 3, the mock's Sandboxes sheet): every sandbox the account can open, each its logo,
 * its name with Shared on one shared with the reader, and one line of where it runs (asleep while it sleeps); at its end
 * what waits there for the reader, or the open one's tick, it raised out of the sheet. A setup left unfinished says so in
 * the warning's ink and opens Home, which finishes it. Add, at the top, is the web's own Add sandbox dialog. The shell
 * keeps one and [prepare]s it while the app is idle; a showing with nothing changed builds no row.
 */
class SandboxSheet(
    private val activity: Activity,
    private val pick: (SandboxRow) -> Unit,
    private val place: (path: String, title: String) -> Unit,
) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private var drawn: Triple<List<SandboxRow>, String?, List<SandboxWaiting>>? = null

    /** Built ahead, for the first press: its window, and its rows as they stand. */
    fun prepare(sandboxes: List<SandboxRow>, open: String?, waiting: List<SandboxWaiting>) {
        fill(sandboxes, open, waiting)
        sheet.prepare()
    }

    fun show(sandboxes: List<SandboxRow>, open: String?, waiting: List<SandboxWaiting>) {
        fill(sandboxes, open, waiting)
        sheet.show()
    }

    fun dismiss() = sheet.dismiss()

    private fun fill(sandboxes: List<SandboxRow>, open: String?, waiting: List<SandboxWaiting>) {
        val next = Triple(sandboxes, open, waiting)
        if (next == drawn) return
        drawn = next
        sheet.clear()
        sheet.title(activity.getString(R.string.sandbox_sandbox_switcher_sandboxes), addButton())
        val needs = waiting.associate { it.sandbox to (it.needsYou?.toInt() ?: 0) }
        for (sandbox in sandboxes) {
            val isOpen = sandbox.id == open
            val row = row(sandbox, isOpen, needs[sandbox.id] ?: 0)
            sheet.add(row, selected = isOpen) {
                when {
                    sandbox.unfinished -> place("/home", activity.getString(R.string.sandbox_words_finish_setting_up, sandbox.name))
                    !isOpen -> pick(sandbox)
                }
            }
        }
    }

    // The mock's `boring sm` Add: the boring plate 28 tall inside a finger's 48, its plus before its word.
    private fun addButton(): TextView {
        val label = activity.getString(R.string.sandbox_words_add_sandbox)
        return ui.button(activity.getString(R.string.ui_action_add), Ui.Tier.BORING) {
            sheet.dismiss()
            place("/home?add=sandbox", label)
        }.apply {
            contentDescription = label
            setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_plus, R.color.button_boring_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
            compoundDrawablePadding = ui.dp(6)
            background = ui.press(ui.buttonFace(Ui.Tier.BORING), Ui.BUTTON_RADIUS, insetY = 10)
            setPadding(ui.dp(10), 0, ui.dp(10), 0)
        }
    }

    private fun row(sandbox: SandboxRow, isOpen: Boolean, waiting: Int): View {
        val name = ui.text(sandbox.name, Ui.Type.ITEM).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val top = ui.row(name).apply { if (sandbox.shared) addView(tag(activity.getString(R.string.shared_shared))) }
        val line = if (sandbox.unfinished) {
            ui.text(activity.getString(R.string.shared_unfinished_setup), Ui.Type.META, R.color.warning)
        } else {
            ui.text(where(activity, sandbox), Ui.Type.META, R.color.muted).apply {
                val glyph = if (sandbox.placement == Placement.Cloud) R.drawable.glyph_cloud else R.drawable.glyph_desktop
                setCompoundDrawablesRelative(ui.icon(glyph, R.color.muted).apply { setBounds(0, 0, ui.dp(12), ui.dp(12)) }, null, null, null)
                compoundDrawablePadding = ui.dp(5)
            }
        }
        line.maxLines = 1
        line.ellipsize = TextUtils.TruncateAt.END
        val texts = ui.column(top, line).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(12) }
        }
        val end: View? = when {
            isOpen -> glyph(R.drawable.glyph_check, R.color.accent, 18)
            sandbox.unfinished -> glyph(R.drawable.glyph_chevron_right, R.color.faint, 16)
            waiting > 0 -> countBadge(ui, waiting).apply {
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, ui.dp(18)).apply { marginStart = ui.dp(8) }
            }
            else -> null
        }
        return ui.row(sandboxLogo(ui, sandbox.name, sandbox.logo), texts).apply {
            end?.let(::addView)
            minimumHeight = ui.dp(56)
            setPadding(ui.dp(18), ui.dp(8), ui.dp(20), ui.dp(8))
            contentDescription = listOfNotNull(
                sandbox.name,
                activity.getString(R.string.shared_shared).takeIf { sandbox.shared },
                line.text,
                waiting.takeIf { it > 0 && !isOpen }?.let { activity.resources.getQuantityString(R.plurals.agents_agents_view_waiting_in_sandbox, it, it.toString(), sandbox.name) },
            ).joinToString(", ")
        }
    }

    // The mock's `.tag`: a word in a ringed pill beside the name.
    private fun tag(text: String): TextView =
        ui.text(text, TAG, R.color.muted).apply {
            setPadding(ui.dp(7), ui.dp(1), ui.dp(7), ui.dp(1))
            background = ui.surface(R.color.overlay, radius = 999, stroke = R.color.line_strong)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) }
        }

    private fun glyph(drawable: Int, tint: Int, size: Int): View =
        ImageView(activity).apply {
            setImageDrawable(ui.icon(drawable, tint))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(size), ui.dp(size)).apply { marginStart = ui.dp(8) }
        }

    companion object {
        private val TAG = Ui.Type(11f, 500, 1.3f)

        /**
         * The row's one line: where it runs (the machine's name first for one of the reader's own), and whether it is
         * asleep, starting or not answering.
         */
        fun where(context: Context, sandbox: SandboxRow): String =
            listOfNotNull(
                sandbox.placementDetail.takeIf { sandbox.placement == Placement.Own },
                context.getString(
                    when (sandbox.placement) {
                        Placement.Cloud -> R.string.sandbox_placement_cloud_label
                        Placement.Own -> R.string.sandbox_placement_own_label
                        Placement.Shared -> R.string.sandbox_placement_shared_label
                    },
                ),
                when {
                    sandbox.asleep -> context.getString(R.string.sandbox_sandbox_switcher_asleep_short)
                    sandbox.hostedState == "starting" -> context.getString(R.string.sandbox_sandbox_switcher_starting)
                    sandbox.hostedState == "down" -> context.getString(R.string.sandbox_sandbox_switcher_not_answering)
                    else -> null
                },
            ).joinToString(" · ")

        /** Where it runs, in the placement's long words (`placement.ts`), for More's open sandbox. */
        fun placement(context: Context, sandbox: SandboxRow): String {
            val detail = sandbox.placementDetail
            return when (sandbox.placement) {
                Placement.Cloud -> if (detail != null) context.getString(R.string.sandbox_placement_cloud_detail_region, detail) else context.getString(R.string.sandbox_placement_cloud_detail)
                Placement.Own -> if (detail != null) context.getString(R.string.sandbox_placement_own_detail_host, detail) else context.getString(R.string.sandbox_placement_own_detail)
                Placement.Shared -> context.getString(R.string.sandbox_placement_shared_detail)
            }
        }

        private val TIERS = listOf("guest", "viewer", "collaborator", "writer", "maintainer", "owner")

        /** The web's `tierAtLeast`. */
        fun atLeast(tier: String?, floor: String): Boolean = tier != null && TIERS.indexOf(tier) >= TIERS.indexOf(floor)
    }
}
