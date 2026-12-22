package dev.intentic.device.rules

import dev.intentic.device.MemoryKv
import dev.intentic.device.store.KeyValue
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.LocalDateTime
import java.time.ZoneId

/** A clock a test moves. [pass] is time going by; [set] is somebody changing the clock, which no duration may notice. */
class FakeClock(at: String = "2026-12-21T12:00", var where: ZoneId = ZoneId.of("Europe/Warsaw")) : RuleClock {
    private var wall = millis(at)
    private var elapsed = 1_000_000L

    override fun wall(): Long = wall

    override fun elapsed(): Long = elapsed

    override fun zone(): ZoneId = where

    fun millis(at: String): Long = LocalDateTime.parse(at).atZone(where).toInstant().toEpochMilli()

    fun pass(ms: Long) {
        wall += ms
        elapsed += ms
    }

    fun minutes(count: Number) = pass((count.toDouble() * 60_000).toLong())

    fun set(at: String) {
        wall = millis(at)
    }

    /** The phone restarted: the wall clock went on, the other one starts over. */
    fun reboot(offMs: Long) {
        wall += offMs
        elapsed = 5_000
    }

    /** Lets time go by up to a moment. */
    fun until(at: String) = pass(millis(at) - wall)
}

const val VIDEO = "com.example.video"
const val FEED = "com.example.feed"
const val SHOP = "com.example.shop"
const val MUSIC = "com.example.music"
const val DIALLER = "com.example.dialler"
const val HOME = "com.example.home"
const val OURS = "dev.intentic.device"

data class Announced(val id: String, val title: String, val text: String, val instead: Instead?, val forMs: Long, val quiet: Boolean)

/** A phone in memory. What Android would refuse, it refuses: a package on [never] is not suspended, and nothing is without [owner]. */
class FakeRulesPhone : RulesPhone {
    var paired: String? = "https://box.example"
    var ownsDevice = false
    var hears = true
    var never = setOf(DIALLER, HOME, OURS)
    var openable = setOf(VIDEO, FEED, SHOP, MUSIC, DIALLER)
    var installed = mapOf(VIDEO to "Video", FEED to "Feed")
    val closed = mutableSetOf<String>()
    var locked = false
    val away = mutableListOf<Closed>()
    val reminders = mutableListOf<String>()
    val told = mutableListOf<String>()
    val announced = mutableListOf<Announced>()
    var explained: String? = null
    var asking: String? = null
    var urgent = 0
    var again: Long? = null
    val notes = mutableListOf<String>()

    /** Set to make the next release stop half way, as a phone that loses power does. */
    var dieDuringRelease = false
    var releases = 0

    override fun sandbox(): String? = paired
    override fun owner(): Boolean = ownsDevice
    override fun listening(): Boolean = hears
    override fun neverClosed(): Set<String> = never
    override fun apps(): Set<String> = openable
    override fun added(): Map<String, String> = installed
    override fun label(pkg: String): String = pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() }
    override fun suspend(packages: Set<String>, closed: Boolean): Set<String> {
        if (!ownsDevice) return packages
        val refused = packages.filter { it in never }.toSet()
        if (closed) this.closed += packages - refused else this.closed -= packages
        return refused
    }
    override fun suspended(pkg: String): Boolean = pkg in closed
    override fun lock() {
        locked = true
    }
    override fun release(ours: Set<String>) {
        releases += 1
        if (dieDuringRelease) {
            dieDuringRelease = false
            throw IllegalStateException("the phone went off")
        }
        closed.clear()
        locked = false
        ownsDevice = false
    }
    override fun sendAway(closed: Closed) {
        away += closed
    }
    override fun remind(title: String, text: String) {
        reminders += text
    }
    override fun askManaged(manager: String?) {
        asking = manager
    }
    override fun announce(id: String, title: String, text: String, instead: Instead?, forMs: Long, quiet: Boolean) {
        announced += Announced(id, title, text, instead, forMs, quiet)
    }
    override fun explain(text: String?) {
        explained = text
    }
    override fun tell(title: String, text: String) {
        told += "$title: $text"
    }
    override fun urgent() {
        urgent += 1
    }
    override fun again(inMs: Long?) {
        again = inMs
    }
    override fun changed() = Unit
    override fun note(text: String) {
        notes += text
    }
}

/** A policy as the sandbox sends it, written the way a test reads. */
object Sent {
    fun apps(vararg only: String): JSONObject = JSONObject().put("only", JSONArray(only.toList()))

    fun every(vararg except: String): JSONObject = JSONObject().put("except", JSONArray(except.toList()))

