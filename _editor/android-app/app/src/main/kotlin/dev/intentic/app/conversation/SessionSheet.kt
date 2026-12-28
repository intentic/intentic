package dev.intentic.app.conversation

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.board.CardWords
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.AutoApproveMark
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.NotifyLevel
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeSessionDefaultsInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestArchiveInner
import dev.intentic.app.core.RequestAutoApproveInner
import dev.intentic.app.core.RequestDiscardInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestNotifyInner
import dev.intentic.app.core.RequestReactInner
import dev.intentic.app.core.RequestRenameInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestSetAutoLandInner
import dev.intentic.app.core.RequestSetProceedInner
import dev.intentic.app.core.RequestStopFamilyInner
import dev.intentic.app.core.RequestStopWatchingInner
import dev.intentic.app.core.RequestTellWhenDoneInner
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.askTitle

/**
 * What the session's ⋮ opens: its whole title (the bar cuts it short) with a pen to rename it, the reactions, then what
 * can be done with it now (land, stop what goes on without the reader), how it behaves from here on, and its name,
 * filing away and discarding. As on the web's session menu a row is there only for a reader whose role reaches it
 * ([role]) and while it has something to do. A switch turns over in place; every other press closes the sheet and goes
 * to the core. What changed comes back with the board, so the next open of the sheet says it.
 */
