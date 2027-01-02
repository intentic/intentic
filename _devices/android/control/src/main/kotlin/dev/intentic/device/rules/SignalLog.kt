package dev.intentic.device.rules

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream

/** The kinds of signal this app sends (PHONE_SIGNAL_KINDS in the contract). [urgent] ones wake the link; the rest wait for it. */
enum class SignalKind(val key: String, val urgent: Boolean) {
    RULE_MET("rule_met", true),
    DAY_USAGE("day_usage", false),
    APP_INSTALLED("app_installed", false),
    APP_REMOVED("app_removed", false),
    NOTICE_MATCHED("notice_matched", true),
    ACCESS_LOST("access_lost", true),
    ACCESS_RESTORED("access_restored", true),
    TIME_ASKED("time_asked", true),
    MANAGEMENT("management", true),
    ;

    companion object {
        fun of(key: String): SignalKind? = entries.firstOrNull { it.key == key }
    }
}

/** What a signal says, before it has a number. Every text is cut to what the contract carries. */
data class Signal(
    val kind: SignalKind,
    val at: Long,
    val pkg: String? = null,
    val label: String? = null,
    val rule: String? = null,
    val ruleKind: String? = null,
    val act: String? = null,
    val minutes: Int? = null,
    val what: String? = null,
    val title: String? = null,
    val phrase: String? = null,
    val text: String? = null,
    /** Package, label and minutes, the most used first. */
    val usage: List<Triple<String, String, Double>>? = null,
) {
    fun toJson(seq: Long): JSONObject {
        val json = JSONObject().put("seq", seq).put("at", at).put("kind", kind.key)
        fun text(key: String, value: String?, limit: Int) {
            if (!value.isNullOrEmpty()) json.put(key, Texts.cut(value, limit))
        }
        text("package", pkg, 255)
        text("label", label, 200)
        text("rule", rule, 64)
        text("ruleKind", ruleKind, 20)
        text("act", act, 20)
        minutes?.let { json.put("minutes", it) }
        text("what", what, 60)
        text("title", title, 200)
        text("phrase", phrase, 100)
        text("text", text, 500)
        usage?.let { used ->
            json.put("usage", JSONArray(used.take(MAX_USAGE).map { (pkg, label, minutes) -> JSONObject().put("package", pkg).put("label", Texts.cut(label, 200)).put("minutes", minutes) }))
        }
        return json
    }

    private companion object {
        const val MAX_USAGE = 100
    }
}

object Texts {
    /** At most [limit] characters, never through the middle of a pair: half an emoji is not text any more. */
    fun cut(text: String, limit: Int): String =
        when {
            text.length <= limit -> text
            Character.isHighSurrogate(text[limit - 1]) -> text.substring(0, limit - 1)
            else -> text.substring(0, limit)
        }
}

/**
 * Everything this phone has told its sandbox, or will: one file, one signal per line, numbered from 1 within an [epoch] that
 * is made up once per install and again when the pairing goes. It is two things at once. For the sandbox it is a queue:
 * [answer] hands out what follows the last it kept, and what it says it kept is never offered again. For the phone's own
 * user it is the record of what was said about them ([shown]), so the last [KEPT] stay after the sandbox has them.
 *
 * A line is on the disk before [add] returns. When the sandbox has not asked for [MAX_WAITING] signals the oldest go first:
 * a phone cut off for a season still says what happened last.
 */
class SignalLog(private val file: File, private val newEpoch: () -> String) {
    data class Shown(val json: JSONObject, val sent: Boolean)

    var epoch: String = ""
        private set
    private var next = 1L
    private var kept = 0L
    private val lines = ArrayList<JSONObject>()
    private var waitingCount = 0

    init {
        read()
    }

    @Synchronized
    fun add(signal: Signal): Long {
        val seq = next++
        val json = signal.toJson(seq)
        lines += json
        if (seq > kept) {
            waitingCount += 1
        }
        if (lines.size > KEPT + MAX_WAITING || waitingCount > MAX_WAITING) {
            trim()
            write()
        } else {
            append(json.toString())
        }
        return seq
    }