    fun rule(kind: String, id: String, apps: JSONObject, act: String = "stop", more: JSONObject.() -> Unit = {}): JSONObject =
        JSONObject().put("kind", kind).put("id", id).put("enabled", true).put("apps", apps).put("act", act).apply(more)

    fun exception(rule: String, from: Long, until: Long, id: String = "x1", by: String = "manager"): JSONObject =
        JSONObject().put("id", id).put("rule", rule).put("from", from).put("until", until).put("by", by)

    /** The golden file's recovery code, 482915073366. */
    val recovery: JSONObject get() = JSONObject().put("salt", "c2FsdHNhbHRzYWx0c2FsdA==").put("iterations", 210_000).put("hash", "GBmH89HtxROXzIeoFHMEK114taCO/fnuVhAwg0e0H3s=")
    const val CODE = "482915073366"

    fun closure(apps: JSONObject, from: Long, until: Long, id: String = "c1", by: String = "agent", more: JSONObject.() -> Unit = {}): JSONObject =
        JSONObject().put("id", id).put("apps", apps).put("from", from).put("until", until).put("by", by).apply(more)

    fun policy(
        revision: Int, vararg rules: JSONObject, managed: Boolean = false, exceptions: List<JSONObject> = emptyList(),
        report: JSONObject = JSONObject().put("usage", false).put("apps", false), closures: List<JSONObject>? = null,
    ): JSONObject =
        JSONObject().put("revision", revision).put("managed", managed).put("rules", JSONArray(rules.toList())).put("exceptions", JSONArray(exceptions)).put("report", report).apply {
            closures?.let { put("closures", JSONArray(it)) }
            if (managed) put("manager", "Ada").put("recovery", recovery)
        }
}

/** The phone lost power. Not an exception anything in the app would think of catching. */
class PowerCut : Error("the phone went off")

/**
 * Storage that a phone loses power over. Each write is whole or not there, as Android's are, and with [losesLast] the newest
 * one that was reported written is gone as well: Android deletes the old copy of the file last, and does not wait for that
 * to be on the disk, so a phone that comes back can find the values as they were one write ago.
 */
class CutKv(private val kv: MemoryKv = MemoryKv()) : KeyValue by kv {
    private var left = Int.MAX_VALUE
    private var losesLast = false
    private var undo: () -> Unit = {}

    fun cutAfter(writes: Int, losesLast: Boolean = false) {
        left = writes
        this.losesLast = losesLast
        undo = {}
    }

    fun back() {
        left = Int.MAX_VALUE
    }

    override fun putString(key: String, value: String?) = write(value, kv.getString(key), { kv.putString(key, it) })

    override fun putBoolean(key: String, value: Boolean) = write(value, kv.getBoolean(key, false), { kv.putBoolean(key, it) })

    override fun putLong(key: String, value: Long) = kv.getLong(key, 0).let { before -> write(value, before) { kv.putLong(key, it) } }

    private fun <T> write(value: T, before: T, put: (T) -> Unit) {
        if (left == 0) {
            if (losesLast) undo()
            undo = {}
            throw PowerCut()
        }
        left -= 1
        put(value)
        undo = { put(before) }
    }
}

/** One phone holding rules, which a test can restart over the same storage. */
class HeldPhone(val clock: FakeClock = FakeClock(), private val file: File = File.createTempFile("signals", ".jsonl").also { it.delete() }) {
    val kv = CutKv()
    val phone = FakeRulesPhone()
    private var epochs = 0
    var keeper = make()
        private set

    private fun make() = RulesKeeper(kv, SignalLog(file) { "e-${++epochs}" }, clock, phone)

    fun restart(paired: Boolean = true) {
        kv.back()
        keeper = make()
        keeper.start(paired)
        keeper.screen(true)
    }

    fun signals(kind: String? = null): List<JSONObject> = keeper.log.shown(1_000).map { it.json }.reversed().filter { kind == null || it.getString("kind") == kind }

    /** [pkg] in front for [minutes], with the keeper asked again whenever it asked to be. */
    fun use(pkg: String?, minutes: Number) {
        keeper.front(pkg)
        var left = (minutes.toDouble() * 60_000).toLong()
        while (left > 0) {
            val step = minOf(left, phone.again?.plus(1) ?: left)
            clock.pass(step)
            left -= step
            keeper.apply()
        }
    }

    /** Scrolling every [every] seconds for [minutes]. */
    fun scroll(pkg: String, minutes: Number, every: Int = 5) {
        keeper.front(pkg)
        repeat((minutes.toDouble() * 60 / every).toInt()) {
            clock.pass(every * 1_000L)
            keeper.scrolled(pkg)
        }
    }
}
