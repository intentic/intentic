package dev.intentic.app.conversation

import android.app.Activity
import android.text.Editable
import android.text.TextWatcher
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.ageOf
import dev.intentic.app.core.BoardCard

/**
 * The Chats sheet the title opens, as the web's chat switcher: New agent, the chat open now, a search over the titles,
 * and the sandbox's chats newest first. Picking one shows it in place of this one.
 */
class ChatsSheet(private val activity: Activity, private val current: String?, private val pick: (String?) -> Unit) {
    fun show(cards: List<BoardCard>) {
        val sheet = Sheet(activity, activity.getString(R.string.chat_chat_switcher_sheet_chats))
        val ui = sheet.ui
        sheet.row(R.drawable.ic_add, activity.getString(R.string.chat_words_new_agent), tint = R.color.link, ink = R.color.link) {
            sheet.dismiss()
            pick(null)
        }
        // The open chat, marked: a draft has no card to find it by.
        val untitled = activity.getString(R.string.agents_agent_status_untitled_agent)
        val here = cards.firstOrNull { it.id == current }
        sheet.row(
            if (current == null) R.drawable.ic_status_draft else R.drawable.ic_chat_bubble,
            here?.title ?: activity.getString(if (current == null) R.string.chat_words_new_agent else R.string.agents_agent_status_untitled_agent),
            tint = R.color.link,
            ink = R.color.link,
        ) { sheet.dismiss() }.view.background = ui.surface(R.color.primary_tint, radius = 10)
        val search = ui.field(activity.getString(R.string.chat_words_search_chats_ellipsis)).apply {
            setCompoundDrawablesRelativeWithIntrinsicBounds(ui.icon(R.drawable.ic_chats_search, R.color.subtle), null, null, null)
            compoundDrawablePadding = ui.dp(8)
        }
        sheet.add(ui.spaced(search, top = 8, bottom = 4).apply {
            (layoutParams as LinearLayout.LayoutParams).apply {
                marginStart = ui.dp(16)
                marginEnd = ui.dp(16)
            }
        })
        val listed = ui.column()
        sheet.add(listed)
        val ages = AgeText(activity)
        val now = System.currentTimeMillis()
        val others = cards.filter { it.id != current }.sortedByDescending { it.updatedAt }
        fun fill(query: String) {
            listed.removeAllViews()
            val words = query.trim()
            val found = others.filter { words.isEmpty() || (it.title ?: untitled).contains(words, ignoreCase = true) }.take(SHOWN)
            if (found.isEmpty()) {
                listed.addView(ui.text(activity.getString(R.string.chat_past_chat_list_no_matching_chats), Ui.Type.BODY, R.color.subtle).apply {
                    setPadding(ui.dp(20), ui.dp(16), ui.dp(20), ui.dp(16))
                })
            }
            for (card in found) {
                val title = ui.text(card.title ?: untitled, Ui.Type.ITEM).apply {
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                }
                val age = ui.text(ages.of(ageOf(card.updatedAt, now)), Ui.Type.META, R.color.subtle)
                listed.addView(ui.column(title, age).apply {
                    minimumHeight = ui.dp(56)
                    setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(8))
                    background = ui.ripple()
                    isClickable = true
                    isFocusable = true
                    setOnClickListener {
                        sheet.dismiss()
                        pick(card.id)
                    }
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

    private companion object {
        /** Rows drawn at once: the search narrows the rest. */
        const val SHOWN = 60
    }
}
