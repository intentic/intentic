package dev.intentic.app.conversation

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.text.InputFilter
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.core.AutoApproveMark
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
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.ui.Ui

/**
 * The session's actions, as the web's session menu on a phone: the reactions, Land now, Rename, the session's name to
 * copy, Refresh, how its work lands, whether it asks first, auto-approve, what reaches this reader, Archive or Restore,
 * and Discard. Each press closes the sheet and goes to the core; what changed comes back with the board, so the next
 * open of the sheet says it.
 */
class SessionSheet(
    private val activity: Activity,
    private val agent: String,
    private val refresh: () -> Unit,
    private val discarded: () -> Unit,
) {
    private val ui = Ui(activity)

    fun show(facts: SessionFacts, defaults: OutcomeSessionDefaultsInner?, live: Boolean) {
        val sheet = Sheet(activity, activity.getString(R.string.agents_agent_detail_session))
        fun press(action: () -> Unit): (Sheet.Row) -> Unit = {
            sheet.dismiss()
            action()
        }
        sheet.add(reactions(facts, sheet))

        // Land now: what it would apply, or why it would ask first.
        val pending = facts.diffFiles?.toInt()
        val landed = facts.status == "landed" || pending == 0
        val landHint = when {
            facts.writing -> activity.getString(R.string.agents_agent_session_menu_agent_still_writing_youll)
            landed -> activity.getString(R.string.agents_agent_session_menu_already_in_workspace)
            live -> activity.getString(R.string.agents_agent_session_menu_applies_what_agent_written)
            pending != null -> activity.getString(R.string.agents_agent_session_menu_applies_change_s_to, pending.toString())
            else -> activity.getString(R.string.agents_agent_session_menu_applies_what_agent_written)
        }
        sheet.row(R.drawable.ic_check, activity.getString(R.string.agents_words_land_now), landHint, tint = R.color.success, enabled = !landed && !facts.archived,
            onClick = press { if (facts.writing) confirmLand() else land() })
        sheet.row(R.drawable.ic_msg_edit, activity.getString(R.string.ui_action_rename), onClick = press { rename(facts.title.orEmpty()) })
        facts.branch?.let { branch ->
            sheet.row(R.drawable.ic_session_code, activity.getString(R.string.agents_words_session_name), branch, mono = true, onClick = press { copy(branch) })
        }
        sheet.row(R.drawable.ic_session_refresh, activity.getString(R.string.ui_action_refresh), onClick = press(refresh))

        // How finished work lands: its own answer, else the sandbox's.
        val landsOn = facts.autoLand ?: (defaults?.landsByDefault ?: false)
        sheet.row(
            if (landsOn) R.drawable.ic_session_lock else R.drawable.ic_session_land,
            activity.getString(if (landsOn) R.string.agents_agent_session_menu_hold_work_on_branch else R.string.agents_agent_session_menu_land_automatically),
            activity.getString(if (landsOn) R.string.agents_agent_session_menu_finished_turns_land_into else R.string.agents_agent_session_menu_holding_finished_work_waits),
            tint = if (landsOn) R.color.subtle else R.color.link,
            enabled = !facts.archived,
            onClick = press {
                val next = !landsOn
                // The sandbox's own answer is no answer of its own: it follows the sandbox again.
                val own = if (defaults != null && next == defaults.landsByDefault) null else next
                send(Request.SetAutoLand(RequestSetAutoLandInner(agent, own)))
            },
        )
        val proceeds = facts.proceed ?: (defaults?.proceedsByDefault ?: false)
        sheet.row(
            if (proceeds) R.drawable.ic_session_pause else R.drawable.ic_session_bolt,
            activity.getString(if (proceeds) R.string.agents_agent_session_menu_ask_before_going_ahead else R.string.agents_agent_session_menu_proceed_without_asking),
            activity.getString(if (proceeds) R.string.agents_agent_session_menu_proceeding_hint else R.string.agents_agent_session_menu_proceed_hint),
            tint = if (proceeds) R.color.subtle else R.color.link,
            enabled = !facts.archived,
            onClick = press {
                val next = !proceeds
                val own = if (defaults != null && next == defaults.proceedsByDefault) null else next
                send(Request.SetProceed(RequestSetProceedInner(agent, own)))
            },
        )
        val approving = facts.autoApprove == AutoApproveMark.Own
        sheet.row(
            if (approving) R.drawable.ic_check else R.drawable.ic_session_bolt,
            activity.getString(if (approving) R.string.agents_auto_approve_unmark else R.string.agents_auto_approve_mark),
            activity.getString(
                when {
                    approving -> R.string.agents_auto_approve_unmark_hint
                    facts.autoApprove == AutoApproveMark.Inherited -> R.string.agents_auto_approve_inherited_hint
                    else -> R.string.agents_auto_approve_mark_hint
                },
            ),
            tint = if (approving) R.color.subtle else R.color.warning,
            enabled = !facts.archived,
            onClick = press { send(Request.AutoApprove(RequestAutoApproveInner(listOf(agent), !approving))) },
        )

        // What of it reaches this reader: one answer of three, the current one ticked.
        facts.notify?.let { level ->
            sheet.section(activity.getString(R.string.agents_agent_session_menu_notify_label))
            for ((each, words) in NOTIFY) {
                sheet.row(R.drawable.ic_session_bell, activity.getString(words.first), activity.getString(words.second), checked = level == each, onClick = press {
                    if (each != level) send(Request.Notify(RequestNotifyInner(agent, if (each == facts.notifyDefault) null else each)))
                })
            }
        }

        if (facts.archived) {
            sheet.row(R.drawable.ic_msg_rewind, activity.getString(R.string.ui_action_restore), activity.getString(R.string.agents_agent_session_menu_puts_back_on_board),
                tint = R.color.link, ink = R.color.link, onClick = press { send(Request.Restore(RequestRestoreInner(listOf(agent)))) })
        } else {
            sheet.row(R.drawable.ic_session_archive, activity.getString(R.string.agents_agent_session_menu_archive),
                activity.getString(if (live) R.string.agents_words_wait_agent_turn_to else R.string.agents_agent_session_menu_branch_diff_conversation_kept),
                enabled = !live, onClick = press { send(Request.Archive(RequestArchiveInner(listOf(agent)))) })
        }
        sheet.row(R.drawable.ic_session_discard, activity.getString(R.string.ui_action_discard),
            activity.getString(if (live) R.string.agents_words_wait_agent_turn_to else R.string.agents_agent_session_menu_drops_agents_branch_worktree),
            tint = R.color.danger, ink = R.color.danger, enabled = !live, onClick = press { confirmDiscard(facts.diffFiles?.toInt() ?: 0) })
        sheet.show()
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
        ui.text(text, 15f, 500, R.color.content).apply {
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
            .setTitle(R.string.views_vocabulary_land_while_agent_working)
            .setMessage(R.string.views_vocabulary_agent_still_writing_landing)
            .setPositiveButton(R.string.views_vocabulary_land_anyway) { _, _ -> land() }
            .setNegativeButton(R.string.ui_action_cancel, null)
            .show()
    }

    private fun rename(title: String) {
        val field = ui.field(activity.getString(R.string.agents_words_agent_title)).apply {
            setText(title)
            setSelection(text.length)
            filters = arrayOf(InputFilter.LengthFilter(TITLE_MAX))
        }
        val frame = android.widget.FrameLayout(activity).apply {
            setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0)
            addView(field)
        }
        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.ui_action_rename)
            .setView(frame)
            .setPositiveButton(R.string.ui_action_save) { _, _ ->
                val named = field.text.toString().trim()
                if (named.isNotEmpty() && named != title) send(Request.Rename(RequestRenameInner(agent, named)))
            }
            .setNegativeButton(R.string.ui_action_cancel, null)
            .create()
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dialog.show()
        field.requestFocus()
    }

    private fun confirmDiscard(files: Int) {
        val lead = activity.getString(R.string.views_vocabulary_delete_agents_branch_worktree)
        val tail = activity.getString(R.string.views_vocabulary_conversations_isolated_history_go)
        AlertDialog.Builder(activity)
            .setTitle(R.string.views_vocabulary_discard_agents_work)
            .setMessage(activity.resources.getQuantityString(R.plurals.agents_agent_detail_discard_body, files, lead, files.toString(), tail))
            .setPositiveButton(R.string.ui_action_discard) { _, _ ->
                Calls.send(Request.Discard(RequestDiscardInner(agent))) { outcome ->
                    if (outcome is Outcome.Failed) toast(outcome.content.message) else discarded()
                }
            }
            .setNegativeButton(R.string.ui_action_cancel, null)
            .show()
    }

    private fun copy(text: String) {
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.agents_words_session_name), text))
        toast(activity.getString(R.string.ui_action_copied))
    }

    private fun send(request: Request) {
        Calls.send(request) { outcome -> if (outcome is Outcome.Failed) toast(outcome.content.message) }
    }

    private fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private companion object {
        const val TITLE_MAX = 80
        val STANDING = listOf("👍", "👎")
        val PICKS = listOf("🎉", "❤️", "🚀", "👀", "😄", "🙏", "✅", "🔥")
        val NOTIFY = listOf(
            NotifyLevel.All to (R.string.agents_agent_session_menu_notify_all to R.string.agents_agent_session_menu_notify_all_hint),
            NotifyLevel.Asks to (R.string.agents_agent_session_menu_notify_asks to R.string.agents_agent_session_menu_notify_asks_hint),
            NotifyLevel.Nothing to (R.string.agents_agent_session_menu_notify_none to R.string.agents_agent_session_menu_notify_none_hint),
        )
    }
}
