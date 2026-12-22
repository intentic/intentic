package dev.intentic.device.rules

import dev.intentic.device.tools.NoticeRecord

/** What of a notification is reported: the phrase it held and the words around it, never the whole of a longer one. */
data class Matched(val phrase: String, val title: String, val around: String)

/**
 * Notifications compared with the phrases a policy watches for, here on the phone. One that holds none of them goes no
 * further than this file. A chat app posts the same message again with every update, so the same words from the same app
 * are said once.
 */
class NoticeMatcher(private val now: () -> Long) {
    private val seen = LinkedHashMap<String, Long>()

    fun match(record: NoticeRecord, watch: NoticeWatch): Matched? {
        if (!watch.apps.covers(record.pkg)) {
            return null
        }
        val title = plain(record.title)
        val text = plain(record.text)
        for (phrase in watch.phrases) {
            val wanted = plain(phrase)
            val from = if (text.contains(wanted, ignoreCase = true)) text else if (title.contains(wanted, ignoreCase = true)) title else continue
            val around = around(from, from.indexOf(wanted, ignoreCase = true), wanted.length)
            return if (again("${record.pkg}\n$phrase\n$title\n$around")) null else Matched(phrase, title, around)
        }
        return null
    }

    private fun again(key: String): Boolean {
        val at = now()
        seen.values.removeAll { at - it > SAME_MS || it > at }
        val known = seen.put(key, at) != null
        while (seen.size > MAX_SEEN) {
            seen.remove(seen.keys.first())
        }
        return known
    }

    companion object {
        const val AROUND_CHARS = 200
        private const val SAME_MS = 60 * 60_000L
        private const val MAX_SEEN = 200

        /** Line breaks and runs of spaces are how a notification is laid out, not what it says. */
        fun plain(text: String): String = text.replace(Regex("\\s+"), " ").trim()

        /** At most [AROUND_CHARS] characters with the match in the middle. */
        fun around(text: String, at: Int, length: Int): String {
            if (text.length <= AROUND_CHARS) {
                return text
            }
            val spare = maxOf(0, AROUND_CHARS - length)
            var from = (at - spare / 2).coerceIn(0, text.length - AROUND_CHARS)
            if (from > 0 && Character.isLowSurrogate(text[from])) {
                from += 1
            }
            return Texts.cut(text.substring(from), AROUND_CHARS)
        }
    }
}
