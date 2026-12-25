package dev.intentic.app.board

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.text.InputFilter
import android.view.Gravity
import android.widget.GridLayout
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import dev.intentic.app.core.AutoApproveMark
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAutoApproveInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestReactInner
import dev.intentic.app.core.RequestRenameInner
import dev.intentic.app.core.RequestStopFamilyInner
import dev.intentic.app.core.RequestStopWatchingInner

/** What a card's menu reaches beyond the card's own presses: the board files cards away and says receipts. */
interface MenuHost : CardActs {
    /** The reader may mark auto-approve here (maintainer and up). */
    val canAutoApprove: Boolean

    fun archive(ids: List<String>)

    /**
     * Archives one card, asking first when agents ride in its tray, which go with it (`familyArchive.ts`); [cancelled]
     * runs when the reader keeps it.
     */
    fun archiveCard(card: BoardCard, cancelled: () -> Unit = {})

    fun restore(ids: List<String>)

    /** A receipt along the board's foot, with an Undo when [undo] is given. */
    fun say(text: String, undo: (() -> Unit)? = null)
}

/**
 * A card's long press, by the web's phone menu's conditions (`cardMenu.ts`, `agentMenu.ts`) and in three groups: what is
 * done with the card (Land now, Rename, Add reaction, Copy session name), with the work under it (Stop everything, Stop
 * watching, Auto-approve everything), and Archive or Restore. No Open chat, which is the card's own press. Each acts
 * through the core by the agent's id, so the conversation's own menu sends the same requests.
 */
class CardMenu(private val activity: Activity, private val host: MenuHost) {
    fun show(card: BoardCard) {
        val sheet = Sheet(activity)
        val title = card.title?.takeIf { it.isNotBlank() } ?: activity.getString(R.string.agents_agent_status_untitled_agent)
        sheet.heading(title)
        if (host.canShip && !card.archived && card.status == "ready") {
            sheet.row(activity.getString(R.string.agents_words_land_now), R.drawable.ic_check) { confirmLand(card) }
        }
        if (!card.archived) {
            sheet.row(activity.getString(R.string.ui_action_rename), R.drawable.ic_board_pencil) { rename(card) }
            sheet.row(activity.getString(R.string.agents_agent_reactions_add_reaction), R.drawable.ic_board_smile) { react(card) }
        }
        card.branch?.let { branch ->
            sheet.row(activity.getString(R.string.agents_agents_view_copy_session_name), R.drawable.ic_board_code) { copy(CardWords.sessionName(branch)) }
        }
        val stopAll = card.familyGoing && !card.archived
        val marks = host.canAutoApprove && !card.archived
        if (stopAll || card.watching || marks) sheet.divider()
        if (stopAll) {
            sheet.row(activity.getString(R.string.agents_card_menu_stop_all), R.drawable.ic_board_stop, activity.getString(R.string.agents_card_menu_stop_all_hint)) {
                stopFamily(card)
            }
        }
        if (card.watching) {
            sheet.row(activity.getString(R.string.agents_words_stop_watching), R.drawable.ic_board_unwatch) {
                Calls.send(Request.StopWatching(RequestStopWatchingInner(agent = card.id))) { outcome -> failed(outcome)?.let { host.say(it) } }
            }
        }
        if (marks) {
            val on = card.autoApprove != AutoApproveMark.Own
            val hint = when {
                !on -> R.string.agents_auto_approve_unmark_hint
                card.autoApprove == AutoApproveMark.Inherited -> R.string.agents_auto_approve_inherited_hint
                else -> R.string.agents_auto_approve_mark_hint
            }
            sheet.row(
                activity.getString(if (on) R.string.agents_auto_approve_mark else R.string.agents_auto_approve_unmark),
                R.drawable.ic_board_bolt,
                activity.getString(hint),
            ) {
                Calls.send(Request.AutoApprove(RequestAutoApproveInner(agents = listOf(card.id), on = on))) { outcome ->
                    if (outcome is Outcome.Failed) host.say(activity.getString(R.string.agents_auto_approve_failed))
                }
            }
        }
        if (card.archived || card.canArchive) sheet.divider()
        if (card.archived) {
            sheet.row(activity.getString(R.string.ui_action_restore), R.drawable.ic_board_restore) { host.restore(listOf(card.id)) }
        } else if (card.canArchive) {
            sheet.row(activity.getString(R.string.agents_agents_view_archive), R.drawable.ic_board_archive) { host.archiveCard(card) }
        }
        sheet.show()
    }

    /** Land asks first on a phone (AgentsView's ConfirmDialog): it writes into the reader's files. */
    fun confirmLand(card: BoardCard) {
        val name = card.title?.takeIf { it.isNotBlank() } ?: activity.getString(R.string.agents_agents_view_this_agent)
        val files = card.diffFiles?.toInt()?.takeIf { it > 0 }?.let { activity.resources.getQuantityString(R.plurals.agents_agents_view_land_confirm_files, it, it) }
        AlertDialog.Builder(activity)
            .setTitle(R.string.agents_agents_view_land_confirm_title)
            .setMessage(listOfNotNull(activity.getString(R.string.agents_agents_view_land_confirm_body, name), files).joinToString(" "))
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(R.string.agents_words_land_now) { _, _ ->
                Calls.send(Request.Land(RequestLandInner(agent = card.id))) { outcome ->
                    if (outcome is Outcome.Failed) host.say(activity.getString(R.string.agents_agent_status_couldnt_land, outcome.content.message))
                }
            }
            .show()
    }

