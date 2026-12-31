package dev.intentic.app.recovery

/**
 * The link an Intentic OS PC puts in the QR code beside its recovery key, which the phone's own camera opens:
 * `https://intentic.dev/phone/key#HBJUFRFKVRDICBNIJLJJVIEEK&ROG+Strix+G731GV`. After the `#`, the key's 25 capitals with no
 * dashes, then, where the PC has a name, `&` and that name: letters, digits, `.`, `_`, `-`, and `+` for a space, at most 21
 * of them. The key rides the fragment, which a browser never sends to a server. A link that does not hold a key whose
 * every group checks is refused, and nothing of it is kept or shown.
 */
object KeyLink {
    const val PAGE = "https://intentic.dev/phone/key"

    /** What a link holds. */
    sealed interface Read {
        data class Key(val key: RecoveryKey) : Read

        /** No key: [group] is the first that does not check, from 1, or null when it is no key at all. */
        data class Refused(val group: Int?) : Read
    }

    private const val NAME_MOST = 21
    private val NAME = Regex("[A-Za-z0-9._+-]{0,$NAME_MOST}")

    fun read(link: String): Read {
        val fragment = fragmentOf(link) ?: return Read.Refused(null)
        val letters = fragment.substringBefore('&')
        val named = if ('&' in fragment) fragment.substringAfter('&') else ""
        if (letters.length != RecoveryKey.GROUPS * RecoveryKey.SIZE || letters.any { it !in RecoveryKey.LETTERS } || !NAME.matches(named)) {
            return Read.Refused(null)
        }
        RecoveryKey.wrongGroup(letters)?.let { return Read.Refused(it) }
        val pc = named.replace('+', ' ').trim().replace(Regex(" {2,}"), " ").ifEmpty { null }
        return Read.Key(RecoveryKey(letters, pc))
    }

    // Only this page's link, as the PC prints it or as a browser writes it back with the site's slash; no query.
    private fun fragmentOf(link: String): String? {
        val at = link.indexOf('#')
        if (at < 0) return null
        val page = link.substring(0, at)
        return if (page.equals(PAGE, ignoreCase = true) || page.equals("$PAGE/", ignoreCase = true)) link.substring(at + 1) else null
    }
}
