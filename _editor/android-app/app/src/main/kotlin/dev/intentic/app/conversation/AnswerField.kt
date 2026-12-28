package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.text.method.PasswordTransformationMethod
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.annotation.DrawableRes
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/** An answer in the reader's own [words], or the value of a [secret] in their place; null while it is words. */
data class OwnAnswer(val words: String = "", val secret: String? = null) {
    val given: Boolean get() = (secret ?: words).isNotBlank()

    /**
     * From words to a secret and back. Words typed so far are the value, and leave; a value never comes back as words,
     * which are kept as they are typed.
     */
    fun turned(): OwnAnswer = if (secret == null) OwnAnswer(secret = words) else OwnAnswer()

    /** Without the value: what is printed is kept. */
    override fun toString(): String = "OwnAnswer(words=$words, secret=${if (secret == null) "none" else "given"})"
}

/**
 * Where an answer is given in the reader's own words, on a question card and in what a reply asked (the web's
 * `ChatAnswerField`): one field for both, since which of them a question comes on is the agent's doing. Where it is [keyed],
 * the key at its end turns the words into the value of a secret, masked, and back.
 *
 * The value is held here and by whoever [changed] tells, in memory only: the core stores it before the answer goes, and one
 * that could not be stored is still in the field.
 */
@SuppressLint("ViewConstructor")
class AnswerField(
    private val ui: Ui,
    private val hint: String,
    keyed: Boolean,
    own: OwnAnswer,
    private val changed: (OwnAnswer) -> Unit,
) : LinearLayout(ui.context) {
    var own: OwnAnswer = own
        private set
    var keyed: Boolean = keyed
        set(value) {
            if (field == value) return
            field = value
            stand()
        }
    private var seen = false
    private var dressing = false
    private val box: EditText = ui.field(hint).apply {
        // Its own drafts keep the words; the platform keeps neither those nor a value.
        isSaveEnabled = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit

            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit

            override fun afterTextChanged(text: Editable?) {
                if (dressing) return
                val typed = text?.toString().orEmpty()
                take(if (this@AnswerField.own.secret == null) OwnAnswer(words = typed) else OwnAnswer(secret = typed))
                stand()
            }
        })
    }
    private val eye = press(R.drawable.glyph_eye) {
        seen = !seen
        mask()
        box.setSelection(box.length())
    }
    private val key = press(R.drawable.glyph_key) {
        seen = false
        take(this.own.turned())
        dress()
        type()
    }
    private val refusal = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = GONE
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }

    init {
        orientation = VERTICAL
        addView(FrameLayout(context).apply {
            addView(box, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
            addView(ui.row(eye, key), FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
        })
        addView(ui.spaced(refusal, top = 4))
        dress()
    }

    /** The caret in the field and the keyboard up, once it is laid out: focus alone brings no keyboard. */
    fun type() {
        box.requestFocus()
        box.post { context.getSystemService(InputMethodManager::class.java).showSoftInput(box, 0) }
    }

    /** Another answer in place of what is typed: none, where the field is put away. */
    fun put(answer: OwnAnswer) {
        seen = false
        take(answer)
        dress()
    }

    /** Why the answer did not go, until it is typed on or tried again. */
    fun refused(why: String?) {
        refusal.text = why
        refusal.visibility = if (why == null) GONE else VISIBLE
    }

    private fun take(answer: OwnAnswer) {
        own = answer
        refused(null)
        changed(answer)
    }

    // The field as words are written in it, or as a password is: no suggestions, nothing learnt, and masked until its eye is
    // pressed. It takes several lines either way, since a key file's breaks are part of it.
    private fun dress() {
        dressing = true
        val value = own.secret
        box.setText(value ?: own.words)
        box.hint = if (value == null) hint else context.getString(R.string.chat_answer_secret_placeholder)
        box.inputType = if (value == null) WORDS else SECRET
        box.imeOptions = if (value == null) Ui.IN_PLACE else Ui.IN_PLACE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        // The input type brings a typeface, a mask and a number of lines of its own.
        ui.style(box, Ui.Type.LEAD)
        box.maxLines = LINES
        mask()
        box.setSelection(box.length())
        face(key, R.drawable.glyph_key, value != null, R.string.chat_answer_as_secret)
        checked(key, value != null, android.widget.ToggleButton::class.java.name)
        stand()
        dressing = false
    }

    // The presses there are something for, and the text's room beside them.
    private fun stand() {
        eye.visibility = if (own.secret.isNullOrEmpty()) GONE else VISIBLE
        key.visibility = if (keyed) VISIBLE else GONE
        val presses = listOf(eye, key).count { it.visibility == VISIBLE }
        box.setPaddingRelative(ui.dp(14), ui.dp(12), if (presses == 0) ui.dp(14) else ui.dp(PRESS) * presses, ui.dp(12))
    }

    private fun mask() {
        box.transformationMethod = if (own.secret == null || seen) null else PasswordTransformationMethod.getInstance()
        face(eye, R.drawable.glyph_eye, seen, if (seen) R.string.capabilities_words_hide_value else R.string.capabilities_secret_field_show_value)
    }

    private fun face(press: ImageView, @DrawableRes glyph: Int, on: Boolean, label: Int) {
        press.setImageDrawable(ui.icon(glyph, if (on) R.color.link else R.color.subtle))
        press.contentDescription = context.getString(label)
        press.tooltipText = press.contentDescription
    }

    private fun press(@DrawableRes glyph: Int, onClick: () -> Unit): ImageView =
        ImageView(context).apply {
            setImageDrawable(ui.icon(glyph, R.color.subtle))
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(ui.dp(14), ui.dp(16), ui.dp(14), ui.dp(16))
            background = ui.ripple()
            layoutParams = LayoutParams(ui.dp(PRESS), ui.dp(48))
            setOnClickListener { onClick() }
        }

    private companion object {
        const val WORDS = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        const val SECRET = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
            InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        const val LINES = 4
        const val PRESS = 44
    }
}
