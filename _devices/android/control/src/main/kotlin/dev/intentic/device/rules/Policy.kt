package dev.intentic.device.rules

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.time.LocalTime
import java.util.Base64

/** The apps a rule is about: these, or every app but these. What no rule may ever close is the engine's to leave out. */
data class Apps(val only: Set<String>?, val except: Set<String> = emptySet()) {
    fun covers(pkg: String): Boolean = if (only != null) pkg in only else pkg !in except
}

/** What a rule does when it is met: keep the app closed, say so and leave it to the person, or only tell the sandbox. */
enum class Act(val key: String) {
    STOP("stop"),
    REMIND("remind"),
    REPORT("report"),
}

/** When a rule is met. Days count from 0 for Sunday, as the sandbox counts them; null is every day. */
sealed interface Term {
    val kind: String

    data object Block : Term {
        override val kind = "block"
    }

    /** Between two times. When [to] is at or before [from] it ends the next day, and [days] name the day it starts. */
    data class Hours(val from: LocalTime, val to: LocalTime, val days: Set<Int>?) : Term {
        override val kind = "hours"
    }

    /** So many minutes a day, all the rule's apps together. */
    data class Limit(val minutes: Int, val days: Set<Int>?) : Term {
        override val kind = "limit"
    }

    /** So many minutes of scrolling without a break; [rest] is how long `stop` then keeps the apps closed. */
    data class Streak(val minutes: Int, val rest: Int) : Term {
        override val kind = "streak"
    }

    /**
     * Once, between two moments: apps closed for a while (`closures` in the policy), by the manager or by their agent. [why]
     * and [instead] are what is said and offered with it.
     */
    data class Once(val from: Long, val until: Long, val agent: Boolean, val why: String?, val instead: Instead?) : Term {
        override val kind = "closure"

        val length: Long get() = until - from
    }
}

/** What is offered in place of an app that closes: a button's words, and the https address or the app it opens. */
data class Instead(val label: String, val url: String?, val app: String?)

data class Rule(val id: String, val name: String?, val enabled: Boolean, val apps: Apps, val act: Act, val term: Term)

/** One rule lifted between two moments of the wall clock. [by] is "manager" or "agent". */
data class RuleException(val id: String, val rule: String, val from: Long, val until: Long, val by: String, val why: String?)

data class NoticeWatch(val apps: Apps, val phrases: List<String>)

/** What the phone tells the sandbox beyond its rules being met. */
data class Report(val usage: Boolean = false, val apps: Boolean = false, val notices: NoticeWatch? = null) {
    val nothing: Boolean get() = !usage && !apps && notices == null
}

/** The recovery code as the phone keeps it: never the code, only what a typed one is checked against. */
class RecoveryHash(val salt: ByteArray, val iterations: Int, val hash: ByteArray) {
    /** Written by itself and in a form of its own, so no change in how a policy is read can take the way out of a managed phone. */
    fun kept(): String = Base64.getEncoder().let { "$iterations:${it.encodeToString(salt)}:${it.encodeToString(hash)}" }

    companion object {
        fun read(kept: String?): RecoveryHash? {
            val (iterations, salt, hash) = kept?.split(":")?.takeIf { it.size == 3 } ?: return null
            return try {
                RecoveryHash(Base64.getDecoder().decode(salt), iterations.toInt(), Base64.getDecoder().decode(hash))
            } catch (ignored: IllegalArgumentException) {
                null
            }
        }
    }
}

/** A policy that cannot be read. It is refused whole, with this message for the sandbox, and the one held stays. */
class BadPolicy(message: String) : Exception(message)

/** What the sandbox sent with `setRules` (PhonePolicySchema in _shared/sandbox-contract/src/schemas/phone-rules.ts). */
data class Policy(
    val revision: Long,
    val managed: Boolean,
    val manager: String?,
    val rules: List<Rule>,
    val exceptions: List<RuleException>,
    val report: Report,
    val recovery: RecoveryHash?,
    /** Rules this version of the app does not know how to hold, by name: said on the phone, never dropped in silence. */
    val unknown: List<String> = emptyList(),
    /** Apps closed for a while: each a rule of one [Term.Once], so everything that holds, lifts and reports a rule does the same for it. */
    val closures: List<Rule> = emptyList(),
) {
    /** Holds this phone to nothing and reports nothing: what a sandbox with no rules sends. */
    val empty: Boolean get() = rules.isEmpty() && closures.isEmpty() && unknown.isEmpty() && report.nothing

    /** Everything that closes, reminds or reports. */
    val held: List<Rule> get() = rules + closures

    fun rule(id: String): Rule? = held.firstOrNull { it.id == id }
}

/**
 * Reads a policy. Two kinds of surprise are told apart. A rule kind (or act) from a newer sandbox is skipped by itself,
 * so an app that is a release behind still holds every rule it understands. Anything else that is not what the contract
 * says refuses the whole policy: half a policy is one nobody wrote. Lengths are not policed, only meaning: a longer name
 * is cut to fit the screen, not a reason to stop holding rules.
 */
