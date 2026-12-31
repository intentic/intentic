package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.core.view.doOnAttach
import dev.intentic.app.R
import dev.intentic.app.board.LinkBanner
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.board.Sheet
import dev.intentic.app.conversation.ChatHeader
import dev.intentic.app.conversation.ConversationScreen
import dev.intentic.app.conversation.Place
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.device.PhoneDoor
import dev.intentic.app.newagent.Ask
import dev.intentic.app.push.InFront
import dev.intentic.app.recovery.KeysPress
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.web.WebActivity

/**
 * The app on a sandbox where the user's access is assistant only: one place, the conversation with their assistant, and
 * no board, tabs or sandbox tools, which the sandbox would refuse. It is the conversation every other agent has
 * ([ConversationScreen]) under a bar of its own ([AssistantBar]), whose menu leads to what else is theirs: their Home,
 * their phone's rules, their agent on this phone ([PhoneDoor]), the recovery keys it keeps, their account, and signing
 * out. Back leaves the app.
 *
 * It also stands in, with nothing in it, for a guest whose sandbox has not yet said which access they have
 * (`Face.UNKNOWN`): a board that turns into a conversation, or the other way round, would be a screen of refusals first.
 */
@SuppressLint("ViewConstructor")
class AssistantShell(
    private val activity: ComponentActivity,
    private val host: ConversationScreen.Host,
    private val signOut: () -> Unit,
    private var saved: Bundle? = null,
) : FrameLayout(activity) {
    private val ui = Ui(activity)
    private var snapshot = Snapshot()
    private var bar: AssistantBar? = null
    private var notice: LinkBanner? = null
    private var screen: ConversationScreen? = null
    // The sandbox and the conversation in it on screen: a user has one id for theirs in every sandbox.
    private var shown: Pair<String?, String?>? = null
    private var front = false
    private val menu by lazy(LazyThreadSafetyMode.NONE) { Sheet(activity) }
    private val sandboxes by lazy(LazyThreadSafetyMode.NONE) {
        SandboxSheet(activity, ::switchTo, { path, title -> WebActivity.open(activity, path, title) }, adds = false)
    }

    fun render(next: Snapshot) {
        snapshot = next
        val place = next.open to next.assistant?.conversation
        if (place != shown) show(place)
        bar?.render(next)
        notice?.render(next)
    }

    private fun show(place: Pair<String?, String?>) {
        val before = shown?.second
        leave(done = true)
        removeAllViews()
        shown = place
        val bar = AssistantBar(ui, { sandboxes.show(snapshot) }, ::showMenu).also { this.bar = it }
        val notice = LinkBanner(activity, ui).also { this.notice = it }
        val conversation = place.second
        val body = if (conversation == null) waiting(bar, notice) else {
            val was = saved?.takeIf { it.getString(CONVERSATION) == conversation }?.let(Place::of)
            saved = null
            ConversationScreen(activity, ui, conversation, host, ConversationScreen.AssistantFrame(bar, notice), was).also { screen = it }.view
        }
        addView(body, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        // The window's insets went round before these views were there.
        body.doOnAttach { it.requestApplyInsets() }
        if (front) {
            before?.let(InFront::left)
            conversation?.let { InFront.opened(activity, it) }
        }
    }

    private fun waiting(bar: View, notice: View): View {
        val words = ui.body(activity.getString(R.string.ui_status_loading), muted = true).apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        bar.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(ChatHeader.HEIGHT))
        return ui.column(bar, words, notice).apply { padForBars() }
    }

    private fun showMenu() {
        menu.clear()
        snapshot.openSandbox?.takeIf { !it.unfinished && SandboxPin.supported(activity) }?.let { sandbox ->
            menu.row(activity.getString(R.string.shell_mobile_menu_pin_sandbox), R.drawable.logo_home) {
                SandboxPin.ask(activity, sandbox)
            }
        }
        // Their Home as the web draws it, with what it asks for and its voice: not drawn here a second time.
        snapshot.openSandbox?.takeIf { snapshot.assistant != null }?.let { sandbox ->
            val home = activity.getString(R.string.home_title)
            menu.row(home, R.drawable.glyph_comments) { WebActivity.open(activity, "$HOME/${Uri.encode(sandbox.id)}", home) }
        }
        if (snapshot.assistant != null) {
            val yours = activity.getString(R.string.phone_rules_page_yours)
            menu.row(yours, R.drawable.glyph_mobile) { WebActivity.open(activity, WebActivity.onSandbox(PHONES, snapshot.open), yours) }
        }
        val agent = activity.getString(R.string.shell_mobile_menu_agent_on_phone)
        menu.row(agent, R.drawable.glyph_plug) {
            val connect = PhoneDoor.page()
            if (connect != null && snapshot.open != null) WebActivity.open(activity, WebActivity.onSandbox(connect, snapshot.open), agent) else PhoneDoor.settings(activity)
        }
        if (KeysPress.shown(activity)) menu.row(activity.getString(R.string.recovery_keys_title), R.drawable.glyph_key) { KeysPress.open(activity) }
        val account = activity.getString(R.string.shell_words_account)
        menu.row(account, R.drawable.glyph_user, hint = (snapshot.session as? SessionState.SignedIn)?.content?.email) { WebActivity.open(activity, ACCOUNT, account) }
        menu.row(activity.getString(R.string.shell_words_sign_out), R.drawable.glyph_sign_out) { signOut() }
        menu.show()
    }

    /** Where in the conversation its reader is, for the shell made after this one. */
    fun save(state: Bundle) {
        val place = screen?.place ?: return
        state.putString(CONVERSATION, shown?.second)
        place.save(state)
    }

    /** What a share, a shortcut or a page hands over goes in the one box there is. */
    fun take(ask: Ask) {
        screen?.take(ask)
    }

    /** The app came to the front ([on]) or left it: what the assistant says is a notification only while it is away. */
    fun front(on: Boolean) {
        front = on
        val conversation = shown?.second ?: return
        if (on) InFront.opened(activity, conversation) else InFront.left(conversation)
    }

    /** The end of this shell: [done] when another takes its place, rather than the activity being made again. */
    fun close(done: Boolean) {
        if (front) shown?.second?.let(InFront::left)
        leave(done)
        shown = null
    }

    private fun leave(done: Boolean) {
        screen?.close(done)
        screen = null
    }

    private fun switchTo(sandbox: SandboxRow) = Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox.id)))

    private companion object {
        const val CONVERSATION = "assistant"
        // The web's pages, by the addresses the app opens them at (`app-routes.ts` `page.phones()`, `page.account()`).
        const val HOME = "/home"
        const val PHONES = "/phones"
        const val ACCOUNT = "/settings"
    }
}
