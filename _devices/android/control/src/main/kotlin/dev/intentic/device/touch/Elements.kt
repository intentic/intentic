package dev.intentic.device.touch

import dev.intentic.device.tools.FrameMath
import dev.intentic.device.tools.ToolFailed
import java.util.IdentityHashMap

/** One line of a listing: what the node is, what it says, and the ref the agent acts on it by. */
class Element(
    val ref: String,
    val node: UiNode,
    val role: String,
    /** What it is called: its text, description or hint; empty when it has none. */
    val label: String,
    /** What a field holds. Null for anything that is not a field, for an empty one, and always for a password. */
    val value: String?,
    val flags: List<String>,
    val bounds: Bounds,
    val password: Boolean,
)

class Listing(
    val packageName: String?,
    val screenWidth: Int,
    val screenHeight: Int,
    val elements: List<Element>,
    /** How many earned a line, before the cut. */
    val total: Int,
    /** The tree was bigger than one listing reads, so some of the screen is missing. */
    val incomplete: Boolean,
)

/** The refs of the newest listing, and nothing older: a ref names an element of the screen as it was then. */
class RefTable {
    @Volatile
    private var current: Listing? = null

    fun store(listing: Listing) {
        current = listing
    }

    fun latest(): Listing? = current

    /** The element a ref names, or a sentence saying why not and what to do. */
    fun resolve(ref: String): Element {
        val listing = current ?: throw ToolFailed("There is no element listing yet: call ui_elements first, then use its refs.")
        val wanted = ref.trim().removePrefix("[").removeSuffix("]").lowercase()
        return listing.elements.firstOrNull { it.ref == wanted }
            ?: throw ToolFailed(
                "There is no element [$wanted] in the last listing" +
                    (if (listing.elements.isEmpty()) ", which had none" else " (it has [${listing.elements.first().ref}] to [${listing.elements.last().ref}])") +
                    ". Call ui_elements again.",
            )
    }
}

/**
 * The screen's tree as a flat list an agent can read and name: every visible node a person could operate or read, in
 * reading order, each with a ref. A control with no text of its own is called by the text inside it, and that text is not
 * listed twice. A password field is listed without its content.
 */
object Elements {
    const val MAX_SHOWN = 250
    private const val MAX_VISITED = 5_000
    private const val MAX_DEPTH = 80
    private const val MAX_LABEL = 80

    fun list(root: UiNode, screenWidth: Int, screenHeight: Int): Listing {
        val found = ArrayList<Pending>()
        var total = 0
        var visited = 0
        var incomplete = false
        var readableCache: IdentityHashMap<UiNode, List<UiNode>>? = null

        fun cachedReadable(node: UiNode): List<UiNode> {
            val cache = readableCache ?: IdentityHashMap<UiNode, List<UiNode>>().also { readableCache = it }
            return cache.getOrPut(node) { node.readable }
        }

        fun derivedLabel(node: UiNode): String {
            val parts = ArrayList<String>(3)
            fun gather(from: UiNode, depth: Int) {
                if (parts.size >= 3 || depth > 6 || !from.isVisibleToUser) {
                    return
                }
                for (child in cachedReadable(from)) {
                    // A field, or a control with a line of its own, is not part of what its neighbour is called.
                    if (child.isPassword || child.isEditable || interactive(child)) {
                        continue
                    }
                    val text = clean(child.text).ifEmpty { clean(child.contentDescription) }
                    if (text.isNotEmpty()) {
                        parts += text
                    }
                    gather(child, depth + 1)
                }
            }
            gather(node, 0)
            return when (parts.size) {
                0 -> ""
                1 -> parts[0]
                // Repeated text counts toward the descent limit, but appears only once in the label.
                else -> parts.distinct().joinToString(" ")
            }
        }

        fun walk(node: UiNode, depth: Int, absorbed: Boolean) {
            visited += 1
            if (visited > MAX_VISITED || depth > MAX_DEPTH) {
                incomplete = true
                return
            }
            if (!node.isVisibleToUser || node.isSealed) {
                return
            }
            val own = ownLabel(node)
            val interactive = interactive(node)
            val derived = if (own.isEmpty() && interactive && !node.isEditable && !node.isPassword) derivedLabel(node) else ""
            val label = own.ifEmpty { derived }
            val scrollable = node.isScrollable
            val textOnly = !interactive && !scrollable
            if ((interactive || scrollable || label.isNotEmpty()) && !(absorbed && textOnly)) {
                val bounds = node.bounds
                if (!bounds.isEmpty) {
                    total += 1
                    if (found.size < MAX_SHOWN) {
                        found += Pending(node, label, valueOf(node), bounds)
                    }
                }
            }
            // What an operable node swallowed as its name is not listed again below it.
            val below = absorbed || derived.isNotEmpty()
            val children = readableCache?.remove(node) ?: node.readable
            for (child in children) {
                walk(child, depth + 1, below)
            }
        }
        walk(root, 0, false)

        val elements = ArrayList<Element>(found.size)
        for (index in found.indices) {
            val pending = found[index]
            val node = pending.node
            elements += Element("e${index + 1}", node, roleOf(node), cut(pending.label), pending.value, flagsOf(node), pending.bounds, node.isPassword)
        }
        return Listing(root.packageName, screenWidth, screenHeight, elements, total, incomplete || total > found.size)
    }