object PolicyJson {
    private val ID = Regex("^[a-z0-9][a-z0-9:_-]{0,63}$")
    private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
    private const val NAME_CHARS = 80
    private const val MANAGER_CHARS = 200
    private const val DAY_MINUTES = 1440
    private const val STREAK_MINUTES = 240
    private const val MIN_ITERATIONS = 100_000
    private const val HASH_BYTES = 32

    fun parse(json: JSONObject): Policy {
        try {
            return read(json)
        } catch (error: JSONException) {
            throw BadPolicy("the policy could not be read: ${error.message}")
        }
    }

    /** The revision of a policy that may be unreadable otherwise; null when that is too. */
    fun revisionOf(json: JSONObject): Long? =
        try {
            whole(json, "revision", 0, Long.MAX_VALUE)
        } catch (ignored: BadPolicy) {
            null
        }

    private fun read(json: JSONObject): Policy {
        val managed = bool(json, "managed", null)
        val unknown = ArrayList<String>()
        val rules = objects(json, "rules").mapNotNull { rule(it, unknown) }
        if (rules.map { it.id }.toSet().size != rules.size) {
            throw BadPolicy("two rules share an id")
        }
        val recovery = if (!json.isNull("recovery")) recovery(obj(json, "recovery")) else null
        if (managed && recovery == null) {
            // Without it nothing but the sandbox could ever let this phone go, and a sandbox can be lost.
            throw BadPolicy("a managed policy needs `recovery`, or this phone could never be released without its sandbox")
        }
        return Policy(
            revision = whole(json, "revision", 0, Long.MAX_VALUE),
            managed = managed,
            manager = text(json, "manager")?.trim()?.take(MANAGER_CHARS)?.ifEmpty { null },
            rules = rules,
            exceptions = objects(json, "exceptions").map(::exception),
            report = report(obj(json, "report")),
            recovery = recovery,
            unknown = unknown,
            closures = if (json.isNull("closures")) emptyList() else objects(json, "closures").map(::closure).also { closures ->
                if ((rules + closures).map { it.id }.toSet().size != rules.size + closures.size) {
                    throw BadPolicy("two closures, or a closure and a rule, share an id")
                }
            },
        )
    }

    private fun closure(json: JSONObject): Rule {
        val from = whole(json, "from", 0, Long.MAX_VALUE)
        val until = whole(json, "until", 0, Long.MAX_VALUE)
        if (until <= from) {
            throw BadPolicy("a closure ends after it begins")
        }
        val by = required(json, "by")
        val once = Term.Once(from, until, agent = by == "agent", why = text(json, "why")?.trim()?.ifEmpty { null }, instead = if (json.isNull("instead")) null else instead(obj(json, "instead")))
        return Rule(required(json, "id"), null, true, apps(obj(json, "apps")), Act.STOP, once)
    }

    private fun instead(json: JSONObject): Instead {
        val url = text(json, "url")
        val app = text(json, "app")
        if ((url == null) == (app == null)) {
            throw BadPolicy("`instead` opens either a `url` or an `app`")
        }
        // A link of any other kind could start something nobody chose.
        if (url != null && !url.startsWith("https://", ignoreCase = true)) {
            throw BadPolicy("`instead.url` is an https address")
        }
        return Instead(required(json, "label").trim().take(NAME_CHARS), url, app)
    }

    private fun rule(json: JSONObject, unknown: MutableList<String>): Rule? {
        val id = required(json, "id")
        if (!ID.matches(id)) {
            throw BadPolicy("\"$id\" is not a rule's id")
        }
        val name = text(json, "name")?.trim()?.take(NAME_CHARS)?.ifEmpty { null }
        val kind = required(json, "kind")
        val act = text(json, "act")?.let { said -> Act.entries.firstOrNull { it.key == said } }
        if (kind !in KINDS || (act == null && !json.isNull("act"))) {
            unknown += name ?: id
            return null
        }
        val term = when (kind) {
            "hours" -> Term.Hours(time(json, "from"), time(json, "to"), days(json))
            "limit" -> Term.Limit(whole(json, "minutes", 1, DAY_MINUTES.toLong()).toInt(), days(json))
            "streak" -> Term.Streak(
                whole(json, "minutes", 1, STREAK_MINUTES.toLong()).toInt(),
                if (!json.isNull("rest")) whole(json, "rest", 1, STREAK_MINUTES.toLong()).toInt() else DEFAULT_REST,
            )
            else -> Term.Block
        }
        return Rule(id, name, bool(json, "enabled", true), apps(obj(json, "apps")), act ?: Act.STOP, term)
    }

