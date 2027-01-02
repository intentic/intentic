package dev.intentic.device.rules

import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.protocol.RpcError
import dev.intentic.device.store.KeyValue
import dev.intentic.device.tools.NoticeRecord
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.round

/** Who may change this phone's rules. Only [ACCEPTED] gives a manager anything, and only a tap on this phone's screen gives that. */
enum class Management(val key: String) {
    NONE("none"),
    PENDING("pending"),
    ACCEPTED("accepted"),
    DECLINED("declined"),
}

/** Everything the keeper asks of the phone around it: Android in the app, a fake in a test. */
interface RulesPhone {
    /** The address of the sandbox this phone is paired with, or null. */
    fun sandbox(): String?

    /** This app is the device's owner, so Android closes apps for it. */
    fun owner(): Boolean

    /** The service that hears which app is in front is bound. */
    fun listening(): Boolean

    /** Packages no rule may close: the dialler, emergency, the home screen, the keyboard, settings, this app. */
    fun neverClosed(): Set<String>

    /** The apps a person can open here, by package. */
    fun apps(): Set<String>

    /** Apps installed on top of the phone's own, package to name: what "installed" and "removed" are told from. */
    fun added(): Map<String, String>

    fun label(pkg: String): String

    /** Closes apps, or opens them again; answers the ones Android would not. Device owner only. */
    fun suspend(packages: Set<String>, closed: Boolean): Set<String>

    fun suspended(pkg: String): Boolean

    /** Keeps this app, and the other Intentic app, installed, running and able to notify, and the clock right, and refuses the ways round. */
    fun lock()

    /** Undoes [lock], opens every app this one closed ([ours], and any other it finds), and gives up being the device's owner. */
    fun release(ours: Set<String>)

    /** The app in front is closed: the home screen, then the notice that says which rule and until when. */
    fun sendAway(closed: Closed)

    fun remind(title: String, text: String)

    /** Somebody asks to manage this phone; null when they no longer do. */
    fun askManaged(manager: String?)

    /** Something about the rules changed that the phone's user did not do themselves. */
    fun tell(title: String, text: String)

    /**
     * Says that apps close for a while, or no longer do. [id] is the closure's: what is said of it next takes this one's place.
     * [forMs] is how long it is worth reading. [quiet] is for what nobody needs to be stopped for.
     */
    fun announce(id: String, title: String, text: String, instead: Instead?, forMs: Long, quiet: Boolean = false)

    /** The words Android itself shows where it keeps an app closed for this one. Device owner only. */
    fun explain(text: String?)

    /** A signal is waiting that the sandbox should hear now. */
    fun urgent()

    /** Ask again in this many milliseconds, or never. */
    fun again(inMs: Long?)

    /** Anything the screens or the persistent notice show may have changed. */
    fun changed()

    /** A line for the phone's activity log. */
    fun note(text: String)
}

/** An app somebody opened that is closed now. */
data class Closed(val pkg: String, val label: String, val rule: Rule, val until: Long?, val unheard: Boolean)

/** How far the phone can be held to its rules, and what the person is shown of them. */
class RulesView(
    val management: Management,
    val manager: String?,
    /** What holds now. Null on a managed phone is a policy this version of the app cannot read: it holds nothing, and can still be released. */
    val policy: Policy?,
    val offered: Policy?,
    val switchedOff: Boolean,
    val owner: Boolean,
    val listening: Boolean,
    val closures: List<Closure>,
    val used: Map<String, Long>,
    val lifted: Map<String, RuleException>,
    val asked: Map<String, Long>,
    /** Apps closed for a while, now or soon, the first to begin first. */
    val once: List<OnceState> = emptyList(),
) {
    /** Whether there is anything here to hold, to answer or to be released from. */
    val any: Boolean get() = policy != null || offered != null || management == Management.ACCEPTED
}

