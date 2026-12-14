package dev.intentic.app.conversation

/**
 * The composer's reading of its own words, pure so it is tested without a screen: the `@` token at the caret, the `/`
 * command a draft starts with, and the files the words still mention. The web's rules (`useMentions.ts`,
 * `slashCommands.ts`), so a draft reads the same in both.
 */
object ComposerText {
    /** An `@` token ending at the caret: the `@`'s index and what follows it so far. */
    data class Mention(val start: Int, val query: String)

    /** The command a draft starts with: its first word, without the slash, and what follows it. */
    data class Slash(val name: String, val args: String)

    /**
     * The `@` token ending at [caret]: an `@` at the start or after whitespace, with no whitespace between it and the
     * caret. Null otherwise.
     */
    fun mentionAt(text: String, caret: Int): Mention? {
        if (caret < 0 || caret > text.length) return null
        val upto = text.substring(0, caret)
        val start = upto.lastIndexOf('@')
        if (start == -1) return null
        if (start > 0 && !upto[start - 1].isWhitespace()) return null
        val query = upto.substring(start + 1)
        if (query.any(Char::isWhitespace)) return null
        return Mention(start, query)
    }

    /**
     * [text] with the token [mention] names (its `@` included) replaced by [replacement], and where the caret goes. An
     * empty replacement also drops the space that would be left doubled or leading.
     */
    fun replaceMention(text: String, mention: Mention, caret: Int, replacement: String): Pair<String, Int> {
        val before = text.substring(0, mention.start)
        var after = text.substring(caret)
        if (replacement.isEmpty() && (before.isEmpty() || before.last().isWhitespace()) && after.firstOrNull()?.isWhitespace() == true) {
            after = after.substring(1)
        }
        return "$before$replacement$after" to mention.start + replacement.length
    }

    /** A picked file as the words carry it, with the space that ends the token. */
    fun fileMention(path: String): String = "@$path "

    /**
     * The workspace paths the words `@`-mention, as the web reads them (`sandbox-contract/text/mentions.ts`): an `@` at
     * the start or after whitespace, then a token with a `/` or a `.`, its trailing punctuation dropped. Never an
     * absolute, home, drive or climbing path, nor a copied `@scope/package:script`; at most [MENTION_LIMIT].
     */
    fun mentions(text: String): List<String> =
        TOKEN.findAll(text)
            .map { it.groupValues[1].trimEnd('.', ',', ';', ':', '!', '?', ')') }
            .filter { ('/' in it || '.' in it) && !PACKAGE_SCRIPT.matches(it) && !OUTSIDE_WORKSPACE.containsMatchIn(it) }
            .distinct()
            .take(MENTION_LIMIT)
            .toList()

    /** How many mentions a message may carry; a pasted log's twenty-first is left as words. */
    const val MENTION_LIMIT = 20
    private val TOKEN = Regex("""(?:^|\s)@([^\s@]+)""")
    private val PACKAGE_SCRIPT = Regex("""^[^/]+/[^/]+:[^/]+$""")
    private val OUTSIDE_WORKSPACE = Regex("""^(?:[/~]|[A-Za-z]:[\\/]|\.\.(?:[/\\]|$))""")

    /** The command a `/`-led draft runs as, as the CLI parses it: up to the first whitespace. Null for a message. */
    fun slash(text: String): Slash? {
        val words = text.trimStart()
        if (!words.startsWith("/")) return null
        val name = words.substring(1).takeWhile { !it.isWhitespace() }
        if (name.isEmpty()) return null
        return Slash(name, words.substring(1 + name.length).trim())
    }

    /** The word being typed after a leading `/`, while the caret is still in it: what the `/` list filters by. */
    fun slashTyping(text: String, caret: Int): String? {
        if (!text.startsWith("/") || caret < 1) return null
        val word = text.substring(1, caret)
        return if (word.any(Char::isWhitespace)) null else word
    }
}

/**
 * The `/` commands the editor answers itself rather than sending them to the agent (`slashCommands.ts` LOCAL_COMMANDS),
 * in the web's order. [native] says which this app answers; the rest are said to be unavailable here, never sent as
 * words the agent would read as a task.
 */
enum class LocalCommand(val word: String, val aliases: List<String> = emptyList(), val hinted: Boolean = false, val native: Boolean = true) {
    HELP("help"),
    USAGE("usage", listOf("cost", "stats"), native = false),
    CONTEXT("context", native = false),
    MODEL("model", hinted = true),
    EFFORT("effort", hinted = true),
    PLAN("plan", hinted = true),
    STATUS("status"),
    TODOS("todos", native = false),
    CLEAR("clear", listOf("new", "reset")),
    RENAME("rename", hinted = true, native = false),
    COPY("copy", native = false),
    STOP("stop"),
    CONFIG("config", listOf("settings"), native = false);

    fun answers(name: String): Boolean = word == name || name in aliases

    companion object {
        /** The command a typed word runs as, by its name or an alias, unless the agent publishes one of that name. */
        fun of(name: String, agent: Collection<String> = emptyList()): LocalCommand? =
            entries.firstOrNull { it.answers(name) }?.takeUnless { it.word in agent }

        /** Those a typed word could still become, ranked as the web ranks them: the one it names first. */
        fun matching(needle: String): List<LocalCommand> =
            entries.filter { it.native && (it.word.contains(needle, ignoreCase = true) || it.aliases.any { alias -> alias.contains(needle) }) }
                .sortedBy { if (it.answers(needle)) 0 else 1 }
    }
}