    private fun apps(json: JSONObject): Apps {
        val only = json.has("only")
        if (only == json.has("except")) {
            throw BadPolicy("`apps` names either the apps it is `only` about or the ones it leaves out with `except`")
        }
        val names = strings(json, if (only) "only" else "except").toSet()
        if (only && names.isEmpty()) {
            throw BadPolicy("`apps.only` names no app")
        }
        return if (only) Apps(names) else Apps(null, names)
    }

    private fun exception(json: JSONObject): RuleException =
        RuleException(
            required(json, "id"), required(json, "rule"), whole(json, "from", 0, Long.MAX_VALUE), whole(json, "until", 0, Long.MAX_VALUE),
            text(json, "by") ?: "manager", text(json, "why"),
        )

    private fun report(json: JSONObject): Report {
        val notices = if (!json.isNull("notices")) obj(json, "notices") else null
        return Report(
            usage = bool(json, "usage", false),
            apps = bool(json, "apps", false),
            notices = notices?.let {
                val phrases = strings(it, "phrases").map(String::trim)
                // One letter, or none, is in every notification there is: never what anyone means to have reported.
                if (phrases.isEmpty() || phrases.any { phrase -> phrase.length < 2 }) {
                    throw BadPolicy("`report.notices.phrases` needs phrases of two letters or more")
                }
                NoticeWatch(apps(obj(it, "apps")), phrases)
            },
        )
    }

    private fun recovery(json: JSONObject): RecoveryHash {
        val iterations = whole(json, "iterations", MIN_ITERATIONS.toLong(), Int.MAX_VALUE.toLong()).toInt()
        val hash = base64(json, "hash")
        if (hash.size != HASH_BYTES) {
            throw BadPolicy("`recovery.hash` is $HASH_BYTES bytes")
        }
        return RecoveryHash(base64(json, "salt"), iterations, hash)
    }

    private fun base64(json: JSONObject, key: String): ByteArray =
        try {
            Base64.getDecoder().decode(required(json, key)).also { if (it.isEmpty()) throw BadPolicy("`recovery.$key` is empty") }
        } catch (error: IllegalArgumentException) {
            throw BadPolicy("`recovery.$key` is not base64")
        }

    private fun time(json: JSONObject, key: String): LocalTime {
        val said = required(json, key)
        if (!TIME.matches(said)) {
            throw BadPolicy("`$key` is a time of day like 21:30, not \"$said\"")
        }
        return LocalTime.parse(said)
    }

    private fun days(json: JSONObject): Set<Int>? {
        if (json.isNull("days")) {
            return null
        }
        val array = json.opt("days") as? JSONArray ?: throw BadPolicy("`days` is a list of days, 0 for Sunday")
        val days = (0 until array.length()).map { (array.opt(it) as? Number)?.toInt() ?: -1 }.toSet()
        if (days.isEmpty() || days.any { it !in 0..6 }) {
            throw BadPolicy("`days` is a list of days, 0 for Sunday to 6 for Saturday")
        }
        return days
    }

    // org.json's own getters turn "60" into 60 and "false" into false; a policy is read as what it says, so each type is checked.

    // `isNull` is also true of a key that is not there.

    private fun required(json: JSONObject, key: String): String = text(json, key)?.ifEmpty { null } ?: throw BadPolicy("`$key` is missing")

    private fun text(json: JSONObject, key: String): String? =
        when (val value = json.opt(key)) {
            null, JSONObject.NULL -> null
            is String -> value
            else -> throw BadPolicy("`$key` is not text")
        }

    private fun bool(json: JSONObject, key: String, default: Boolean?): Boolean =
        if (!json.isNull(key)) json.opt(key) as? Boolean ?: throw BadPolicy("`$key` is not true or false") else default ?: throw BadPolicy("`$key` is missing")

    private fun whole(json: JSONObject, key: String, min: Long, max: Long): Long {
        val value = json.opt(key) as? Number ?: throw BadPolicy("`$key` is not a number")
        if (value.toDouble() != Math.floor(value.toDouble()) || value.toLong() !in min..max) {
            throw BadPolicy("`$key` is out of range: $value")
        }
        return value.toLong()
    }

    private fun obj(json: JSONObject, key: String): JSONObject = json.opt(key) as? JSONObject ?: throw BadPolicy("`$key` is missing")

    private fun objects(json: JSONObject, key: String): List<JSONObject> {
        val array = json.opt(key) as? JSONArray ?: throw BadPolicy("`$key` is missing")
        return (0 until array.length()).map { array.opt(it) as? JSONObject ?: throw BadPolicy("`$key` holds something that is not an object") }
    }

    private fun strings(json: JSONObject, key: String): List<String> {
        val array = json.opt(key) as? JSONArray ?: throw BadPolicy("`$key` is missing")
        return (0 until array.length()).map { array.opt(it) as? String ?: throw BadPolicy("`$key` holds something that is not text") }
    }

    private val KINDS = setOf("block", "hours", "limit", "streak")
    private const val DEFAULT_REST = 15
}