/**
 * Holds the phone to its policy. The [RuleEngine] decides; this keeps the policy and who agreed to it across restarts, asks
 * the phone to close and open what the engine says, and writes down what the sandbox is to be told.
 *
 * Two promises are kept here and nowhere else. A managed policy does nothing until somebody accepts it on this phone: until
 * then it is only [offered][RulesView.offered], and whatever held before still does. And letting go is always possible and
 * always whole: the recovery code is checked against a hash kept by itself, whatever became of the policy it came with, and a
 * release is written down before it starts and finished on the next start if it was cut short, so no app stays closed and no
 * setting stays blocked by a phone nobody manages any more.
 *
 * A phone can lose power between any two writes, so each answer has ONE write that decides it, and what follows is only
 * carrying it out: [settle] does the rest of it the next time.
 */
class RulesKeeper(private val kv: KeyValue, val log: SignalLog, private val clock: RuleClock, private val phone: RulesPhone) {
    private var management = Management.entries.firstOrNull { it.key == kv.getString(MANAGEMENT) } ?: Management.NONE
    private var held: Policy? = stored(HELD)
    private var offered: Policy? = stored(OFFERED)
    private var revision = kv.getLong(REVISION, 0)

    /** The newest revision somebody already said no to, or was released from: hearing it again asks nothing again. */
    private var answered = kv.getLong(ANSWERED, -1)
    private var switchedOff = kv.getBoolean(OFF, false)
    private var suspended: Set<String> = names(SUSPENDED)
    private var locked = false

    private val engine = RuleEngine(clock, kv.getString(ENGINE))
    private val words = Words(phone::label)
    private val notices = NoticeMatcher(clock::wall)
    private val limit = TryLimit(kv, clock)
    private var closures: List<Closure> = emptyList()
    private var savedAt = clock.elapsed()
    private var sentAway: Pair<String, Long>? = null
    private val asked = HashMap<String, Long>()
    private var explained: String? = null

    private val force: Policy? get() = held?.takeIf { !switchedOff }

    init {
        hold()
    }

    /** The process started, with the pairing it has. Finishes a release that was cut short before anything else. */
    @Synchronized
    fun start(paired: Boolean) {
        settle()
        if (!paired && (held != null || offered != null || management != Management.NONE)) {
            forget()
        }
        if (management == Management.PENDING) {
            phone.askManaged(managerOf(offered))
        }
        apply()
    }

    /** Finishes what was decided and then cut short, by a phone that lost power or a process that was killed. */
    private fun settle() {
        val byCode = kv.getBoolean(BY_CODE, false)
        if (byCode || kv.getBoolean(RELEASING, false)) {
            letGo()
        }
        if (byCode) {
            released()
        }
        if (management == Management.PENDING && offered == null) {
            // Nothing here to read or answer: the sandbox sends it again when it connects, and it is asked then.
            manage(Management.NONE)
        }
        if (management != Management.PENDING && kv.getString(OFFERED) != null) {
            answer()
        }
    }

    // --- the sandbox ---------------------------------------------------------------------------------------------------

    @Synchronized
    fun setRules(params: JSONObject) {
        settle()
        val policy = try {
            PolicyJson.parse(params)
        } catch (bad: BadPolicy) {
            val kept = if (freedBy(params)) "Nobody manages this phone any more, but it holds none of the rules sent with that" else "This phone kept the rules it had"
            throw RpcError(PhoneWire.Error.INVALID_PARAMS, "$kept, because the new ones could not be read: ${bad.message}.")
        }
        if (policy.revision < revision) {
            // Calls are answered side by side, so an older policy can only be one a newer has already overtaken.
            return
        }
        val fresh = policy.revision > revision
        heard(policy.revision)
        when {
            !policy.managed -> {
                unmanaged()
                adopt(policy, params, quiet = !fresh)
            }
            management == Management.ACCEPTED -> adopt(policy, params, quiet = !fresh)
            // Said no to already, or let go of with the recovery code, and the sandbox has not heard: the answer stands.
            policy.revision <= answered -> Unit
            else -> {
                val first = management != Management.PENDING
                manage(Management.PENDING)
                offer(policy, params)
                if (first) {
                    phone.note("${managerOf(policy)} asked to manage this phone")
                }
                if (fresh || first) {
                    phone.askManaged(managerOf(policy))
                }
            }
        }
        apply()
        phone.changed()
    }

