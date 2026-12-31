package dev.intentic.app.conversation

import android.view.View
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.ui.Ui

/** What a card's buttons and a row's long press do: answer through the core, open on the web, or act on the row. */
interface CardActions {
    /** Sends [answer]; [failed] gets the core's message when it refuses, null when it took it. */
    fun answer(answer: CardAnswer, failed: (String?) -> Unit)

    /** Shows the agent's page [pageId] full screen, in the shared WebView. */
    fun openPage(pageId: String)

    /** The conversation whole, as the web draws it: for a card whose answer the app has no press for. */
    fun openOnWeb()

    /** The web's page at [route], in the app. */
    fun openWeb(route: String)

    /** The terminal the agent waits at with the ask [requestId]. */
    fun openTerminal(requestId: String)

    /** Opens the dock over the composer on the waiting card [requestId], where it is answered. */
    fun showAsk(requestId: String)

    /** A long press on row [position], whose words are [text]: what it offers, [select] among them. */
    fun rowMenu(position: Int, text: CharSequence, select: () -> Unit)
}

/**
 * What a card shows under its text in the transcript, as the web's: a waiting card's "Answer", which opens the dock over
 * the composer on it (its answers are there, once), a page's Open, and the way back to a connection's setup while the
 * agent waits for it. An answered card shows nothing.
 */
class CardButtons(private val ui: Ui, private val actions: CardActions) {
    private val context = ui.context

    /** Fills [into] with [card]'s press, or a page's Open; nothing for an answered card. */
    fun fill(into: LinearLayout, card: CardRow?, page: Boolean, pageId: String?) {
        into.removeAllViews()
        // A page, or a page's question: the page itself answers it, shown full screen by the web.
        if (page || card?.kind == CardRowKind.PageAsk) {
            into.addView(
                if (pageId != null) row(ui.button(context.getString(R.string.ui_action_open), Ui.Tier.ACCENT) { actions.openPage(pageId) })
                else row(ui.button(context.getString(R.string.ui_action_open), Ui.Tier.ACCENT) { actions.openOnWeb() }),
            )
            return
        }
        // Whatever a kind this build does not know waits for, the conversation on the web shows it.
        if (card?.kind == CardRowKind.Other) return into.addView(row(ui.button(context.getString(R.string.ui_action_open), Ui.Tier.BORING) { actions.openOnWeb() }))
        card?.setup?.let { route ->
            into.addView(row(ui.button(context.getString(R.string.chat_chat_message_view_open_setup), Ui.Tier.BORING) { actions.openWeb(route) }))
            return
        }
        if (card == null || !card.pending) return
        val answer = ui.button(context.getString(R.string.ui_action_answer), Ui.Tier.QUIET, glyph = R.drawable.ic_answer_down) { actions.showAsk(card.requestId) }
        into.addView(ui.row(answer).apply {
            gravity = android.view.Gravity.END
            setPadding(0, ui.dp(8), 0, 0)
        })
    }

    private fun row(vararg buttons: View): LinearLayout =
        ui.row(*buttons).apply {
            buttons.forEachIndexed { index, button ->
                button.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (index > 0) marginStart = ui.dp(8)
                }
            }
            setPadding(0, ui.dp(8), 0, 0)
        }
}
