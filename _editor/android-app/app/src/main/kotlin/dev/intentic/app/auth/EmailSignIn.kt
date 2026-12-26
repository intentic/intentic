package dev.intentic.app.auth

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputFilter
import android.text.InputType
import android.util.Log
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestSendEmailCodeInner
import dev.intentic.app.core.RequestSignInWithEmailCodeInner
import dev.intentic.app.ui.Ui

/** What the email's two steps ask of the screen they are on. */
interface EmailStage {
    /** One line of how it goes, or null for none. */
    fun say(text: String?, failure: Boolean = true)

    /** A call is out, or is over: the screen's other ways in wait with it. */
    fun busy(working: Boolean)

    /** The code step came up (its code was mailed to [to]), or went (null). */
    fun entering(to: String?)

    /** The system's keyboard, for [field]. */
    fun type(field: EditText)
}

/**
 * Sign-in by emailed code, in the web's two steps (EmailCodeSignIn.vue): an address and "Email me a sign-in code",
 * then the six digits, sent as soon as the sixth is typed. The person leaves for their mail between the two, and a phone
 * short of memory ends the app meanwhile, so where they were is [save]d and put back.
 */
class EmailSignIn(private val ui: Ui, private val stage: EmailStage) {
    private val context = ui.context
    private val main = Handler(Looper.getMainLooper())
    private var email = ""
    private var resendAt = 0L
    private val ticking = Runnable { tick() }

    private val address = ui.field(context.getString(R.string.auth_email_sign_in_address_placeholder), EMAIL).apply {
        id = View.generateViewId()
        setAutofillHints(View.AUTOFILL_HINT_EMAIL_ADDRESS)
        imeOptions = EditorInfo.IME_ACTION_SEND or Ui.IN_PLACE
        setOnEditorActionListener { _, _, _ -> sendCode().let { true } }
    }
    private val code = ui.field("", InputType.TYPE_CLASS_NUMBER).apply {
        id = View.generateViewId()
        // Both, so a code read off the mail notification or an SMS-style suggestion strip can fill it.
        setAutofillHints("emailOTPCode", "smsOTPCode")
        filters = arrayOf(DIGITS, InputFilter.LengthFilter(CODE_LENGTH))
        imeOptions = EditorInfo.IME_ACTION_DONE or Ui.IN_PLACE
        setOnEditorActionListener { _, _, _ -> signIn().let { true } }
        typeface = ui.face(R.font.jetbrains_mono, 400)
        // The digits spaced like the code in the email.
        letterSpacing = 0.3f
        doAfterTextChanged { if (it?.length == CODE_LENGTH) signIn() }
    }
    private val send = ui.button(context.getString(R.string.auth_email_sign_in_email_me_code), Ui.Tier.BORING, wide = true) { sendCode() }
    private val signInButton = ui.button(context.getString(R.string.ui_action_sign_in), Ui.Tier.ACCENT, wide = true) { signIn() }
    private val different = ui.button(context.getString(R.string.auth_email_sign_in_use_different_address), Ui.Tier.QUIET) { back() }
    private val again = ui.button(context.getString(R.string.auth_email_sign_in_send_again), Ui.Tier.QUIET) { sendCode() }

