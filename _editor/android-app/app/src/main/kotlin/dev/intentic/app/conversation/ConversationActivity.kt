package dev.intentic.app.conversation

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.push.InFront
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.fitKeyboard

/**
 * One agent's conversation ([ConversationScreen]) as a screen of its own over the board. It opens only for an agent
 * that exists: a new one is the New agent sheet over the board (redesign area 6), a fork's first message too.
 */
open class ConversationActivity : ComponentActivity(), ConversationScreen.Host {
    private var agent: String? = null
    private var screen: ConversationScreen? = null
    private var watching: AutoCloseable? = null
    private var whole = false
    private var madeIn = 0

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        madeIn = Looks.generation
        val opening = savedInstanceState?.getString(AGENT) ?: intent.getStringExtra(EXTRA_AGENT)
        if (opening == null) {
            // No empty conversation screen: a new agent is the sheet over the board, with any words offered for it.
            startActivity(NewAgent.intent(this, intent.getStringExtra(EXTRA_COMPOSE)))
            finish()
            return
        }
        agent = opening
        val ui = Ui(this)
        val shown = ConversationScreen(this, ui, opening, this).also { screen = it }
        savedInstanceState?.getString(DRAFT)?.let { shown.draft = it }
        // Words a page offered for this conversation: added to the draft, never sent by themselves.
        if (savedInstanceState == null) intent.getStringExtra(EXTRA_COMPOSE)?.let { offered -> shown.draft = listOf(shown.draft, offered).filter(String::isNotBlank).joinToString("\n") }
        ui.ground(this)
        setContentView(FrameLayout(this).apply {
            fitKeyboard()
            addView(shown.view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        })
        // Their access came down to their assistant only while this was open: the shell under it has the one
        // conversation left to them, so this one goes. Only on a change: a link into another sandbox opens this screen a
        // moment before the core has moved there.
        watching = AppState.watch { snapshot ->
            val only = snapshot.assistant != null
            if (only && whole) finish()
            whole = !only
        }
    }

    /**
     * What Android's time to full display (and Play's start times) count to. The preview also says its start time from
     * here.
     */
    override fun rowsDrawn(count: Int) = reportFullyDrawn()

    override fun leave() = finish()

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        val shown = screen ?: return
        outState.putString(AGENT, agent)
        outState.putString(DRAFT, shown.draft)
    }

    override fun onDestroy() {
        watching?.close()
        screen?.close(done = isFinishing)
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        agent?.let { InFront.opened(this, it) }
        Looks.refresh(this, madeIn)
    }

    override fun onPause() {
        agent?.let(InFront::left)
        super.onPause()
    }

    companion object {
        const val EXTRA_AGENT = "agent"
        const val EXTRA_COMPOSE = "compose"
        private const val AGENT = "agent"
        private const val DRAFT = "draft"

        /** [agent]'s conversation; [compose], words a page offered for it, added to its draft. */
        fun intent(context: Context, agent: String, compose: String? = null): Intent =
            Intent(context, ConversationActivity::class.java).apply {
                putExtra(EXTRA_AGENT, agent)
                compose?.let { putExtra(EXTRA_COMPOSE, it) }
            }
    }
}
