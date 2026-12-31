package dev.intentic.app.auth

import android.content.ActivityNotFoundException
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestRedeemHandoffInner
import dev.intentic.app.core.RequestSignInWithGoogleInner
import dev.intentic.app.recovery.KeysPress
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.offline
import dev.intentic.app.ui.padForBars
import dev.intentic.device.ui.FieldScroll

/**
 * The signed-out screen, with the web login's three ways in: Google's own sheet, an emailed code, and the browser. Once
 * a code is mailed the screen is that code's alone, and Back returns to the ways in. Each ends in a core request; the
 * core's Session event, not this screen, is what moves the app on to the board. [lapsed] is whose session ended without
 * their asking: the screen says so, with their address filled in. At its foot, while this phone keeps any, the recovery keys
 * of PCs, which open signed out.
 */
class SignInView(private val activity: ComponentActivity, private val browser: BrowserSignIn, private val lapsed: String? = null) : FieldScroll(activity) {
    private val ui = Ui(activity)
    private val title = ui.title("")
    private val lead = ui.lead("")

    // Right under the heading, where the keyboard never covers it, and read out as it changes.
    private val status = ui.spaced(ui.text("", Ui.Type.LEAD), bottom = 16).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    } as TextView
    private val email = EmailSignIn(ui, object : EmailStage {
        override fun say(text: String?, failure: Boolean) = this@SignInView.say(text, failure)

        override fun busy(working: Boolean) = this@SignInView.busy(working)

        override fun entering(to: String?) = entered(to)

        override fun type(field: EditText) = this@SignInView.type(field)
    })
    private val google = ui.button(activity.getString(R.string.auth_words_continue_google), Ui.Tier.ACCENT, wide = true) { withGoogle() }.apply {
        // Its mark at the button's start, and as much room at its end, so the words stand in the middle.
        val mark = ui.icon(R.drawable.glyph_google, R.color.button_accent_content).apply { setBounds(0, 0, ui.dp(20), ui.dp(20)) }
        val room = ColorDrawable(android.graphics.Color.TRANSPARENT).apply { setBounds(0, 0, ui.dp(20), ui.dp(20)) }
        setCompoundDrawablesRelative(mark, null, room, null)
    }
    private val inBrowser = ui.button(activity.getString(R.string.sandbox_sign_in_wall_continue_in_browser), Ui.Tier.QUIET) { openBrowser() }
    private val ways = ui.column(
        google,
        ui.spaced(ui.text(activity.getString(R.string.shared_or), Ui.Type.META, R.color.subtle).apply { gravity = Gravity.CENTER }, top = 16, bottom = 16),
        email.ask,
        ui.spaced(inBrowser, top = 16),
    )
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = email.back()
    }

    private val agreement = agreement()

    // The recovery keys this phone keeps, which need nobody signed in: a PC that will not unlock may be the only other computer.
    private val keys = KeysPress.on(ui)

    init {
        isFillViewport = true
        // Focused as a whole by a keyboard's keys, the system would wash the entire screen in its highlight.
        defaultFocusHighlightEnabled = false
        val content = ui.column(title, lead, status, ways, email.enter, View(activity).apply { layoutParams = LinearLayout.LayoutParams(0, 0, 1f) }, keys, agreement)
        content.setPadding(ui.dp(24), ui.dp(56), ui.dp(24), ui.dp(12))
        // The bars' room is the scroll's, not its content's: scrolled for the keyboard, the heading passed under the clock.
        padForBars()
        addView(content)
        lapsed?.let(email::address)
        entered(null)
    }

    /** The browser's link back arrived: spend its handoff with the verifier this app kept. */
    fun redeem(handoff: String, verifier: String) {
        atWork()
        Calls.send(Request.RedeemHandoff(RequestRedeemHandoffInner(handoff = handoff, verifier = verifier))) { answered(it, SignInStep.BROWSER) }
    }

    /** A link back this app holds no verifier for: it was asked too long ago, or another one was asked since. */
    fun expired() = say(activity.getString(SignInStep.BROWSER.failed))

    fun save(state: Bundle) = email.save(state)

    fun restore(state: Bundle) = email.restore(state)

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        activity.onBackPressedDispatcher.addCallback(back)
        // Made after the window was already in front, where a start had to wait for the core's word on who is signed in.
        if (hasWindowFocus()) email.inFront()
    }

    // The app is back in front, from the mail with the code in it or from its notification.
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) email.inFront()
    }

    override fun onDetachedFromWindow() {
        back.remove()
        email.close()
        super.onDetachedFromWindow()
    }

    override fun under(field: EditText): View = email.onward

    // The heading and what stands under it: the ways in, or the code mailed ([sent] says to whom).
    private fun entered(sent: String?) {
        back.isEnabled = sent != null
        ways.visibility = if (sent == null) View.VISIBLE else View.GONE
        agreement.visibility = ways.visibility
        title.labelFor = if (sent == null) View.NO_ID else email.digits
        title.text = when {
            sent != null -> activity.getString(R.string.auth_email_sign_in_code_label)
            lapsed != null -> activity.getString(R.string.auth_sign_in_dialog_sign_in_again)
            // The web login's headline, a sentence to a line as it sets them (EntryHeadline.vue).
            else -> "${activity.getString(R.string.ui_action_sign_in)}.\n${activity.getString(R.string.auth_login_build_agents)}."
        }
        lead.text = when {
            sent != null -> "$sent ${activity.getString(R.string.auth_email_sign_in_type_it_here_in_app)}"
            lapsed != null -> activity.getString(R.string.auth_sign_in_dialog_session_ended)
            else -> activity.getString(R.string.auth_login_shared_agents)
        }
        scrollTo(0, 0)
    }

    private fun withGoogle() {
        busy(true)
        email.quiet()
        say(null)
        GoogleSignIn(activity).start(
            token = { idToken ->
                atWork()
                Calls.send(Request.SignInWithGoogle(RequestSignInWithGoogleInner(idToken = idToken))) { answered(it, SignInStep.GOOGLE) }
            },
            failed = { trouble ->
                busy(false)
                when {
                    trouble == GoogleTrouble.LEFT -> say(activity.getString(R.string.auth_google_return_didnt_finish), failure = false)
                    activity.offline() -> say(activity.getString(R.string.sandbox_diagnosis_offline_title))
                    else -> say(activity.getString(R.string.auth_use_auth_google_unreachable))
                }
            },
        )
    }

    // Signed in, the screen stays at work until the app moves on from it: the sandboxes come a moment later.
    private fun answered(outcome: Outcome, step: SignInStep) {
        if (outcome !is Outcome.Failed) return
        Log.w(TAG, "$step: ${outcome.content.message}")
        busy(false)
        say(activity.sentence(outcome.content, step))
    }

    private fun atWork() {
        busy(true)
        say(activity.getString(R.string.auth_desktop_auth_complete_signing_in), failure = false)
    }

    private fun openBrowser() {
        email.quiet()
        if (!open(browser.begin())) return
        say(activity.getString(R.string.auth_words_finish_in_browser), failure = false)
        inBrowser.text = activity.getString(R.string.auth_words_open_browser_again)
    }

    // False on a phone with no browser to open it, where the other ways in are the ways in.
    private fun open(url: String): Boolean =
        try {
            CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, Uri.parse(url))
            true
        } catch (error: ActivityNotFoundException) {
            Log.w(TAG, "no browser", error)
            false
        }

    private fun say(text: String?, failure: Boolean = true) {
        status.visibility = if (text == null) View.GONE else View.VISIBLE
        status.text = text
        status.setTextColor(ui.color(if (failure) R.color.danger else R.color.muted))
    }

    // One call at a time: while one is out, every way in waits.
    private fun busy(working: Boolean) {
        for (way in listOf(google, inBrowser)) {
            way.isEnabled = !working
            way.alpha = if (working) 0.6f else 1f
        }
        email.hold(working)
    }

    // Posted: a field shown in this very pass takes the focus, and with it the keyboard, only once it is laid out.
    private fun type(field: EditText) {
        field.post {
            if (field.requestFocus()) WindowCompat.getInsetsController(activity.window, field).show(WindowInsetsCompat.Type.ime())
        }
    }

    // The agreement a press here makes, in the web's own line (EntryTerms.vue), its three pages behind their names.
    private fun agreement(): View {
        val pages = listOf(
            R.string.auth_terms_terms to "terms",
            R.string.auth_terms_use to "acceptable-use",
            R.string.auth_terms_privacy to "privacy",
        )
        val line = SpannableStringBuilder()
        var from = 0
        val pattern = activity.getString(R.string.auth_terms_agree)
        for (place in Regex("%(\\d)\\\$s").findAll(pattern)) {
            line.append(pattern, from, place.range.first)
            from = place.range.last + 1
            val (name, page) = pages.getOrNull(place.groupValues[1].toInt() - 1) ?: continue
            line.append(activity.getString(name), Page("https://intentic.dev/$page/"), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        line.append(pattern, from, pattern.length)
        // Its links' 48dp reach up into the room over it.
        return ui.spaced(ui.text(line, Ui.Type.META, R.color.subtle), top = 16).apply {
            this as TextView
            minHeight = ui.dp(48)
            gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM
            breakStrategy = android.text.Layout.BREAK_STRATEGY_BALANCED
            movementMethod = LinkMovementMethod.getInstance()
            highlightColor = ui.color(R.color.primary_tint)
        }
    }

    private inner class Page(private val url: String) : ClickableSpan() {
        override fun onClick(widget: View) {
            open(url)
        }

        override fun updateDrawState(paint: TextPaint) {
            paint.color = ui.color(R.color.muted)
            paint.isUnderlineText = true
        }
    }

    private companion object {
        const val TAG = "SignInView"
    }
}
