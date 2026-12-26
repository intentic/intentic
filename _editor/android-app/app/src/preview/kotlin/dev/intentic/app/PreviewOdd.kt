package dev.intentic.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * Debug builds only: words no fixture has and people write anyway. One word wider than any screen, a page of text with
 * no break, emoji made of many, right-to-left with numbers and code in it, combining marks stacked high, and nothing.
 * `--es cards odd` puts them on the board (PreviewBoard), `--ez odd true` in a conversation (PreviewConversation).
 */
internal object PreviewOdd {
    private val LONG_WORD = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen".repeat(4)
    private val LONG = "Move every price, coupon and trial of the annual plans to the new billing tables and keep the old ones readable. ".repeat(30).trim()
    private const val ARABIC = "أضف حذفًا ناعمًا إلى جدول users قبل الساعة 14:30 (المهمة #42)"
    private const val HEBREW = "הוסף deletedAt לטבלת users, 3 קבצים"
    private const val FAMILY = "👩‍👩‍👧‍👦🏳️‍🌈👍🏽🇵🇱 ship it 🚀🚀🚀"
    private const val STACKED = "Z̸̢̡̛̛̖̗̘̙̜̝̞̟̠͇̊̋̌̍̎̏̐̑̒̓̔̽̾͊͋͌å̷̧̨̗̘̙̜̝̞̟̋̌̍̎̏l̵̢̛̖̗̘̙̊̋̌g̶̡̖̗̘̊̋o"

    val TITLES = listOf(LONG_WORD, LONG, ARABIC, HEBREW, FAMILY, STACKED, "\n\n  \n", "a")

    /** A conversation of the same, as the daemon's rows: said, answered, in a list, a table, code and a quote. */
    fun rows(): String {
        val rows = JSONArray()
        var at = 1_760_870_700_000L
        fun row(role: String, text: String) {
            at += 60_000
            rows.put(JSONObject().put("role", role).put("text", text).apply {
                if (role == "user") put("sentAt", at) else put("run", "r1").put("openedAt", at)
            })
        }
        for (words in TITLES.filter(String::isNotBlank)) {
            row("user", words)
            row("assistant", "**$words**\n\n- $words\n- `$words`\n\n> $words\n\n| a | b |\n| --- | --- |\n| $words | 1 |\n\n```ts\nconst it = \"$words\";\n```")
        }
        row("user", "The last one.")
        return rows.toString()
    }
}