    /**
     * Whether a policy this app cannot read still let the phone go. That it is no longer managed is the one thing in it that
     * must never be lost to a rule or a report written for a newer app.
     */
    private fun freedBy(params: JSONObject): Boolean {
        val said = PolicyJson.revisionOf(params)
        if (params.opt("managed") != false || said == null || said < revision || (management != Management.ACCEPTED && management != Management.PENDING)) {
            return false
        }
        heard(said)
        unmanaged()
        apply()
        phone.changed()
        return true
    }

    private fun heard(said: Long) {
        revision = said
        kv.putLong(REVISION, said)
        kv.putString(SANDBOX, phone.sandbox())
    }

    /** The sandbox manages this phone no longer, or takes back that it asked to. */
    private fun unmanaged() {
        val was = management
        if (was == Management.ACCEPTED) {
            val manager = managerOf(held)
            letGo()
            phone.tell("This phone is no longer managed", "${upperFirst(manager)} let it go. Nothing stays closed or blocked.")
            phone.note("Management of this phone ended: the sandbox let it go")
        }
        if (was == Management.PENDING) {
            phone.askManaged(null)
        }
        manage(Management.NONE)
        offer(null, null)
    }

    @Synchronized
    fun signals(ask: JSONObject): JSONObject = log.answer(ask)

    /** Who manages this phone; null while nobody does. */
    @Synchronized
    fun manager(): String? = if (management == Management.ACCEPTED) managerOf(held) else null

    @Synchronized
    fun facts(): RulesFacts =
        RulesFacts(
            // Managed by rules it cannot read, it holds none, and says so.
            revision = if (management == Management.ACCEPTED && held == null) 0 else revision,
            management = management.key,
            enforcement = when {
                phone.owner() && (management == Management.ACCEPTED || management == Management.PENDING) -> "managed"
                phone.listening() && !switchedOff -> "basic"
                else -> "none"
            },
            watching = phone.listening(),
        )

    // --- the person ----------------------------------------------------------------------------------------------------

    /**
     * The person read what the manager asks for and tapped Accept. [shown] is the revision they read: if another came while
     * they were deciding, they have agreed to nothing yet, and are shown that one instead. Answers whether they accepted.
     */
    @Synchronized
    fun accept(shown: Long): Boolean {
        val policy = offered?.takeIf { it.revision == shown } ?: return false
        // Before the answer that makes it matter: there is no moment at which this phone is managed and could not be released.
        kv.putString(RECOVERY, policy.recovery?.kept())
        manage(Management.ACCEPTED)
        answer()
        apply()
        phone.changed()
        return true
    }

    @Synchronized
    fun decline() {
        offered ?: return
        answered(revision)
        manage(Management.DECLINED)
        answer()
        phone.changed()
    }

    /** What follows from an answer that [manage] wrote down. The offer goes last: while it is there, this is not finished. */
    private fun answer() {
        val manager = managerOf(offered)
        when (management) {
            Management.ACCEPTED -> {
                switchedOff = false
                kv.putBoolean(OFF, false)
                val before = held
                held = offered
                kv.putString(HELD, kv.getString(OFFERED))
                hold()
                announce(before, held)
                phone.note("Accepted: $manager manages this phone")
                signal(Signal(SignalKind.MANAGEMENT, clock.wall(), what = "accepted", text = "You accepted being managed by $manager."))
            }
            Management.DECLINED -> {
                phone.note("Declined: $manager does not manage this phone")
                signal(Signal(SignalKind.MANAGEMENT, clock.wall(), what = "declined", text = "You declined being managed by $manager."))
            }
            Management.NONE, Management.PENDING -> Unit
        }
        phone.askManaged(null)
        offer(null, null)
    }

    sealed interface Release {
        data object Done : Release

        data object Wrong : Release

        /** Too many wrong ones: the next is taken after this long. */
        data class Wait(val ms: Long) : Release

        data object NotManaged : Release
    }

    /** The recovery code, typed. Deriving it takes the phone a moment, so this is never called on the main thread. */
    fun release(code: String): Release {
        val hash = synchronized(this) {
            if (management != Management.ACCEPTED) {
                return Release.NotManaged
            }
            val wait = limit.waitMs()
            if (wait > 0) {
                return Release.Wait(wait)
            }
            RecoveryHash.read(kv.getString(RECOVERY)) ?: return Release.NotManaged
        }
        val right = Recovery.matches(code, hash)
        synchronized(this) {
            if (!right) {
                limit.wrong()
                return Release.Wrong
            }
            answered(revision)
            kv.putBoolean(BY_CODE, true)
            letGo()
            released()
            apply()
            phone.changed()
            return Release.Done
        }
    }

