package dev.intentic.app.state

import android.content.Context
import androidx.annotation.StringRes
import dev.intentic.app.R

/**
 * What the app calls git's mechanisms and the agents behind them, by the sandbox's mode: plain words while it runs
 * hands-off, git's while it runs hands-on. The web's own table, `_editor/web/src/workbench/views/vocabulary.ts`, of
 * which this holds the rows the app says, by the same names and keys (`scripts/vocabulary.test.mjs` reads both); a view asks
 * it for one of them, never for a catalog key of either column. What the web says alike in both modes the app does too, from
 * the catalog: Discard and Try landing again in a session's menu, and why a land broke or was refused.
 * What the core words itself (the notices and steps of a conversation) it words by the same mode.
 */
enum class Vocabulary(
    @StringRes val agents: Int,
    @StringRes val workspace: Int,
    @StringRes val newAgent: Int,
    @StringRes val searchAgents: Int,
    @StringRes val searchAgentsHint: Int,
    /** What the New agent press says before anything is written; hands-on sandboxes ask for a task. */
    @StringRes val newAgentAsk: Int,
    /** What a conversation is called before its first message has named it. */
    @StringRes val untitledAgent: Int,
    @StringRes val renameAgent: Int,
    @StringRes val archiveAgent: Int,
    @StringRes val laneActiveEmpty: Int,
    @StringRes val land: Int,
    @StringRes val landing: Int,
    @StringRes val landed: Int,
    @StringRes val readyToLand: Int,
    @StringRes val couldntLand: Int,
    @StringRes val landWhileWorking: Int,
    @StringRes val landWhileWorkingBody: Int,
    @StringRes val landAnyway: Int,
    @StringRes val requestLand: Int,
    @StringRes val landRequested: Int,
    @StringRes val discard: Int,
    @StringRes val discardHeader: Int,
    @StringRes val discardBodyLead: Int,
    @StringRes val discardBodyTail: Int,
    @StringRes val review: Int,
    @StringRes val changes: Int,
    // The rest is not in the web's table: the composer's hints and presses, whose plain words stand beside their
    // git ones (`composerIntent.ts`, `composerSend.ts`, `composerControls.ts`, `composerMore.ts`).
    @StringRes val steer: Int,
    @StringRes val askAgain: Int,
    @StringRes val moreSettings: Int,
    @StringRes val stop: Int,
) {
    DEVELOPER(
        agents = R.string.shared_agents,
        workspace = R.string.shared_workspace,
        newAgent = R.string.chat_words_new_agent,
        searchAgents = R.string.agents_words_filter_by_messages,
        searchAgentsHint = R.string.agents_agents_view_filter_agents_by_messages,
        newAgentAsk = R.string.chat_words_new_agent_ask,
        untitledAgent = R.string.agents_agent_status_untitled_agent,
        renameAgent = R.string.agents_agent_card_rename_agent,
        archiveAgent = R.string.agents_agent_card_archive_agent,
        laneActiveEmpty = R.string.agents_agents_view_no_agents_working_start,
        land = R.string.agents_words_land_now,
        landing = R.string.agents_words_landing,
        landed = R.string.agents_agent_status_landed,
        readyToLand = R.string.agents_agent_status_ready_to_land,
        couldntLand = R.string.agents_agent_status_couldnt_land_chip,
        landWhileWorking = R.string.views_vocabulary_land_while_agent_working,
        landWhileWorkingBody = R.string.views_vocabulary_agent_still_writing_landing,
        landAnyway = R.string.views_vocabulary_land_anyway,
        requestLand = R.string.views_vocabulary_request_land,
        landRequested = R.string.views_vocabulary_land_requested,
        discard = R.string.ui_action_discard,
        discardHeader = R.string.views_vocabulary_discard_agents_work,
        discardBodyLead = R.string.views_vocabulary_delete_agents_branch_worktree,
        discardBodyTail = R.string.views_vocabulary_conversations_isolated_history_go,
        review = R.string.shared_review,
        changes = R.string.shared_changes,
        steer = R.string.chat_composer_intent_hint_steer,
        askAgain = R.string.chat_composer_intent_placeholder_edit,
        moreSettings = R.string.chat_chat_pane_more_composer_settings,
        stop = R.string.chat_composer_intent_stop_turn,
    ),
    MAKER(
        agents = R.string.views_plain_assistants,
        workspace = R.string.shared_files,
        newAgent = R.string.views_plain_new_conversation,
        searchAgents = R.string.views_plain_search_agents,
        searchAgentsHint = R.string.views_plain_search_agents_hint,
        newAgentAsk = R.string.chat_composer_intent_plain_placeholder_idle,
        untitledAgent = R.string.views_plain_untitled_conversation,
        renameAgent = R.string.views_plain_rename_conversation,
        archiveAgent = R.string.views_plain_archive_conversation,
        laneActiveEmpty = R.string.views_plain_lane_active_empty,
        land = R.string.views_vocabulary_accept,
        landing = R.string.views_vocabulary_accepting,
        landed = R.string.views_vocabulary_accepted,
        readyToLand = R.string.views_vocabulary_ready_to_accept,
        couldntLand = R.string.views_vocabulary_couldnt_accept,
        landWhileWorking = R.string.views_vocabulary_accept_while_assistant_still,
        landWhileWorkingBody = R.string.views_vocabulary_assistant_still_writing_accepting,
        landAnyway = R.string.views_vocabulary_accept_anyway,
        requestLand = R.string.views_vocabulary_ask_to_accept,
        landRequested = R.string.views_vocabulary_asked_to_accept,
        discard = R.string.views_vocabulary_throw_away,
        discardHeader = R.string.views_vocabulary_throw_away_draft,
        discardBodyLead = R.string.views_vocabulary_throw_away_assistants_draft,
        discardBodyTail = R.string.views_vocabulary_go,
        review = R.string.views_vocabulary_look,
        changes = R.string.views_vocabulary_what_changed,
        steer = R.string.chat_composer_intent_plain_hint_steer,
        askAgain = R.string.chat_composer_intent_plain_placeholder_edit,
        moreSettings = R.string.chat_chat_pane_plain_more_settings,
        stop = R.string.ui_action_stop,
    ),
    ;

    val plain: Boolean get() = this == MAKER

    /** What the empty box asks for, [turn] while one runs: of the [provider] it goes to, whom plain words leave unnamed. */
    fun ask(context: Context, provider: String?, turn: Boolean): String = when {
        plain -> context.getString(if (turn) R.string.chat_composer_intent_plain_placeholder_steer else R.string.chat_composer_intent_plain_placeholder_idle)
        else -> context.getString(if (turn) R.string.chat_composer_intent_placeholder_steer else R.string.chat_composer_intent_placeholder_idle, provider)
    }

    companion object {
        fun of(handsOff: Boolean): Vocabulary = if (handsOff) MAKER else DEVELOPER
    }
}