    private class Pending(val node: UiNode, val label: String, val value: String?, val bounds: Bounds)

    private fun interactive(node: UiNode): Boolean = node.isClickable || node.isLongClickable || node.isEditable || node.isCheckable

    /** What the node calls itself. A field is named by its description or hint, never by what is typed in it. */
    fun ownLabel(node: UiNode): String {
        if (node.isEditable || node.isPassword) {
            return clean(node.contentDescription).ifEmpty { clean(node.hintText) }.ifEmpty { if (node.isShowingHint) clean(node.text) else "" }
        }
        return clean(node.text).ifEmpty { clean(node.contentDescription) }.ifEmpty { clean(node.hintText) }
    }

    private fun valueOf(node: UiNode): String? {
        if (node.isPassword || !node.isEditable || node.isShowingHint) {
            return null
        }
        return clean(node.text).ifEmpty { null }?.let(::cut)
    }

    /** A short word for what the node is. */
    fun roleOf(node: UiNode): String {
        if (node.isPassword) return "password field"
        if (node.isEditable) return "text field"
        val full = node.className
        val name = if (full == null) "" else {
            val dot = full.lastIndexOf('.')
            if (dot >= 0) full.substring(dot + 1) else full
        }
        return when {
            name.contains("Switch") || name.contains("Toggle") -> "switch"
            name.contains("CheckBox") -> "checkbox"
            name.contains("RadioButton") -> "radio button"
            name.contains("Button") -> "button"
            name.contains("Spinner") -> "dropdown"
            name.contains("SeekBar") || name.contains("Slider") -> "slider"
            name.contains("Image") -> "image"
            name.contains("WebView") -> "web view"
            name.contains("Tab") -> "tab"
            node.isScrollable -> "scrolling area"
            node.isCheckable -> "checkbox"
            node.isClickable -> "control"
            else -> "text"
        }
    }

    fun flagsOf(node: UiNode): List<String> {
        val clickable = node.isClickable
        val longClickable = node.isLongClickable
        val checkable = node.isCheckable
        val scrollable = node.isScrollable
        val focused = node.isFocused
        val disabled = !node.isEnabled
        val filledPassword = node.isPassword && !node.text.isNullOrEmpty()
        if (!clickable && !longClickable && !checkable && !scrollable && !focused && !disabled && !filledPassword) {
            return emptyList()
        }
        val flags = ArrayList<String>(3)
        if (clickable) flags += "clickable"
        if (longClickable) flags += "long-clickable"
        if (checkable) flags += if (node.isChecked) "checked" else "unchecked"
        if (scrollable) flags += "scrollable"
        if (focused) flags += "focused"
        if (disabled) flags += "disabled"
        if (filledPassword) flags += "filled"
        return flags
    }