    /** What the recovery code leaves, once everything is let go. */
    private fun released() {
        // Released means released: the same rules may come back as this phone's own, and then only if its user wants them.
        switchedOff = true
        kv.putBoolean(OFF, true)
        manage(Management.DECLINED)
        phone.note("This phone was released with its recovery code")
        signal(Signal(SignalKind.MANAGEMENT, clock.wall(), what = "released", text = "This phone was released with its recovery code."))
        kv.putBoolean(BY_CODE, false)
    }

    /** Milliseconds until the recovery code may be tried again. */
    @Synchronized
    fun releaseWait(): Long = limit.waitMs()

    /** The user of a phone nobody manages turns its rules off, or on again. */
    @Synchronized
    fun switchOff(off: Boolean) {
        if (management == Management.ACCEPTED || off == switchedOff) {
            return
        }
        switchedOff = off
        kv.putBoolean(OFF, off)
        phone.note(if (off) "You switched this phone's rules off" else "You switched this phone's rules on")
        hold()
        apply()
        access(listening = phone.listening(), notices = null)
        phone.changed()
    }

    @Synchronized
    fun askTime(rule: String, minutes: Int, why: String) {
        asked[rule] = clock.wall()
        signal(Signal(SignalKind.TIME_ASKED, clock.wall(), rule = rule, minutes = minutes.coerceIn(1, 1440), text = why.trim().take(MAX_WHY)))
        phone.changed()
    }

    @Synchronized
    fun keepsPairing(sandboxUrl: String?): String? {
        if (management != Management.ACCEPTED || (sandboxUrl != null && sandboxUrl == kv.getString(SANDBOX))) {
            return null
        }
        return "This phone is managed by ${managerOf(held)}, so it stays paired with their sandbox. ${upperFirst(managerOf(held))} can release it from there, or " +
            "anyone with the recovery code can, under \"Release this phone\" in the list of rules."
    }

    @Synchronized
    fun paired(sandboxUrl: String) {
        if (kv.getString(SANDBOX).let { it != null && it != sandboxUrl }) {
            forget()
        }
        // The count of revisions is the enrollment's, and this is a new one.
        revision = 0
        kv.putLong(REVISION, 0)
        answered(-1)
    }

    /** The pairing is gone: nothing it held survives, and neither does what was written down for its sandbox. */
    @Synchronized
    fun forget() {
        if (management == Management.ACCEPTED) {
            phone.tell("This phone is no longer managed", "Its pairing was removed. Nothing stays closed or blocked.")
            phone.note("Management of this phone ended: its pairing was removed")
        }
        letGo()
        phone.askManaged(null)
        manage(Management.NONE)
        offer(null, null)
        switchedOff = false
        kv.putBoolean(OFF, false)
        revision = 0
        kv.putLong(REVISION, 0)
        answered(-1)
        kv.putString(SANDBOX, null)
        kv.putString(ADDED, null)
        log.clear()
        apply()
        phone.changed()
    }

    data class SectionSummary(
        val management: Management,
        val manager: String?,
        val hasPolicy: Boolean,
        val policyEmpty: Boolean,
        val enabledRules: Int,
        val switchedOff: Boolean,
        val owner: Boolean,
        val listening: Boolean,
    )

    @Synchronized
    fun policy(): Policy? = held

    /** Lightweight state for the main screen's summary row, avoiding per-rule usage scans and unused IPCs. */
    @Synchronized
    fun sectionSummary(): SectionSummary {
        val policy = held
        val listening = phone.listening()
        val needsOwner = !listening && management == Management.ACCEPTED && !switchedOff
        return SectionSummary(
            management = management,
            manager = if (management == Management.ACCEPTED || management == Management.PENDING) managerOf(offered ?: policy) else null,
            hasPolicy = policy != null,
            policyEmpty = policy?.empty == true,
            enabledRules = policy?.rules?.count { it.enabled } ?: 0,
            switchedOff = switchedOff,
            owner = if (needsOwner) phone.owner() else false,
            listening = listening,
        )
    }

