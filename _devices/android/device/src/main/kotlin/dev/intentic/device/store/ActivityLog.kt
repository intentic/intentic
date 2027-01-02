package dev.intentic.device.store

import dev.intentic.device.protocol.ToolAudit
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File

/**
 * What the agent did on this phone, one JSON object per line in app storage: when, which tool, its arguments, how it
 * ended. The owner reads the last 100 in the app. Text the agent sent to be typed or written is cut to 40 characters,
 * so the log shows what happened without becoming a second copy of what was written.
 */
class ActivityLog(private val file: File, private val now: () -> Long = System::currentTimeMillis) : ToolAudit {
    data class Entry(val time: Long, val tool: String?, val args: String?, val text: String)

    private var cachedTail: ArrayDeque<Entry>? = null
    private var cachedLength = -1L
    private var cachedModified = -1L

    @Synchronized
    override fun record(tool: String, args: JSONObject, outcome: String) {
        val at = now()
        val redacted = redact(args)
        append(JSONObject().put("t", at).put("tool", tool).put("args", redacted).put("outcome", outcome), Entry(at, tool, redacted.toString(), outcome))
    }

    /** Something that happened to the link rather than a tool call: paired, paused, resumed. */
    @Synchronized
    fun event(text: String) {
        val at = now()
        append(JSONObject().put("t", at).put("event", text), Entry(at, null, null, text))
    }

    /** The newest [count] entries, newest first. */
    @Synchronized
    fun last(count: Int = SHOWN): List<Entry> {
        if (!file.exists()) {
            cachedTail = null
            cachedLength = -1L
            cachedModified = -1L
            return emptyList()
        }
        val length = file.length()
        val modified = file.lastModified()
        val held = cachedTail
        if (held != null && count <= SHOWN && length == cachedLength && modified == cachedModified) {
            return sliceReversed(held, count)
        }
        val want = maxOf(count, SHOWN)
        val entries = ArrayList<Entry>(minOf(want, 128))
        for (line in file.readLines(Charsets.UTF_8).asReversed()) {
            if (entries.size >= want) {
                break
            }
            val entry = parse(line) ?: continue
            entries += entry
        }
        val ring = ArrayDeque<Entry>(minOf(entries.size, SHOWN))
        val keepFrom = minOf(entries.size, SHOWN) - 1
        for (index in keepFrom downTo 0) {
            ring.addLast(entries[index])
        }
        cachedTail = ring
        cachedLength = length
        cachedModified = modified
        return if (entries.size <= count) entries else entries.subList(0, count)
    }

    @Synchronized
    fun clear() {
        file.delete()
        cachedTail = ArrayDeque()
        cachedLength = 0L
        cachedModified = 0L
    }

    private fun sliceReversed(ring: ArrayDeque<Entry>, count: Int): List<Entry> {
        val take = minOf(count, ring.size)
        val out = ArrayList<Entry>(take)
        for (i in 0 until take) {
            out += ring[ring.size - 1 - i]
        }
        return out
    }

    private fun parse(line: String): Entry? =
        try {
            val json = JSONObject(line)
            val event = json.optString("event", "")
            if (event.isNotEmpty()) {
                Entry(json.optLong("t"), null, null, event)
            } else {
                Entry(json.optLong("t"), json.optString("tool"), json.optJSONObject("args")?.toString(), json.optString("outcome"))
            }
        } catch (ignored: JSONException) {
            null
        }

    private fun append(json: JSONObject, entry: Entry) {
        val hadMatch = cachedTail != null && file.length() == cachedLength && file.lastModified() == cachedModified
        file.parentFile?.mkdirs()
        file.appendText(json.toString() + "\n", Charsets.UTF_8)
        if (file.length() > MAX_BYTES) {
            val kept = file.readLines(Charsets.UTF_8).takeLast(KEPT_LINES)
            file.writeText(kept.joinToString("\n", postfix = "\n"), Charsets.UTF_8)
        }
        if (hadMatch) {
            val ring = cachedTail!!
            ring.addLast(entry)
            while (ring.size > SHOWN) {
                ring.removeFirst()
            }
            cachedLength = file.length()
            cachedModified = file.lastModified()
        } else {
            cachedTail = null
        }
    }

    companion object {
        const val SHOWN = 100
        private const val MAX_BYTES = 256 * 1024L
        private const val KEPT_LINES = 500
        private const val TYPED_CHARS = 40
        private const val OTHER_CHARS = 200
        private val TYPED_KEYS = setOf("text", "content")

        /** The arguments as the log keeps them: `text` and `content` cut to 40 characters, any other string to 200, in a call's further steps too. */
        fun redact(args: JSONObject): JSONObject {
            val kept = JSONObject()
            val keys = args.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = args.get(key)
                kept.put(
                    key,
                    when (value) {
                        is String -> cut(value, if (key in TYPED_KEYS) TYPED_CHARS else OTHER_CHARS)
                        is JSONArray -> JSONArray((0 until value.length()).map { index -> value.get(index).let { if (it is JSONObject) redact(it) else it } })
                        else -> value
                    },
                )
            }
            return kept
        }

        private fun cut(value: String, limit: Int): String = if (value.length <= limit) value else value.take(limit) + "..."
    }
}
