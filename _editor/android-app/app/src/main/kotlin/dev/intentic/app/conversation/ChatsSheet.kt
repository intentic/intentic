package dev.intentic.app.conversation

import android.app.Activity
import android.text.Editable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.CardWords
import dev.intentic.app.board.RingView
import dev.intentic.app.board.ageOf
import dev.intentic.app.board.titled
import dev.intentic.app.core.BoardCard
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui

/**
 * The Chats sheet the title opens, as the web's chat switcher: a search over the titles, New agent, and the sandbox's
 * chats newest first, each with its ring and what it waits on, the one open now marked where it stands among them.
 * Agents another chat started, and those filed away, are left to the search: they are that chat's, or done with.
 * Picking one shows it in place of this one.
 */
class ChatsSheet(private val activity: Activity, private val current: String?, private val pick: (String?) -> Unit) {
    fun show(cards: List<BoardCard>) {
        val sheet = Sheet(activity, activity.getString(R.string.chat_chat_switcher_sheet_chats), searched = true)
        val ui = sheet.ui
        val search = ui.field(activity.getString(R.string.chat_words_search_chats_ellipsis)).apply {
            setCompoundDrawablesRelativeWithIntrinsicBounds(ui.icon(R.drawable.ic_chats_search, R.color.subtle), null, null, null)
            compoundDrawablePadding = ui.dp(8)
        }
        sheet.pin(ui.spaced(search, bottom = 4).apply {
            (layoutParams as LinearLayout.LayoutParams).apply {
                marginStart = ui.dp(16)
                marginEnd = ui.dp(16)
            }
        })
        val said = AppState.snapshot.words
        val untitled = activity.getString(said.untitledAgent)
        val ages = AgeText(activity)
        val now = System.currentTimeMillis()
        val newest = cards.sortedByDescending { it.updatedAt }
        val own = newest.filter { (it.host == null && !it.archived) || it.id == current }
        fun fill(query: String) {
            sheet.list.removeAllViews()
            val words = query.trim()
            if (words.isEmpty()) {
                sheet.row(R.drawable.ic_add, activity.getString(said.newAgent), tint = R.color.link, ink = R.color.link) {
                    sheet.dismiss()
                    pick(null)
                }
            }
            val found = (if (words.isEmpty()) own else newest.filter { (it.title ?: untitled).contains(words, ignoreCase = true) }).take(SHOWN)
            if (found.isEmpty() && words.isNotEmpty()) {
                sheet.add(ui.text(activity.getString(R.string.chat_past_chat_list_no_matching_chats), Ui.Type.BODY, R.color.subtle).apply {
                    setPadding(ui.dp(20), ui.dp(16), ui.dp(20), ui.dp(16))
                })
            }
            for (card in found) {
                sheet.add(chat(ui, card, card.title ?: untitled, ages.of(ageOf(card.updatedAt, now))) {
                    sheet.dismiss()
                    pick(card.id)
                })
            }
        }
        fill("")
        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit

            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit

            override fun afterTextChanged(text: Editable?) = fill(text?.toString().orEmpty())
        })
        sheet.show()
    }

    // One chat: its ring, its title, and what it waits on or how it stands before when it last did something. One stop
    // for TalkBack.
    private fun chat(ui: Ui, card: BoardCard, named: String, age: String, onClick: () -> Unit): View {
        val here = card.id == current
        val ring = RingView(activity, RING).apply { show(card.ring, quiet = card.archived, children = 0) }
        val title = ui.text(card.short?.let(ui::titled) ?: named, if (here) Ui.Type.ITEM.weighted(600) else Ui.Type.ITEM, if (here) R.color.link else R.color.content).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val words = AppState.snapshot.words
        val chip = CardWords.chip(activity, card, words)
        val stands = chip?.text ?: CardWords.status(activity, card, words)
        val said = SpannableStringBuilder(stands).apply {
            setSpan(ForegroundColorSpan(ui.color(chip?.tag?.words ?: R.color.subtle)), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append(" · ").append(age)
        }
        return ui.row(ring, ui.column(title, ui.text(said, Ui.Type.META, R.color.subtle)).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(12) }
        }).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = ui.dp(56)
            setPadding(ui.dp(18), ui.dp(8), ui.dp(20), ui.dp(8))
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            isSelected = here
            contentDescription = "$named, $stands, $age"
            setOnClickListener { onClick() }
        }
    }

    private companion object {
        const val RING = 24f
        /** Rows drawn at once: the search narrows the rest. */
        const val SHOWN = 60
    }
}