    @Synchronized
    fun view(): RulesView {
        val policy = held
        return RulesView(
            management, if (management == Management.ACCEPTED || management == Management.PENDING) managerOf(offered ?: policy) else null,
            policy, offered, switchedOff, phone.owner(), phone.listening(), closures,
            policy?.rules.orEmpty().associate { it.id to engine.usedToday(it) },
            policy?.held.orEmpty().mapNotNull { rule -> engine.lifted(rule)?.let { rule.id to it } }.toMap(),
            asked.toMap(),
            force?.closures.orEmpty().mapNotNull(engine::standing).filter { !it.over }.sortedBy { it.from },
        )
    }

    /** What closes [pkg] now, for the notice that is shown over it. */
    @Synchronized
    fun closed(pkg: String): Closed? = engine.closing(pkg, closures)?.let { Closed(pkg, phone.label(pkg), it.rule, it.until, it.unheard) }

    // --- the phone -----------------------------------------------------------------------------------------------------

    @Synchronized
    fun front(pkg: String?) {
        if (pkg == engine.inFront()) {
            return
        }
        engine.front(pkg)
        apply()
    }

    @Synchronized
    fun screen(on: Boolean) {
        engine.screen(on)
        apply()
        if (!on) {
            save()
        }
    }

    @Synchronized
    fun scrolled(pkg: String) {
        if (engine.scrolled(pkg)) {
            apply()
        }
    }

    @Synchronized
    fun tapped(pkg: String) {
        // In a split screen the app touched is the one in use, and Android need not say that focus moved to it.
        front(pkg)
        engine.tapped(pkg)
    }

    @Synchronized
    fun typed(pkg: String) {
        front(pkg)
        engine.typed(pkg)
    }

    /**
     * Whether the phone can still do what the rules need of it. Told to the sandbox when it changes, and never for access
     * the phone was not given in the first place: that is not lost, only missing. Each is null when it is not known yet.
     * [touching] and [notifying] are what whoever manages the phone reaches it with, so they matter on a managed phone alone.
     */
    @Synchronized
    fun access(listening: Boolean?, notices: Boolean?, touching: Boolean? = null, notifying: Boolean? = null) {
        val policy = held
        val managed = management == Management.ACCEPTED
        val rules = policy?.held.orEmpty().filter { it.enabled }
        val moved = listOf(
            listening != null && moved(WATCHING, rules.isNotEmpty() || policy?.report?.usage == true, listening, "The service that hears which app is in front"),
            listening != null && moved(CLOSING, rules.any { it.act == Act.STOP }, !switchedOff && (listening || (managed && phone.owner())), "Closing apps by a rule"),
            notices != null && moved(NOTICES, policy?.report?.notices != null, notices, "Notification access, which watched phrases need,"),
            touching != null && moved(TOUCHING, managed, touching, "The service your agent reads and touches the screen with"),
            notifying != null && moved(NOTIFYING, managed, notifying, "Showing this app's notifications"),
        )
        if (true in moved) {
            phone.changed()
        }
    }

    private fun moved(what: String, needed: Boolean, has: Boolean, name: String): Boolean {
        val had = kv.getString("access.$what")
        val now = when {
            !needed -> null
            has -> HAS
            had == null -> null
            else -> LOST
        }
        if (now == had) {
            return false
        }
        kv.putString("access.$what", now)
        if (now == LOST) {
            signal(Signal(SignalKind.ACCESS_LOST, clock.wall(), what = what, text = "$name stopped working on this phone."))
            phone.note("$name stopped working")
        } else if (now == HAS && had == LOST) {
            signal(Signal(SignalKind.ACCESS_RESTORED, clock.wall(), what = what, text = "$name works again on this phone."))
            phone.note("$name works again")
        }
        return true
    }

    @Synchronized
    fun noticed(record: NoticeRecord) {
        val watch = force?.report?.notices ?: return
        val match = notices.match(record, watch) ?: return
        signal(
            Signal(SignalKind.NOTICE_MATCHED, clock.wall(), pkg = record.pkg, label = record.label, title = match.title, phrase = match.phrase, text = match.around),
        )
    }

