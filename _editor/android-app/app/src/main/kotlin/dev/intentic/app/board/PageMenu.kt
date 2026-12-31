package dev.intentic.app.board

import android.app.Activity
import android.os.Handler
import android.os.Looper
import dev.intentic.app.conversation.Fresh
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.state.AppState
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost

/**
 * The part of an agent's one menu that the app draws none of itself, which the page behind it answers row by row
 * (`nativeMenu.ts`): the same rows on a card's menu and on its conversation's sheet, each ending the same way from either.
 */
object PageMenu {
    private val main = Handler(Looper.getMainLooper())

    /**
     * Hands [draw] what the page says of [agent]'s menu and then has it [open]: whole, since the page answers in a few
     * frames, unless it is slow to say, when the menu opens without its rows and they come as they are told.
     */
    fun whole(agent: String, draw: (List<PageMenuRow>) -> Unit, open: () -> Unit) {
        var opened = false
        val once = Runnable {
            if (!opened) open()
            opened = true
        }
        main.postDelayed(once, PATIENCE)
        WebHost.menuOf(agent) { answer ->
            draw(PageBoards.menu(answer))
            once.run()
        }
    }

    /** Does what [row] is for: the page it opens over [title], the new agent it asks, or the page's own press, whose word goes to [say]. */
    fun press(activity: Activity, agent: String, title: String, row: PageMenuRow, say: (String) -> Unit) {
        val words = row.ask
        val path = row.path
        when {
            words != null -> activity.startActivity(NewAgent.apart(activity, words, row.fresh?.let { Fresh(agent, it.kind.check, it.afterTurn, it.actsAs) }))
            path != null -> WebActivity.open(activity, WebActivity.onSandbox(path, AppState.snapshot.open), title)
            else -> {
                AppState.snapshot.open?.let { PageBoards.press(it, "${PageMenuRow.CARD}$agent", row.id) }
                row.done?.let(say)
            }
        }
    }

    /** How long a menu waits for the page's rows before it opens without them, in ms: under what a long press takes to be felt. */
    private const val PATIENCE = 160L
}
