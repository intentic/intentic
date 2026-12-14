package dev.intentic.app.board

import android.app.Activity
import android.content.Context
import dev.intentic.app.R
import dev.intentic.app.core.Placement
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.web.WebActivity

/**
 * The sandbox switcher: a sheet up from the bottom listing every sandbox the account can open, the open one ticked,
 * each with the reader's role there, where it runs and whether it sleeps (the web's SandboxSwitcher and its Menu page's
 * Sandboxes); then Add sandbox, the web's own dialog in the WebView.
 */
class SandboxSheet(private val activity: Activity, private val pick: (SandboxRow) -> Unit) {
    fun show(sandboxes: List<SandboxRow>, open: String?) {
        val sheet = Sheet(activity)
        sheet.heading(activity.getString(R.string.sandbox_sandbox_switcher_sandboxes), allSandboxes(sheet))
        rows(sheet, sandboxes, open, activity, pick)
        sheet.show()
    }

    private fun allSandboxes(sheet: Sheet) =
        sheet.ui.iconButton(R.drawable.ic_board_grid, activity.getString(R.string.home_open)) {
            sheet.dismiss()
            WebActivity.open(activity, "/home", activity.getString(R.string.home_open))
        }.apply { setImageDrawable(sheet.ui.icon(R.drawable.ic_board_grid, R.color.muted)) }

    companion object {
        /** The sandbox rows, Add sandbox, and the setups left unfinished: the switcher's and the menu's alike. */
        fun rows(sheet: Sheet, sandboxes: List<SandboxRow>, open: String?, activity: Activity, pick: (SandboxRow) -> Unit) {
            for (sandbox in sandboxes.filter { !it.unfinished }) {
                val isOpen = sandbox.id == open
                val end = android.widget.LinearLayout(activity).apply {
                    gravity = android.view.Gravity.CENTER_VERTICAL
                    if (sandbox.shared) addView(sheet.pill(activity.getString(R.string.shared_shared)))
                    addView(sheet.icon(R.drawable.ic_check, R.color.accent).apply { visibility = if (isOpen) android.view.View.VISIBLE else android.view.View.INVISIBLE })
                }
                sheet.row(sandbox.name, hint = meta(activity, sandbox), ink = if (isOpen) R.color.link else R.color.content, end = end, selected = isOpen) {
                    if (!isOpen) pick(sandbox)
                }
            }
            sheet.row(activity.getString(R.string.sandbox_words_add_sandbox), R.drawable.ic_add) {
                WebActivity.open(activity, "/home?add=sandbox", activity.getString(R.string.sandbox_words_add_sandbox))
            }
            val unfinished = sandboxes.filter { it.unfinished }
            if (unfinished.isNotEmpty()) {
                sheet.heading(activity.getString(R.string.shared_unfinished_setup))
                for (sandbox in unfinished) {
                    val label = activity.getString(R.string.sandbox_words_finish_setting_up, sandbox.name)
                    sheet.row(label, end = sheet.icon(R.drawable.ic_board_chevron)) { WebActivity.open(activity, "/home", label) }
                }
            }
        }

        /** The row's second line: the reader's role there, where it runs, and whether it is asleep or starting. */
        fun meta(context: Context, sandbox: SandboxRow): String =
            listOfNotNull(
                role(context, sandbox.role),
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

        /** Where it runs, in the placement's long words (`placement.ts`), for the menu's open sandbox. */
        fun placement(context: Context, sandbox: SandboxRow): String {
            val detail = sandbox.placementDetail
            return when (sandbox.placement) {
                Placement.Cloud -> if (detail != null) context.getString(R.string.sandbox_placement_cloud_detail_region, detail) else context.getString(R.string.sandbox_placement_cloud_detail)
                Placement.Own -> if (detail != null) context.getString(R.string.sandbox_placement_own_detail_host, detail) else context.getString(R.string.sandbox_placement_own_detail)
                Placement.Shared -> context.getString(R.string.sandbox_placement_shared_detail)
            }
        }

        /** The tier's word as the web's Access page says it; one this build does not know, as the platform said it. */
        fun role(context: Context, tier: String): String =
            when (tier) {
                "owner" -> context.getString(R.string.sandbox_sandbox_access_word_owner)
                "maintainer" -> context.getString(R.string.sandbox_sandbox_access_maintainer)
                "writer" -> context.getString(R.string.sandbox_sandbox_access_writer)
                "collaborator" -> context.getString(R.string.sandbox_sandbox_access_collaborator)
                "viewer" -> context.getString(R.string.sandbox_sandbox_access_viewer)
                "guest" -> context.getString(R.string.sandbox_sandbox_access_guest)
                else -> tier
            }

        private val TIERS = listOf("guest", "viewer", "collaborator", "writer", "maintainer", "owner")

        /** The web's `tierAtLeast`. */
        fun atLeast(tier: String?, floor: String): Boolean = tier != null && TIERS.indexOf(tier) >= TIERS.indexOf(floor)
    }
}