    /** Apps came or went, or may have while nothing was listening. */
    @Synchronized
    fun appsChanged() {
        // A package that was removed and installed again is open again, whatever is remembered of it.
        suspended = suspended.filter(phone::suspended).toSet()
        keep(SUSPENDED, suspended)
        // The other Intentic app may have come or gone, and is kept as this one is.
        locked = false
        explained = null
        if (force?.report?.apps != true) {
            kv.putString(ADDED, null)
        } else {
            val now = phone.added()
            val before = kv.getString(ADDED)?.let(::labels)
            if (before != null) {
                val at = clock.wall()
                (now.keys - before.keys).forEach { signal(Signal(SignalKind.APP_INSTALLED, at, pkg = it, label = now[it])) }
                (before.keys - now.keys).forEach { signal(Signal(SignalKind.APP_REMOVED, at, pkg = it, label = before[it])) }
            }
            if (before != now) {
                kv.putString(ADDED, JSONObject(now as Map<*, *>).toString())
            }
        }
        closures = emptyList()
        apply()
    }

    /** Asks the engine where things stand and makes the phone match. Safe to call at any time, as often as anybody likes. */
    @Synchronized
    fun apply() {
        engine.never = phone.neverClosed()
        val owner = management == Management.ACCEPTED && phone.owner()
        if (owner && !locked) {
            phone.lock()
            locked = true
        }
        val verdict = engine.tick(blind = owner && !phone.listening())
        val before = closures
        closures = verdict.closures
        if (owner) {
            explain()
            enforce()
        } else if (suspended.isNotEmpty()) {
            suspend(emptySet())
        }
        for (met in verdict.met) {
            tell(met)
        }
        for (day in verdict.finished) {
            tell(day)
        }
        engine.inFront()?.let { app -> closed(app)?.let(::sendAway) }
        if (clock.elapsed() - savedAt >= SAVE_EVERY_MS || verdict.met.isNotEmpty() || verdict.finished.isNotEmpty()) {
            save()
        }
        // While an app is being counted, no longer than what a killed process may lose.
        phone.again(listOfNotNull(verdict.nextInMs, if (engine.counting) SAVE_EVERY_MS else null).minOrNull())
        if (before.map { it.rule to it.unheard } != closures.map { it.rule to it.unheard }) {
            phone.changed()
        }
    }

    /** Before the process may go: what was counted since the last write. */
    @Synchronized
    fun save() {
        savedAt = clock.elapsed()
        kv.putString(ENGINE, engine.save())
    }

    // --- inside --------------------------------------------------------------------------------------------------------

    private fun adopt(policy: Policy, raw: JSONObject, quiet: Boolean) {
        val before = held
        if (management == Management.ACCEPTED) {
            kv.putString(RECOVERY, policy.recovery?.kept())
        }
        held = policy
        kv.putString(HELD, raw.toString())
        hold()
        if (quiet) {
            return
        }
        val who = if (management == Management.ACCEPTED) managerOf(policy) else "your sandbox"
        if (before == null || before.rules != policy.rules || before.report != policy.report) {
            if (before != null || !policy.empty) {
                phone.tell("The rules on this phone changed", "${upperFirst(who)} changed what this phone is held to or reports. Tap to read all of it.")
                phone.note("The rules on this phone changed (${policy.rules.size} rules)")
            }
        }
        announce(before, policy)
        val known = before?.exceptions.orEmpty().map { it.id }.toSet()
        for (given in policy.exceptions.filter { it.id !in known && it.until > clock.wall() }) {
            val rule = policy.rule(given.rule) ?: continue
            asked.remove(rule.id)
            val until = Words.until(given.until, clock.wall(), clock.zone())
            val what = if (rule.term is Term.Once) "${Words.upper(words.brief(rule.apps))} can be opened $until." else "\"${words.name(rule)}\" does not hold $until."
            phone.tell("More time", "$what${given.why?.let { " $it" }.orEmpty()}")
            phone.note("More time for \"${words.name(rule)}\", $until")
        }
    }