    /** `signals`: forget what the sandbox says it kept, and answer what follows. Another epoch, or none, starts at the first still waiting. */
    @Synchronized
    fun answer(ask: JSONObject): JSONObject {
        val theirs = ask.opt("epoch") as? String
        val after = (ask.opt("after") as? Number)?.toLong() ?: 0L
        if (theirs == epoch && after >= next) {
            // It kept more than this phone remembers sending, so the file lost its end. Numbers must never be used twice in an
            // epoch: a new one starts, and nothing said from here on is mistaken for something it already has.
            renew(keep = true)
        } else if (theirs == epoch && after > kept) {
            kept = after
            trim()
            write()
        }
        val batch = JSONArray()
        var totalWaiting = 0
        for (item in lines) {
            if (item.getLong("seq") > kept) {
                if (totalWaiting < BATCH) {
                    batch.put(item)
                }
                totalWaiting += 1
            }
        }
        return JSONObject().put("epoch", epoch).put("signals", batch).put("more", totalWaiting > BATCH)
    }

    /** How many the sandbox has not said it kept. */
    @Synchronized
    fun waiting(): Int = waitingCount

    /** Whether something that should be heard soon is still waiting. */
    @Synchronized
    fun urgentWaiting(): Boolean = waitingCount > 0 && lines.any { it.getLong("seq") > kept && SignalKind.of(it.optString("kind"))?.urgent == true }

    /** Newest first, for the phone's own screen. */
    @Synchronized
    fun shown(count: Int): List<Shown> = lines.asReversed().take(count).map { Shown(it, it.getLong("seq") <= kept) }

    /** The pairing went: what was said to one sandbox is not the next one's to read. */
    @Synchronized
    fun clear() = renew(keep = false)

    private fun renew(keep: Boolean) {
        val still = if (keep) lines.filter { it.getLong("seq") > kept } else emptyList()
        epoch = newEpoch()
        kept = 0
        next = 1
        lines.clear()
        still.forEach { lines += it.put("seq", next++) }
        waitingCount = lines.size
        write()
    }

    private fun trim() {
        val told = ArrayList<JSONObject>()
        val waiting = ArrayList<JSONObject>()
        for (item in lines) {
            if (item.getLong("seq") > kept) waiting += item else told += item
        }
        val keptTold = if (told.size > KEPT) told.subList(told.size - KEPT, told.size) else told
        val keptWaiting = if (waiting.size > MAX_WAITING) waiting.subList(waiting.size - MAX_WAITING, waiting.size) else waiting
        lines.clear()
        lines.addAll(keptTold)
        lines.addAll(keptWaiting)
        waitingCount = keptWaiting.size
    }

    private fun read() {
        val text = if (file.exists()) file.readText(Charsets.UTF_8) else ""
        val stored = text.lines().mapNotNull(::parse)
        val head = stored.firstOrNull { it.has("epoch") }
        if (head == null) {
            renew(keep = false)
            return
        }
        epoch = head.getString("epoch")
        kept = head.optLong("kept")
        // A line cut short by a phone that lost power was never answered to anyone: it is not there, and its number is free.
        lines += stored.filter { it.optLong("seq") > 0 && it.has("kind") }
        waitingCount = lines.count { it.getLong("seq") > kept }
        next = maxOf(head.optLong("next", 1), (lines.lastOrNull()?.getLong("seq") ?: 0) + 1, kept + 1)
        if (!text.endsWith("\n")) {
            // The next signal would be written on the end of the broken line, and be lost with it.
            write()
        }
    }

    private fun parse(line: String): JSONObject? =
        try {
            JSONObject(line)
        } catch (ignored: JSONException) {
            null
        }

    private fun append(line: String) = sync(FileOutputStream(file, true), "$line\n")

    /** The whole file again, beside the old one and then in its place, so a cut-short write leaves the old one whole. */
    private fun write() {
        file.parentFile?.mkdirs()
        val head = JSONObject().put("epoch", epoch).put("kept", kept).put("next", next)
        val fresh = File(file.path + ".new")
        FileOutputStream(fresh).use { stream ->
            val buffered = BufferedOutputStream(stream, 16 * 1024)
            buffered.write(head.toString().toByteArray(Charsets.UTF_8))
            buffered.write('\n'.code)
            for (item in lines) {
                buffered.write(item.toString().toByteArray(Charsets.UTF_8))
                buffered.write('\n'.code)
            }
            buffered.flush()
            stream.fd.sync()
        }
        if (!fresh.renameTo(file)) {
            // Only where a file cannot be renamed over another, which Android's own storage always allows.
            file.delete()
            fresh.renameTo(file)
        }
    }

    private fun sync(stream: FileOutputStream, text: String) = stream.use {
        it.write(text.toByteArray(Charsets.UTF_8))
        it.fd.sync()
    }

    companion object {
        const val BATCH = 200
        const val MAX_WAITING = 2_000
        const val KEPT = 300
    }
}
