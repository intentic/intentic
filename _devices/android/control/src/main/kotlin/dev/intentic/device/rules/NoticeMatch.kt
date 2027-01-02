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
    private var cachedWatch: NoticeWatch? = null
    private var cachedPhrases: List<Pair<String, String>> = emptyList()

    fun match(record: NoticeRecord, watch: NoticeWatch): Matched? {
        if (!watch.apps.covers(record.pkg)) {
            return null
        }
        val title = plain(record.title)
        val text = plain(record.text)
        val phrases = normalized(watch)
        for ((phrase, wanted) in phrases) {
            val atText = text.indexOf(wanted, ignoreCase = true)
            val from: String
            val at: Int
            if (atText >= 0) {
                from = text
                at = atText
            } else {
                val atTitle = title.indexOf(wanted, ignoreCase = true)
                if (atTitle < 0) continue
                from = title
                at = atTitle
            }
            val around = around(from, at, wanted.length)
            return if (again("${record.pkg}\n$phrase\n$title\n$around")) null else Matched(phrase, title, around)
        }
        return null
    }

    private fun normalized(watch: NoticeWatch): List<Pair<String, String>> {
        if (watch === cachedWatch) {
            return cachedPhrases
        }
        val built = watch.phrases.map { it to plain(it) }
        cachedWatch = watch
        cachedPhrases = built
        return built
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

        private fun isRegexSpace(c: Char): Boolean = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000B' || c == '\u000C'

        /** Line breaks and runs of spaces are how a notification is laid out, not what it says. */
        fun plain(text: String): String {
            val len = text.length
            var start = 0
            while (start < len && text[start].isWhitespace()) start += 1
            var end = len
            while (end > start && text[end - 1].isWhitespace()) end -= 1
            if (start == end) return ""
            var prevSpace = false
            var dirty = false
            for (i in start until end) {
                val c = text[i]
                if (isRegexSpace(c)) {
                    if (c != ' ' || prevSpace) {
                        dirty = true
                        break
                    }
                    prevSpace = true
                } else {
                    prevSpace = false
                }
            }
            if (!dirty) return if (start == 0 && end == len) text else text.substring(start, end)
            val out = StringBuilder(end - start)
            prevSpace = false
            for (i in start until end) {
                val c = text[i]
                if (isRegexSpace(c)) {
                    if (!prevSpace) {
                        out.append(' ')
                        prevSpace = true
                    }
                } else {
                    out.append(c)
                    prevSpace = false
                }
            }
            return out.toString()
        }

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
            val end = minOf(from + AROUND_CHARS, text.length)
            val safeEnd = if (end < text.length && Character.isHighSurrogate(text[end - 1])) end - 1 else end
            return text.substring(from, safeEnd)
        }
    }
}