    /** Says which apps close for a while that were not to before, and which no longer do. The same closure sent again says nothing. */
    private fun announce(before: Policy?, now: Policy?) {
        if (switchedOff) {
            return
        }
        val wall = clock.wall()
        val zone = clock.zone()
        val was = before?.closures.orEmpty().associateBy { it.id }
        for (rule in now?.closures.orEmpty()) {
            val known = was[rule.id]
            val state = engine.standing(rule)
            if (known == rule || state == null || state.over) {
                continue
            }
            val term = rule.term as Term.Once
            val title = words.closing(state, wall, zone)
            val text = listOfNotNull(term.why, if (state.begun) null else "${words.closed(state, wall, zone)}").joinToString(" ").ifEmpty { "${words.closer(term, now?.manager)} closed ${if (rule.apps.only?.size == 1) "it" else "them"}." }
            phone.announce(rule.id, title, text, term.instead, state.until - wall, quiet = known != null)
            phone.note("$title (${words.closer(term, now?.manager).replaceFirstChar { it.lowercase() }})")
        }
        val kept = now?.closures.orEmpty().map { it.id }.toSet()
        for (gone in was.values.filter { it.id !in kept && (it.term as Term.Once).until > wall }) {
            val apps = Words.upper(words.brief(gone.apps))
            phone.announce(gone.id, "$apps can be opened", "Closing ${if (gone.apps.only?.size == 1) "it" else "them"} was called off.", null, CALLED_OFF_MS, quiet = true)
            phone.note("$apps can be opened: closing was called off")
        }
    }

    /** What Android shows over a suspended app is one text for all of them, so it names the apps that are closed for a while. */
    private fun explain() {
        val wall = clock.wall()
        val text = closures.filter { it.rule.term is Term.Once }.mapNotNull { engine.standing(it.rule) }
            .joinToString(" ") { state -> "${words.closing(state, wall, clock.zone())}.${(state.rule.term as Term.Once).why?.let { " $it" }.orEmpty()}" }.ifEmpty { null }
        if (text != explained) {
            explained = text
            phone.explain(text)
        }
    }

    private fun hold() {
        val policy = force
        engine.never = phone.neverClosed()
        engine.hold(policy?.held.orEmpty(), policy?.exceptions.orEmpty(), policy?.report?.usage == true)
    }

    /** Lets everything go. Written down first: whatever stops it half way, the next start finishes it. */
    private fun letGo() {
        kv.putBoolean(RELEASING, true)
        manage(Management.NONE)
        held = null
        kv.putString(HELD, null)
        kv.putString(RECOVERY, null)
        limit.clear()
        asked.clear()
        listOf(WATCHING, CLOSING, NOTICES, TOUCHING, NOTIFYING).forEach { kv.putString("access.$it", null) }
        hold()
        closures = emptyList()
        phone.release(suspended)
        suspended = emptySet()
        keep(SUSPENDED, suspended)
        locked = false
        explained = null
        kv.putBoolean(RELEASING, false)
    }

    private fun enforce() {
        val front = engine.inFront()
        suspend((phone.apps() + listOfNotNull(front)).filter { engine.closing(it, closures) != null }.toSet())
    }

    private fun suspend(want: Set<String>) {
        if (want == suspended) {
            return
        }
        // Remembered before it is done, so an app is never closed without this phone knowing it closed it.
        keep(SUSPENDED, suspended + want)
        val refused = phone.suspend(want - suspended, closed = true)
        val stuck = phone.suspend(suspended - want, closed = false)
        // An app that would not open is asked again next time; one that is no longer installed has nothing to open.
        suspended = want - refused + stuck.filter(phone::suspended)
        keep(SUSPENDED, suspended)
    }

    private fun sendAway(closed: Closed) {
        val now = clock.elapsed()
        if (sentAway?.let { (pkg, at) -> pkg == closed.pkg && now - at < SENT_AWAY_MS } == true) {
            return
        }
        sentAway = closed.pkg to now
        phone.sendAway(closed)
    }

