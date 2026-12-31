package dev.intentic.app.board

import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.text.style.ForegroundColorSpan
import android.text.style.StrikethroughSpan
import android.text.style.UnderlineSpan
import dev.intentic.app.R
import dev.intentic.app.core.CardTitle
import dev.intentic.app.core.TitleMark
import dev.intentic.app.ui.Ui

/**
 * A title as a list draws it (the web's `SessionTitle.vue`): what it is about in the row's own ink, what about it a step
 * quieter, underlined where a fix found it broken and struck through where a removal takes it out. A screen reader is told
 * the whole sentence instead.
 */
fun Ui.titled(short: CardTitle): CharSequence {
    val detail = short.detail ?: return short.subject
    val text = SpannableStringBuilder(short.subject).append(EN_SPACE)
    val from = text.length
    text.append(detail)
    fun wear(span: Any) = text.setSpan(span, from, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    wear(ForegroundColorSpan(color(R.color.muted)))
    wear(Ui.FaceSpan(face(R.font.public_sans, weight(400))))
    when (short.mark) {
        TitleMark.Broken -> wear(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) Broken(color(R.color.danger), px(1f)) else UnderlineSpan())
        TitleMark.Gone -> wear(StrikethroughSpan())
        null -> Unit
    }
    return text
}

// An underline in an ink of its own, which a phone from before Android 10 has only in the text's.
@androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
private class Broken(private val ink: Int, private val thick: Float) : CharacterStyle() {
    override fun updateDrawState(paint: TextPaint) {
        paint.underlineColor = ink
        paint.underlineThickness = thick
    }
}

private const val EN_SPACE = '\u2002'