    /** The element at a point: the smallest one that contains it, so a button wins over the list it sits in. */
    fun hitTest(listing: Listing, x: Int, y: Int): Element? {
        var best: Element? = null
        var bestArea = Long.MAX_VALUE
        for (element in listing.elements) {
            if (element.bounds.contains(x, y)) {
                val area = element.bounds.area
                if (best == null || area < bestArea) {
                    best = element
                    bestArea = area
                }
            }
        }
        return best
    }

    /** The listing as the agent reads it. Positions are in [frame]'s pixels when it shows this screen, else in phone pixels. */
    fun format(listing: Listing, appLabel: String?, frame: FrameMath.Frame?): String {
        val inFrame = frame != null && frame.phoneWidth == listing.screenWidth && frame.phoneHeight == listing.screenHeight
        val shownNote = if (listing.elements.size < listing.total) ", the first ${listing.elements.size} shown" else ""
        val header = "Foreground app: ${appLabel ?: listing.packageName ?: "unknown"}${if (appLabel != null && listing.packageName != null) " (${listing.packageName})" else ""}. " +
            "${listing.total} elements$shownNote" +
            (if (listing.incomplete && listing.elements.size == listing.total) "; the screen has more than could be read, so some are missing" else "") + "."
        if (listing.elements.isEmpty()) {
            return "$header This screen offers nothing to its accessibility tree; use a screenshot and coordinates instead."
        }
        val where = if (inFrame) "Positions are pixels in f${frame!!.id}." else "Positions are phone pixels (${listing.screenWidth}x${listing.screenHeight}); take a screenshot to read coordinates in a frame."
        val out = StringBuilder(header.length + where.length + listing.elements.size * 64)
        out.append(header).append('\n').append(where).append(" Act on an element by its ref with ui_act; refs hold until the next listing.")
        for (element in listing.elements) {
            out.append("\n[").append(element.ref).append("] ").append(element.role)
            if (element.label.isNotEmpty()) {
                out.append(' ')
                appendQuoted(out, element.label)
            }
            if (element.value != null) {
                out.append(" = ")
                appendQuoted(out, element.value)
            }
            val b = element.bounds
            if (inFrame) {
                val box = FrameMath.toFrame(frame!!, b.left, b.top, b.right, b.bottom)
                out.append(" at ").append(box.x).append(',').append(box.y).append(' ').append(box.width).append('x').append(box.height)
            } else {
                out.append(" at ").append(b.left).append(',').append(b.top).append(' ').append(b.width).append('x').append(b.height)
            }
            if (element.flags.isNotEmpty()) {
                out.append(" (")
                for (i in element.flags.indices) {
                    if (i > 0) out.append(", ")
                    out.append(element.flags[i])
                }
                out.append(')')
            }
        }
        return out.toString()
    }

    private fun appendQuoted(out: StringBuilder, text: String) {
        out.append('"')
        if (text.indexOf('"') < 0) {
            out.append(text)
        } else {
            for (i in text.indices) {
                val c = text[i]
                out.append(if (c == '"') '\'' else c)
            }
        }
        out.append('"')
    }

    private fun isRegexSpace(c: Char): Boolean = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000B' || c == '\u000C'

    private fun clean(text: CharSequence?): String {
        if (text == null || text.isEmpty()) return ""
        val s = text.toString()
        val len = s.length
        var start = 0
        while (start < len && s[start].isWhitespace()) start += 1
        var end = len
        while (end > start && s[end - 1].isWhitespace()) end -= 1
        if (start == end) return ""
        var prevSpace = false
        var dirty = false
        for (i in start until end) {
            val c = s[i]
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
        if (!dirty) return if (start == 0 && end == len) s else s.substring(start, end)
        val out = StringBuilder(end - start)
        prevSpace = false
        for (i in start until end) {
            val c = s[i]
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

    private fun cut(text: String): String = if (text.length <= MAX_LABEL) text else text.take(MAX_LABEL) + "..."
}