    private fun tell(met: Met) {
        val rule = met.rule
        val label = phone.label(met.pkg)
        signal(
            Signal(
                SignalKind.RULE_MET, clock.wall(), pkg = met.pkg, label = label, rule = rule.id, ruleKind = rule.term.kind, act = rule.act.key, minutes = met.minutes,
            ),
        )
        if (rule.act == Act.REMIND) {
            phone.remind(rule.name ?: label, reminder(rule, label))
        }
    }

    private fun reminder(rule: Rule, label: String): String =
        when (val term = rule.term) {
            Term.Block -> "You opened $label, which you wanted to be reminded about."
            is Term.Hours -> "You opened $label between ${Words.time(term.from)} and ${Words.time(term.to)}."
            is Term.Limit -> "That was ${Words.minutes(term.minutes)} today in ${words.apps(rule.apps)}."
            is Term.Streak -> "You have been scrolling for ${Words.minutes(term.minutes)} without a break."
            is Term.Once -> words.sentence(rule, null)
        }

    private fun tell(day: DayUse) {
        val used = day.use.entries.map { (pkg, ms) -> Triple(pkg, phone.label(pkg), round(ms / 6_000.0) / 10) }.filter { it.third > 0 }.sortedByDescending { it.third }
        if (used.isNotEmpty()) {
            signal(Signal(SignalKind.DAY_USAGE, day.endsAt, what = day.date.toString(), usage = used))
        }
    }

    private fun signal(signal: Signal) {
        log.add(signal)
        if (signal.kind.urgent) {
            phone.urgent()
        }
    }

    private fun managerOf(policy: Policy?): String = (policy ?: held)?.manager ?: "your sandbox's owner"

    private fun upperFirst(text: String): String = Words.upper(text)

    private fun manage(next: Management) {
        management = next
        kv.putString(MANAGEMENT, next.key)
    }

    private fun offer(policy: Policy?, raw: JSONObject?) {
        offered = policy
        kv.putString(OFFERED, raw?.toString())
    }

    private fun answered(revision: Long) {
        answered = revision
        kv.putLong(ANSWERED, revision)
    }

    private fun stored(key: String): Policy? =
        try {
            kv.getString(key)?.let { PolicyJson.parse(JSONObject(it)) }
        } catch (ignored: JSONException) {
            null
        } catch (ignored: BadPolicy) {
            null
        }

    private fun names(key: String): Set<String> =
        try {
            JSONArray(kv.getString(key) ?: "[]").let { array -> (0 until array.length()).map { array.getString(it) }.toSet() }
        } catch (ignored: JSONException) {
            emptySet()
        }

    private fun keep(key: String, names: Set<String>) = kv.putString(key, if (names.isEmpty()) null else JSONArray(names.toList()).toString())

    private fun labels(text: String): Map<String, String>? =
        try {
            JSONObject(text).let { json -> json.keys().asSequence().associateWith { json.optString(it) } }
        } catch (ignored: JSONException) {
            null
        }

    companion object {
        private const val MANAGEMENT = "management"
        private const val HELD = "held"
        private const val OFFERED = "offered"
        private const val REVISION = "revision"
        private const val ANSWERED = "answered"
        private const val OFF = "off"
        private const val SUSPENDED = "suspended"
        private const val ENGINE = "engine"
        private const val RELEASING = "releasing"
        private const val BY_CODE = "releasing.code"
        private const val RECOVERY = "recovery"
        private const val SANDBOX = "sandbox"
        private const val ADDED = "added"
        private const val HAS = "has"
        private const val LOST = "lost"

        /** Whether a phone that stored this has any rules to hold, an answer to wait for or something to finish. */
        fun concerns(kv: KeyValue): Boolean =
            listOf(HELD, OFFERED).any { kv.getString(it) != null } || listOf(RELEASING, BY_CODE).any { kv.getBoolean(it, false) }

        /** What the sandbox reads in an access signal's `what`. */
        const val WATCHING = "watching"
        const val CLOSING = "closing"
        const val NOTICES = "notices"
        const val TOUCHING = "touching"
        const val NOTIFYING = "notifying"

        private const val SAVE_EVERY_MS = 30_000L
        private const val SENT_AWAY_MS = 1_500L
        private const val MAX_WHY = 300

        /** How long "can be opened after all" stays to be read. */
        private const val CALLED_OFF_MS = 30 * 60_000L
    }
}