    // What is wrong with the address, or with mailing to it: under the field, the first step standing below the other ways in.
    private val note = ui.spaced(ui.text("", Ui.Type.BODY, R.color.danger), top = 6).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    } as TextView

    /** The first step: whose address, and the press that mails the code. */
    val ask: LinearLayout = ui.column(
        ui.spaced(ui.text(context.getString(R.string.auth_email_sign_in_address_label), Ui.Type.ITEM, R.color.muted).apply { labelFor = address.id }, bottom = 6),
        address,
        note,
        ui.spaced(send, top = 12),
    )

    /** The second: the digits. */
    val enter: LinearLayout = ui.column(
        code,
        ui.spaced(signInButton, top = 12),
        ui.spaced(again, top = 4),
        different,
    ).apply { visibility = View.GONE }

    /** The press that goes on with what is typed in this step's field, below it. */
    val onward: View get() = if (entering) signInButton else send

    /** The field the digits go in, for the heading over it, which names it. */
    val digits: Int get() = code.id

    private val presses = listOf(send, signInButton, different)
    private var held = false

    /** The code step is up. */
    val entering: Boolean get() = enter.visibility == View.VISIBLE

    /** Holds every button while a call is out, the resend wait aside. The fields stay as they are: one switched off drops the keyboard. */
    fun hold(on: Boolean) {
        held = on
        for (press in presses) {
            press.isEnabled = !on
            press.alpha = if (on) HELD else 1f
        }
        tick()
    }

    /** Fills in whose account this phone last had. */
    fun address(known: String) = address.setText(known)

    /** From the code step to the address, as the system's Back and "Use a different address" do. */
    fun back() {
        if (held) return
        enter.visibility = View.GONE
        ask.visibility = View.VISIBLE
        say(null)
        stage.entering(null)
    }

    /** Another way in was pressed: what was said of this one is over. */
    fun quiet() {
        note.visibility = View.GONE
    }

    // Beside the step's own field: under the address, or right above the code.
    private fun say(text: String?) {
        stage.say(text.takeIf { entering })
        note.text = text
        note.visibility = if (text == null || entering) View.GONE else View.VISIBLE
    }

    fun save(state: Bundle) {
        state.putString(ADDRESS, address.text.toString())
        if (!entering) return
        state.putString(SENT_TO, email)
        state.putLong(RESEND_AT, resendAt)
    }

    fun restore(state: Bundle) {
        state.getString(ADDRESS)?.let(address::setText)
        email = state.getString(SENT_TO) ?: return
        resendAt = state.getLong(RESEND_AT)
        showEnter()
    }

    private fun sendCode() {
        if (held) return
        val typed = if (entering) email else address.text.toString().trim()
        if (!looksLikeAddress(typed)) {
            // An empty field with the keyboard up says what is wanted by itself.
            say(if (typed.isEmpty()) null else context.getString(R.string.sandbox_sandbox_access_enter_valid_email_address))
            stage.type(address)
            return
        }
        stage.busy(true)
        say(null)
        Calls.send(Request.SendEmailCode(RequestSendEmailCodeInner(email = typed))) { outcome ->
            stage.busy(false)
            if (outcome is Outcome.Failed) {
                Log.w(TAG, "no code sent: ${outcome.content.message}")
                say(context.sentence(outcome.content, SignInStep.SEND_CODE))
            } else {
                email = typed
                resendAt = System.currentTimeMillis() + RESEND_AFTER_MS
                showEnter()
                stage.type(code)
            }
        }
    }

    private fun signIn() {
        if (held) return
        val digits = code.text.toString()
        if (digits.length != CODE_LENGTH) {
            stage.type(code)
            return
        }
        stage.busy(true)
        stage.say(context.getString(R.string.auth_desktop_auth_complete_signing_in), failure = false)
        // Done needs nothing here: the core's Session event takes the app to the board, and until it does this screen is at work.
        Calls.send(Request.SignInWithEmailCode(RequestSignInWithEmailCodeInner(email = email, code = digits))) { outcome ->
            if (outcome is Outcome.Failed) {
                Log.w(TAG, "code refused: ${outcome.content.message}")
                stage.busy(false)
                say(context.sentence(outcome.content, SignInStep.ENTER_CODE))
                // Still good when nobody read it.
                if (outcome.content.code != "NO_CONNECTION") code.text.clear()
                stage.type(code)
            }
        }
    }

    private fun showEnter() {
        code.text.clear()
        ask.visibility = View.GONE
        enter.visibility = View.VISIBLE
        stage.entering(context.getString(R.string.auth_email_sign_in_sent_to, CODE_LENGTH.toString(), email))
        tick()
    }

    // The web's resend wait, counted down on the button.
    private fun tick() {
        val left = ((resendAt - System.currentTimeMillis() + 999) / 1000).coerceIn(0, RESEND_AFTER_MS / 1000)
        again.isEnabled = left == 0L && !held
        again.alpha = if (again.isEnabled) 1f else HELD
        again.text = if (left == 0L) {
            context.getString(R.string.auth_email_sign_in_send_again)
        } else {
            context.getString(R.string.auth_email_sign_in_send_again_in, left.toString())
        }
        main.removeCallbacks(ticking)
        // allow(product-polling): a countdown on the button (the web's resend wait), once a second until it reaches zero or the screen goes
        if (left > 0 && entering) {
            main.postDelayed(ticking, 1_000)
        }
    }

    /** Back from the mail with the code: the keyboard, which offers what was copied there. */
    fun inFront() {
        if (entering && !held) stage.type(code)
    }

    /** The screen went: the countdown with it. */
    fun close() = main.removeCallbacks(ticking)

    private companion object {
        const val TAG = "EmailSignIn"
        const val CODE_LENGTH = 6
        const val HELD = 0.6f
        const val EMAIL = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        // useEmailCode.ts's RESEND_AFTER_MS.
        const val RESEND_AFTER_MS = 60_000L
        const val ADDRESS = "signIn.address"
        const val SENT_TO = "signIn.sentTo"
        const val RESEND_AT = "signIn.resendAt"

        // Before the length is cut: a code pasted with spaces in it, or words round it, lost its last digits.
        val DIGITS = InputFilter { source, start, end, _, _, _ ->
            val words = source.subSequence(start, end)
            if (words.all(Char::isDigit)) null else words.filter(Char::isDigit)
        }
    }
}
