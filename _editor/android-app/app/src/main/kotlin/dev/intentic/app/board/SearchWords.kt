package dev.intentic.app.board

/**
 * How the filter reads a query, by the web's one rule (`matchOf` and `termHits`, sandbox-contract `agent-search.ts`):
 * its words together, any gap between them ("sign in" finds "sign-in"), or each of them where a word starts; two letters
 * alone find the words they open. Capitals count only when [matchCase] says so, and a space at either end never does, which a
 * phone's keyboard leaves after every word it finishes.
 */
class SearchWords(query: String, private val matchCase: Boolean = false) {
    private val typed = query.trim().split(SPACES).filter(String::isNotEmpty)
    private val together: Regex?
    private val apart: List<Regex>

    init {
        val opens = if (typed.size == 1 && TWO_LETTERS.matches(typed[0])) OPENS else ""
        together = if (typed.isEmpty()) null else pattern(opens + typed.joinToString(GAP, transform = Regex::escape))
        // A mark standing alone ("&") is no word to look for.
        val words = typed.distinct().filter(LETTER::containsMatchIn)
        apart = if (words.size > 1) words.map { pattern(OPENS + Regex.escape(it)) } else emptyList()
    }

    fun found(text: String): Boolean =
        together != null && (together.containsMatchIn(text) || (apart.isNotEmpty() && apart.all { it.containsMatchIn(text) }))

    /** Where [text] holds them, in order: together, else each of them (a quote may hold only some). */
    fun marks(text: String): List<IntRange> {
        val whole = together?.findAll(text)?.map { it.range }?.toList().orEmpty()
        if (whole.isNotEmpty()) return whole
        // "side" and "sidebar" can start at one place: the longer covers the other.
        val each = apart.flatMap { word -> word.findAll(text).map { it.range } }.sortedWith(compareBy({ it.first }, { -it.last }))
        val marks = ArrayList<IntRange>()
        for (mark in each) if (marks.isEmpty() || mark.first > marks.last().last) marks += mark
        return marks
    }

    private fun pattern(text: String) = if (matchCase) Regex(text) else Regex(text, RegexOption.IGNORE_CASE)

    private companion object {
        // What words are made of; everything else is a gap between them.
        const val CLASS = "\\p{L}\\p{N}\\p{M}"
        const val GAP = "[^$CLASS]+"
        const val OPENS = "(?<![$CLASS])"
        val LETTER = Regex("[$CLASS]")
        val SPACES = Regex("\\s+")
        // Two letters of a script that sets its words apart; two of Chinese or Japanese are a word, wherever they stand.
        val TWO_LETTERS = Regex("[\\p{script=Latin}\\p{script=Cyrillic}\\p{script=Greek}\\p{N}]{2}")
    }
}