    private fun rename(card: BoardCard) {
        val ui = dev.intentic.app.ui.Ui(activity)
        val field = ui.field(activity.getString(R.string.agents_words_agent_title)).apply {
            setText(card.title.orEmpty())
            filters = arrayOf(InputFilter.LengthFilter(MAX_TITLE))
            setSelection(text.length)
        }
        val frame = android.widget.FrameLayout(activity).apply {
            setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0)
            addView(field)
        }
        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.ui_action_rename)
            .setView(frame)
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(R.string.ui_action_save) { _, _ ->
                val title = field.text.toString().trim()
                if (title.isNotEmpty() && title != card.title) {
                    Calls.send(Request.Rename(RequestRenameInner(agent = card.id, title = title))) { outcome -> failed(outcome)?.let { host.say(it) } }
                }
            }
            .create()
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dialog.show()
        field.requestFocus()
    }

    // The web's picker grid (`reactions.ts` PICKER_EMOJI): the vocabulary, since nothing here takes a typed emoji.
    private fun react(card: BoardCard) {
        val sheet = Sheet(activity)
        val ui = sheet.ui
        sheet.heading(activity.getString(R.string.agents_agent_reactions_add_reaction))
        val mine = card.reactions.filter { it.mine }.map { it.emoji }.toSet()
        // As many 48dp cells as the sheet's width holds (eight on the web's popover; seven on a 360dp phone).
        val width = activity.resources.configuration.screenWidthDp - 24
        val grid = GridLayout(activity).apply {
            columnCount = (width / 48).coerceIn(4, 8)
            setPadding(ui.dp(12), 0, ui.dp(12), 0)
        }
        // Emoji newer than the phone's font (🫠 🫡 🫶 before Android 13) would draw as empty boxes: left out there.
        val font = android.graphics.Paint()
        for (emoji in PICKER.filter(font::hasGlyph)) {
            grid.addView(
                ui.text(emoji, Ui.Type.EMOJI).apply {
                    gravity = Gravity.CENTER
                    minWidth = ui.dp(48)
                    minHeight = ui.dp(48)
                    background = if (emoji in mine) ui.surface(R.color.primary_tint, radius = 12) else ui.ripple()
                    isClickable = true
                    contentDescription = emoji
                    setOnClickListener {
                        sheet.dismiss()
                        Calls.send(Request.React(RequestReactInner(agent = card.id, emoji = emoji, on = emoji !in mine))) { outcome ->
                            failed(outcome)?.let { host.say(it) }
                        }
                    }
                },
                GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED, 1f), GridLayout.spec(GridLayout.UNDEFINED, 1f)),
            )
        }
        sheet.body.addView(grid)
        sheet.show()
    }

    private fun copy(name: String) {
        val clipboard = activity.getSystemService(ClipboardManager::class.java) ?: return
        clipboard.setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.agents_agents_view_copy_session_name), name))
        // Android 13 and later confirm a copy themselves; before that the app says it.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            Toast.makeText(activity, R.string.ui_action_copied, Toast.LENGTH_SHORT).show()
        }
    }

    // Stop everything's receipt (`familyStop.ts` stoppedWords): the agents and workflows it stopped, or that nothing was going.
    private fun stopFamily(card: BoardCard) {
        Calls.send(Request.StopFamily(RequestStopFamilyInner(agent = card.id))) { outcome ->
            when (outcome) {
                is Outcome.FamilyStopped -> {
                    val agents = outcome.content.agents.toInt()
                    val runs = outcome.content.runs.toInt()
                    val parts = listOfNotNull(
                        activity.resources.getQuantityString(R.plurals.agents_family_stop_agents, agents, agents).takeIf { agents > 0 },
                        activity.resources.getQuantityString(R.plurals.agents_family_stop_runs, runs, runs).takeIf { runs > 0 },
                    )
                    host.say(
                        if (parts.isEmpty()) activity.getString(R.string.agents_family_stop_nothing)
                        else activity.getString(R.string.agents_family_stop_stopped, parts.joinToString(", ")),
                    )
                }
                else -> failed(outcome)?.let { host.say(it) }
            }
        }
    }

    private fun failed(outcome: Outcome): String? = (outcome as? Outcome.Failed)?.content?.message

    private companion object {
        const val MAX_TITLE = 80
        val PICKER = listOf(
            "👍", "👎", "❤️", "🎉", "🚀", "👀", "🔥", "✅", "❌", "⚠️", "🛑", "🚧", "🤔", "💡", "🐛", "🧪",
            "🧹", "🔒", "📦", "📈", "📉", "⏳", "⏱️", "💸", "💯", "🙏", "🙌", "👏", "🤝", "💪", "👌", "🤞",
            "😄", "😂", "🥳", "😅", "😬", "😭", "🤯", "🫠", "🫡", "🤖", "🧠", "🎯", "⚡", "✨", "🪄", "⭐",
            "🔧", "🔨", "🧩", "📌", "📝", "🔍", "🗑️", "♻️", "🍀", "☕", "🌙", "🏁", "🥇", "📊", "🔗", "🫶",
        )
    }
}