class SessionSheet(
    private val activity: Activity,
    private val agent: String,
    role: String?,
    private val discarded: () -> Unit,
) {
    private val ui = Ui(activity)
    /** The web's `canShip`: maintainer and up, who land, discard, stop a family and mark auto-approve. */
    private val ships = SandboxSheet.atLeast(role, "maintainer")
    private val drives = SandboxSheet.atLeast(role, "collaborator")
    private val words = AppState.snapshot.words

    fun show(facts: SessionFacts, card: BoardCard?, defaults: OutcomeSessionDefaultsInner?, live: Boolean) {
        val sheet = Sheet(activity, null)
        fun press(action: () -> Unit): (Sheet.Row) -> Unit = {
            sheet.dismiss()
            action()
        }
        val named = facts.title?.takeIf { it.isNotBlank() }
        sheet.heading(named ?: activity.getString(words.untitledAgent), if (!drives) null else {
            ui.iconButton(R.drawable.ic_msg_edit, activity.getString(R.string.ui_action_rename)) {
                sheet.dismiss()
                askTitle(activity, named.orEmpty()) { send(Request.Rename(RequestRenameInner(agent, it))) }
            }
        })
        sheet.add(reactions(facts, sheet))
        if (ships && !facts.archived) now(sheet, facts, card, live, ::press)
        if (!facts.archived) onward(sheet, facts, defaults, ::press)
        sheet.divider()
        facts.branch?.let(CardWords::sessionName)?.let { name ->
            sheet.row(R.drawable.ic_session_code, activity.getString(R.string.agents_agents_view_copy_session_name), name, mono = true, onClick = press { copy(name) })
        }
        if (drives && facts.archived) {
            sheet.row(R.drawable.ic_msg_rewind, activity.getString(R.string.ui_action_restore), activity.getString(R.string.agents_agent_session_menu_puts_back_on_board),
                tint = R.color.link, ink = R.color.link, onClick = press { send(Request.Restore(RequestRestoreInner(listOf(agent)))) })
        } else if (drives) {
            sheet.row(R.drawable.ic_session_archive, activity.getString(R.string.agents_agent_session_menu_archive),
                hint(live, R.string.agents_agent_session_menu_branch_diff_conversation_kept),
                enabled = !live, onClick = press { send(Request.Archive(RequestArchiveInner(listOf(agent)))) })
        }
        if (ships) {
            sheet.row(R.drawable.ic_session_discard, activity.getString(words.discard),
                hint(live, R.string.agents_agent_session_menu_drops_agents_branch_worktree),
                tint = R.color.danger, ink = R.color.danger, enabled = !live, onClick = press { confirmDiscard(facts.diffFiles?.toInt() ?: 0) })
        }
        sheet.show()
    }

    // What a press that ends the conversation does to its branch, which a hands-off sandbox does not speak of; or that a turn
    // running now is waited for, in either.
    private fun hint(live: Boolean, branch: Int): String? =
        if (live) activity.getString(R.string.agents_words_wait_agent_turn_to) else activity.getString(branch).takeUnless { words.plain }

    // What there is to do now: land what it has written, and stop what goes on by itself.
    private fun now(sheet: Sheet, facts: SessionFacts, card: BoardCard?, live: Boolean, press: (() -> Unit) -> (Sheet.Row) -> Unit) {
        val pending = facts.diffFiles?.toInt() ?: 0
        if (pending > 0 && facts.status != "landed" && facts.status != "landing") {
            val again = facts.status == "conflict"
            sheet.row(
                R.drawable.ic_check,
                activity.getString(if (again) words.retryLand else words.land),
                when {
                    facts.writing -> activity.getString(R.string.agents_agent_session_menu_agent_still_writing_youll)
                    // Said in git's words alone: Accept again says as much by itself.
                    again -> activity.getString(R.string.agents_agent_session_menu_lands_if_conflicts_gone).takeUnless { words.plain }
                    live -> activity.getString(R.string.agents_agent_session_menu_applies_what_agent_written)
                    else -> activity.getString(R.string.agents_agent_session_menu_applies_change_s_to, pending.toString())
                },
                tint = R.color.success,
                onClick = press { if (facts.writing) confirmLand() else land() },
            )
        }
        if (card?.familyGoing == true) {
            sheet.row(R.drawable.ic_board_stop, activity.getString(R.string.agents_card_menu_stop_all), activity.getString(R.string.agents_card_menu_stop_all_hint),
                onClick = press { stopAll() })
        }
        if (card?.watching == true) {
            sheet.row(R.drawable.ic_board_unwatch, activity.getString(R.string.agents_words_stop_watching),
                onClick = press { send(Request.StopWatching(RequestStopWatchingInner(agent))) })
        }
    }

    // How it goes on from here: each a switch, so what it does and whether it does it are both read at once.
    private fun onward(sheet: Sheet, facts: SessionFacts, defaults: OutcomeSessionDefaultsInner?, press: (() -> Unit) -> (Sheet.Row) -> Unit) {
        sheet.divider()
        // The sandbox's own answer is no answer of the conversation's: choosing it, the conversation follows the sandbox again.
        fun own(on: Boolean, default: Boolean?): Boolean? = on.takeIf { it != default }
        // Not offered where neither the conversation nor the sandbox has said: a switch shows one of two answers.
        val lands = facts.autoLand ?: defaults?.landsByDefault
        if (ships && facts.branch != null && lands != null) {
            // A hands-off sandbox lands everything, so the web asks there what is kept out of it (`composerMore.ts`).
            val keeps = words.plain
            sheet.toggle(if (keeps) R.drawable.ic_branch else R.drawable.ic_session_land,
                activity.getString(if (keeps) R.string.chat_composer_more_plain_keep_separate else R.string.chat_composer_more_land_when_done),
                activity.getString(if (keeps) R.string.chat_composer_more_plain_keep_separate_note else R.string.chat_composer_more_land_when_done_note),
                on = lands != keeps) { on, back ->
                set(Request.SetAutoLand(RequestSetAutoLandInner(agent, own(on != keeps, defaults?.landsByDefault))), back)
            }
        }
        if (drives) {
            sheet.toggle(R.drawable.glyph_play, activity.getString(R.string.agents_agent_session_menu_proceed_without_asking), activity.getString(R.string.agents_agent_session_menu_proceed_hint),
                on = facts.proceed ?: defaults?.proceedsByDefault ?: false) { on, back ->
                set(Request.SetProceed(RequestSetProceedInner(agent, own(on, defaults?.proceedsByDefault))), back)
            }
        }
        if (ships) {
            // Followed from the conversation that started it, it is on whatever is pressed here: said, not offered.
            val inherited = facts.autoApprove == AutoApproveMark.Inherited
            sheet.toggle(R.drawable.ic_session_bolt, activity.getString(R.string.agents_auto_approve_mark),
                activity.getString(if (inherited) R.string.agents_auto_approve_inherited_hint else R.string.agents_auto_approve_mark_hint),
                on = facts.autoApprove != null) { on, back ->
                set(Request.AutoApprove(RequestAutoApproveInner(listOf(agent), on)), back)
            }.enabled = !inherited
        }
        facts.tellWhenDone?.let { asked ->
            sheet.toggle(R.drawable.glyph_check_circle, activity.getString(R.string.agents_agent_session_menu_tell_when_done), null, on = asked) { on, back ->
                set(Request.TellWhenDone(RequestTellWhenDoneInner(agent, on)), back)
            }
        }
        facts.notify?.let { level ->
            sheet.value(R.drawable.ic_session_bell, activity.getString(R.string.agents_agent_session_menu_notify_label), activity.getString(NOTIFY.first { it.first == level }.second.first),
                onClick = press { pickNotify(level, facts.notifyDefault) })
        }
    }

    // What of it reaches this reader: one answer of three, the current one ticked.
    private fun pickNotify(level: NotifyLevel, default: NotifyLevel) {
        val sheet = Sheet(activity, activity.getString(R.string.agents_agent_session_menu_notify_label))
        for ((each, words) in NOTIFY) {
            sheet.row(null, activity.getString(words.first), activity.getString(words.second), checked = level == each) {
                sheet.dismiss()
                if (each != level) send(Request.Notify(RequestNotifyInner(agent, each.takeIf { it != default })))
            }
        }
        sheet.show()
    }

    // The web's receipt for it (`familyStop.ts`): the agents and workflows it stopped, or that nothing was going.
    private fun stopAll() {
        Calls.send(Request.StopFamily(RequestStopFamilyInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) toast(outcome.content.message)
            if (outcome !is Outcome.FamilyStopped) return@send
            val agents = outcome.content.agents.toInt()
            val runs = outcome.content.runs.toInt()
            val stopped = listOfNotNull(
                activity.resources.getQuantityString(R.plurals.agents_family_stop_agents, agents, agents).takeIf { agents > 0 },
                activity.resources.getQuantityString(R.plurals.agents_family_stop_runs, runs, runs).takeIf { runs > 0 },
            )
            toast(if (stopped.isEmpty()) activity.getString(R.string.agents_family_stop_nothing) else activity.getString(R.string.agents_family_stop_stopped, stopped.joinToString(", ")))
        }
    }

    // 👍 and 👎 always, then whatever else people left, each a press that puts this reader's on or takes it off, and
    // a smiley for another.
    private fun reactions(facts: SessionFacts, sheet: Sheet): View {
        val row = ui.row().apply { setPadding(ui.dp(16), ui.dp(4), ui.dp(16), ui.dp(8)) }
        val shown = LinkedHashMap<String, Pair<Int, Boolean>>()
        for (emoji in STANDING) shown[emoji] = 0 to false
        for (reaction in facts.reactions) shown[reaction.emoji] = reaction.count.toInt() to reaction.mine
        for ((emoji, state) in shown) {
            val (count, mine) = state
            row.addView(chip(if (count > 0) "$emoji $count" else emoji, mine) {
                sheet.dismiss()
                send(Request.React(RequestReactInner(agent, emoji, on = !mine)))
            })
        }
        row.addView(ui.iconButton(R.drawable.ic_react_add, activity.getString(R.string.agents_agent_reactions_add_reaction)) {
            sheet.dismiss()
            pickReaction(shown.filterValues { it.second }.keys)
        })
        return android.widget.HorizontalScrollView(activity).apply {
            isHorizontalScrollBarEnabled = false
            addView(row)
        }
    }

    private fun chip(text: String, mine: Boolean, onClick: () -> Unit): TextView =
        ui.text(text, Ui.Type.ITEM).apply {
            gravity = Gravity.CENTER
            minimumHeight = ui.dp(40)
            minimumWidth = ui.dp(48)
            setPadding(ui.dp(12), 0, ui.dp(12), 0)
            background = ui.surface(if (mine) R.color.primary_tint else R.color.line_subtle, radius = 20, stroke = if (mine) R.color.accent else null)
            isSelected = mine
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, ui.dp(48)).apply { marginEnd = ui.dp(8) }
        }

    private fun pickReaction(worn: Set<String>) {
        val sheet = Sheet(activity, activity.getString(R.string.agents_agent_reactions_add_reaction))
        val row = ui.row().apply { setPadding(ui.dp(16), 0, ui.dp(16), ui.dp(8)) }
        for (emoji in PICKS) {
            row.addView(chip(emoji, emoji in worn) {
                sheet.dismiss()
                send(Request.React(RequestReactInner(agent, emoji, on = emoji !in worn)))
            })
        }
        sheet.add(android.widget.HorizontalScrollView(activity).apply { addView(row) })
        sheet.show()
    }

    private fun land() {
        Calls.send(Request.Land(RequestLandInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) {
                val refused = outcome.content.code == "LAND_REFUSED"
                toast(if (refused) "${activity.getString(R.string.agents_agent_status_land_conflict)}: ${outcome.content.message}" else outcome.content.message)
            }
        }
    }

    // The agent is still writing: landing now takes its work as it stands, which the person says yes to first.
    private fun confirmLand() {
        AlertDialog.Builder(activity)
            .setTitle(words.landWhileWorking)
            .setMessage(words.landWhileWorkingBody)
            .setPositiveButton(words.landAnyway) { _, _ -> land() }
            .setNegativeButton(R.string.ui_action_cancel, null)
            .show()
    }

    private fun confirmDiscard(files: Int) {
        val lead = activity.getString(words.discardBodyLead)
        val tail = activity.getString(words.discardBodyTail)
        AlertDialog.Builder(activity)
            .setTitle(words.discardHeader)
            .setMessage(activity.resources.getQuantityString(R.plurals.agents_agent_detail_discard_body, files, lead, files.toString(), tail))
            .setPositiveButton(words.discard) { _, _ ->
                Calls.send(Request.Discard(RequestDiscardInner(agent))) { outcome ->
                    if (outcome is Outcome.Failed) toast(outcome.content.message) else discarded()
                }
            }
            .setNegativeButton(R.string.ui_action_cancel, null)
            .show()
    }

    private fun copy(text: String) {
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.agents_agents_view_copy_session_name), text))
        // From Android 13 the system says what was copied itself.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) toast(activity.getString(R.string.ui_action_copied))
    }

    // A switch's answer: refused, it goes [back].
    private fun set(request: Request, back: () -> Unit) {
        Calls.send(request) { outcome ->
            if (outcome is Outcome.Failed) {
                back()
                toast(outcome.content.message)
            }
        }
    }

    private fun send(request: Request) {
        Calls.send(request) { outcome -> if (outcome is Outcome.Failed) toast(outcome.content.message) }
    }

    private fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private companion object {
        val STANDING = listOf("👍", "👎")
        val PICKS = listOf("🎉", "❤️", "🚀", "👀", "😄", "🙏", "✅", "🔥")
        val NOTIFY = listOf(
            NotifyLevel.All to (R.string.agents_agent_session_menu_notify_all to R.string.agents_agent_session_menu_notify_all_hint),
            NotifyLevel.Asks to (R.string.agents_agent_session_menu_notify_asks to R.string.agents_agent_session_menu_notify_asks_hint),
            NotifyLevel.Nothing to (R.string.agents_agent_session_menu_notify_none to R.string.agents_agent_session_menu_notify_none_hint),
        )
    }
}
