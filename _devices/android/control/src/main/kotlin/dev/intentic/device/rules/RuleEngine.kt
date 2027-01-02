package dev.intentic.device.rules

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Time as the engine reads it. [wall] is the clock on the phone's screen, which windows and days are told by and which its
 * user, or a network, can move. [elapsed] only ever counts up, and is what every duration is measured with.
 */
interface RuleClock {
    fun wall(): Long

    fun elapsed(): Long

    fun zone(): ZoneId
}

/** Apps a rule keeps closed now, until [until] on the wall clock (null: for as long as the rule stands). */
data class Closure(val rule: Rule, val until: Long?, val unheard: Boolean = false) {
    fun covers(pkg: String): Boolean = rule.apps.covers(pkg)
}

/** Where apps closed for a while stand: when they closed or will, and when they open. [begun] and not [over] is closed now, unless something lifts it. */
data class OnceState(val rule: Rule, val from: Long, val until: Long, val begun: Boolean, val over: Boolean)

/** A rule was met with [pkg] in front. [minutes] are the minutes that met it, for a limit and a streak. */
data class Met(val rule: Rule, val pkg: String, val minutes: Int?)

/** One finished day's use, in milliseconds by package. [endsAt] is the day's last moment. */
data class DayUse(val date: LocalDate, val endsAt: Long, val use: Map<String, Long>)

class Verdict(
    val closures: List<Closure>,
    val met: List<Met>,
    val finished: List<DayUse>,
    /** How long until something changes by itself, if nothing happens before; null when nothing will. */
    val nextInMs: Long?,
)

/**
 * The rules, decided. Events go in (which app is in front, whether the screen is on, the rhythm of scrolling, tapping and
 * typing, time); [tick] says which apps are closed now and until when, which rules were met, and which days are over. It
 * holds no Android and no words from anybody's screen, runs on the phone alone, and one caller at a time uses it.
 *
 * What is counted, and how it can be told apart from what is not:
 * - Use is counted per app and per local day, so a limit added in the afternoon already knows the morning, and midnight
 *   needs no reset: it is another day's count. Use under an exception is counted as excused for that rule.
 * - A clock moved back finds the day it was moved to with its use intact, and durations never read the clock at all.
 * - A met rule says so once per occurrence: a closed hours window and a day's limit once each, a streak each time it fills,
 *   and `block` once per time somebody tries (tries within [TRY_AGAIN_MS] of each other are one).
 * - Apps closed for a while ([Term.Once]) close when the clock says so, and from then on stay closed for as long as that was
 *   to last, counted: a clock moved forward does not open them, and one moved back does not keep them.
 */
class RuleEngine(private val clock: RuleClock, saved: String? = null) {
    /** Packages no rule ever closes or counts, whatever it says: refreshed by the phone, which knows its dialler and keyboard. */
    var never: Set<String> = emptySet()

    private var rules: List<Rule> = emptyList()
    private var blockRules: List<Rule> = emptyList()
    private var limitRules: List<Rule> = emptyList()
    private var streakRules: List<Rule> = emptyList()
    private var onceRules: List<Pair<Rule, String>> = emptyList()
    private var stopRules: List<Rule> = emptyList()
    private var exceptions: List<RuleException> = emptyList()
    private var reportUse = false

    private var cachedZone: ZoneId? = null
    private var cachedDate: LocalDate? = null
    private var cachedDayStart = 0L
    private var cachedNextMidnight = 0L
    private var cachedWindowZone: ZoneId? = null
    private val windowCache = HashMap<Pair<String, LocalDate>, Window>()

    private var front: String? = null

    /** The app in front once a verdict has looked at it: from then on its being there is one opening, not a new one. */
    private var looked: String? = null
    private var screenOn = false
    private var lastElapsed = clock.elapsed()

    private class Day(
        val use: MutableMap<String, Long> = HashMap(),
        /** Use while a rule was lifted, by rule and package: never counted against it. */
        val excused: MutableMap<String, MutableMap<String, Long>> = HashMap(),
        /** Use while the sandbox had asked for the day's report. What came before it was asked for is never reported. */
        val told: MutableMap<String, Long> = HashMap(),
        var reported: Boolean = false,
        /** Which day was lived last, by count and not by date: the date is what somebody can change. */
        var turn: Long = 0,
    )

    private val days = HashMap<LocalDate, Day>()
    private var turns = 0L

    /** The last occurrence each rule said it was met for. */
    private val said = HashMap<String, String>()

    /** When each app a `block` rule covers was last seen in front, by rule and package. */
    private val tried = HashMap<String, Long>()

    /** How long each met streak still keeps its apps closed. */
    private val rest = HashMap<String, Long>()

    /** How much of each exception has passed, and the ones that ended: a clock moved back does not make one longer. */
    private val spent = HashMap<String, Long>()
    private val over = HashSet<String>()

    /** How long each closure that began has stood, by its id and beginning. */
    private val stood = HashMap<String, Long>()

    /** One rule's unbroken scrolling so far. Never kept across a restart: that is a break. */
    private class Run {
        var ms = 0L
        var last: Long? = null
        var leftAt: Long? = null
        var away = 0L
        val taps = ArrayDeque<Long>()
        val typed = ArrayDeque<Long>()

        fun end() {
            ms = 0
            last = null
            leftAt = null
            away = 0
            taps.clear()
            typed.clear()
        }
    }

    private val runs = HashMap<String, Run>()
    private val filled = ArrayList<Met>()

    init {
        saved?.let(::load)
    }

    /** The rules in force from now on, with what lifts them. A rule that is no longer there leaves nothing behind. */
    fun hold(rules: List<Rule>, exceptions: List<RuleException>, reportUse: Boolean) {
        settle()
        val enabled = rules.filter { it.enabled }
        this.rules = enabled
        this.blockRules = enabled.filter { it.term is Term.Block }
        this.limitRules = enabled.filter { it.term is Term.Limit }
        this.streakRules = enabled.filter { it.term is Term.Streak }
        this.onceRules = enabled.mapNotNull { rule -> (rule.term as? Term.Once)?.let { rule to onceKey(rule, it) } }
        this.stopRules = enabled.filter { it.act == Act.STOP }
        this.exceptions = exceptions
        this.windowCache.clear()
        if (!reportUse) {
            days.values.forEach { it.told.clear() }
        }
        this.reportUse = reportUse
        val ids = rules.map { it.id }.toSet()
        said.keys.retainAll(ids)
        rest.keys.retainAll(ids)
        runs.keys.retainAll(ids)
        tried.keys.retainAll { it.substringBefore('/') in ids }
        days.values.forEach { it.excused.keys.retainAll(ids) }
        stood.keys.retainAll(this.onceRules.mapTo(HashSet()) { it.second })
        val wall = clock.wall()
        for ((rule, key) in this.onceRules) {
            // One heard of only now, or that began while the phone was off, has stood since the moment it was to begin.
            val term = rule.term as Term.Once
            if (wall >= term.from) stood.getOrPut(key) { wall - term.from }
        }
        val lifted = exceptions.map { it.id }.toSet()
        spent.keys.retainAll(lifted)
        over.retainAll(lifted)
        for ((id, run) in runs) {
            if (this.streakRules.none { it.id == id }) {
                run.end()
            }
        }
    }

    /** [pkg] is in front now; null for the home screen and this app's own screens, which are nobody's use. */
    fun front(pkg: String?) {
        settle()
        if (pkg == front) {
            return
        }
        val now = lastElapsed
        for (rule in rules) {
            val run = runs[rule.id] ?: continue
            val was = front?.let { counts(rule, it) } == true
            val ist = pkg?.let { counts(rule, it) } == true
            if (was && !ist) {
                run.leftAt = now
            } else if (!was && ist) {
                run.leftAt?.let { run.away += now - it }
                run.leftAt = null
            }
        }
        front = pkg
        looked = null
    }

    fun inFront(): String? = front

    /** An app is in front and somebody can see it, so time is being counted. */
    val counting: Boolean get() = front != null && screenOn

    /** Whether the person can see an app: the screen is on and unlocked. Turning it off is a break, however short. */
    fun screen(on: Boolean) {
        settle()
        if (on == screenOn) {
            return
        }
        screenOn = on
        if (!on) {
            runs.values.forEach(Run::end)
        }
    }

    /** The app in front scrolled. True when that filled a streak, so the caller asks for a verdict now rather than later. */
    fun scrolled(pkg: String): Boolean {
        settle()
        if (!screenOn || pkg != front || streakRules.isEmpty()) {
            return false
        }
        val now = lastElapsed
        val wall = clock.wall()
        val before = filled.size
        for (rule in streakRules) {
            val term = rule.term as Term.Streak
            if (!counts(rule, pkg) || rule.id in rest || lifted(rule, wall)) {
                continue
            }
            val run = runs.getOrPut(rule.id) { Run() }
            val last = run.last
            if (last == null || now - last > BREATH_MS) {
                run.ms = 0
            } else {
                run.ms += max(0, now - last - run.away)
            }
            run.last = now
            run.away = 0
            if (run.ms >= term.minutes * MINUTE) {
                filled += Met(rule, pkg, term.minutes)
                // Counted from the start again, so an hour without a break meets a 20-minute rule three times.
                run.ms = 0
                if (rule.act == Act.STOP) {
                    run.end()
                    rest[rule.id] = term.rest * MINUTE
                }
            }
        }
        return filled.size > before
    }

    /** Something in [pkg] was tapped. Now and then is part of a feed; many in a minute is picking things out. */
    fun tapped(pkg: String) = busy(pkg, TAPS_MANY) { it.taps }

    /** Text changed in [pkg], by how much is never known. A few letters are a search; many in a minute is writing. */
    fun typed(pkg: String) = busy(pkg, TYPED_MANY) { it.typed }

    private inline fun busy(pkg: String, many: Int, of: (Run) -> ArrayDeque<Long>) {
        settle()
        if (runs.isEmpty()) {
            return
        }
        val now = lastElapsed
        for (rule in streakRules) {
            val run = runs[rule.id] ?: continue
            if (!counts(rule, pkg)) {
                continue
            }
            val recent = of(run)
            recent.addLast(now)
            while (recent.isNotEmpty() && now - recent.first() > BUSY_WINDOW_MS) {
                recent.removeFirst()
            }
            if (recent.size >= many) {
                run.end()
            }
        }
    }

    /**
     * Where everything stands now. [blind] says nothing hears which app is in front although the rules must hold: a limit
     * or a streak cannot be counted then, so its apps are closed rather than free for whoever switched the hearing off.
     */
    fun tick(blind: Boolean = false): Verdict {
        settle()
        val wall = clock.wall()
        val zone = clock.zone()
        val today = dateOf(wall, zone)
        val tomorrowStart = cachedNextMidnight
        val todayDay = days[today]
        val usedByLimit = if (limitRules.isEmpty() || todayDay == null) null else HashMap<String, Long>(limitRules.size * 2)
        meet(wall, zone, today, todayDay, usedByLimit)
        val met = if (filled.isEmpty()) emptyList() else filled.toList().also { filled.clear() }
        return Verdict(
            closures(wall, zone, today, tomorrowStart, todayDay, usedByLimit, blind),
            met,
            finished(today, zone),
            nextIn(wall, zone, today, tomorrowStart, todayDay, usedByLimit),
        )
    }

    /** What closes [pkg] now, or null: the one that lasts longest, so what a person is told is when it really opens. */
    fun closing(pkg: String, closures: List<Closure>): Closure? =
        if (pkg in never) null else closures.filter { it.covers(pkg) }.maxWithOrNull(compareBy({ it.until ?: Long.MAX_VALUE }, { !it.unheard }))

    /** Milliseconds counted against a limit today. */
    fun usedToday(rule: Rule): Long = days[dateOf(clock.wall())]?.let { used(rule, it) } ?: 0L

    /** Whether something lifts this rule now. */
    fun lifted(rule: Rule): RuleException? = exceptions.firstOrNull { it.rule == rule.id && standing(it, clock.wall()) }

    /** Where a closure stands, by the count that decides it and not by the clock alone. Null for any other rule. */
    fun standing(rule: Rule): OnceState? {
        settle()
        return (rule.term as? Term.Once)?.let { once(rule, it) }
    }

    private fun once(rule: Rule, term: Term.Once): OnceState {
        val wall = clock.wall()
        val gone = stood[onceKey(rule, term)] ?: return OnceState(rule, term.from, term.until, begun = false, over = false)
        return OnceState(rule, term.from, opensAt(term, gone, wall), begun = true, over = gone >= term.length)
    }

    // --- time passing ------------------------------------------------------------------------------------------------

    /** Counts what happened since the last event, under what was true during it. Every input starts here. */
    private fun settle() {
        val now = clock.elapsed()
        val passed = max(0, now - lastElapsed)
        lastElapsed = now
        val wall = clock.wall()
        val app = front?.takeIf { screenOn }
        if (app != null) {
            if (passed > 0) {
                count(app, wall - passed, wall)
            }
            if (looked == app && blockRules.isNotEmpty() && tried.isNotEmpty()) {
                for (rule in blockRules) {
                    val key = "${rule.id}/$app"
                    if (tried.containsKey(key)) {
                        tried[key] = wall
                    }
                }
            }
        }
        if (exceptions.isNotEmpty()) {
            val from = wall - passed
            for (exception in exceptions) {
                val during = min(wall, exception.until) - max(from, exception.from)
                if (during > 0) {
                    spent.merge(exception.id, during, Long::plus)
                }
                if (wall >= exception.until) {
                    over += exception.id
                }
            }
        }
        if (rest.isNotEmpty()) {
            val iterator = rest.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                val left = entry.value - passed
                if (left > 0) entry.setValue(left) else iterator.remove()
            }
        }
        if (onceRules.isNotEmpty()) {
            for ((rule, key) in onceRules) {
                val term = rule.term as Term.Once
                val gone = stood[key]
                if (gone != null) {
                    stood[key] = gone + passed
                } else if (wall >= term.from) {
                    // No longer than has really passed: a clock set past the end of it begins it, and does not sit it out.
                    stood[key] = min(wall - term.from, passed)
                }
            }
        }
    }

    private fun onceKey(rule: Rule, term: Term.Once): String = "${rule.id}@${term.from}"

    /** When a closure that has stood for [gone] opens. As it was sent, unless somebody moved the clock since. */
    private fun opensAt(term: Term.Once, gone: Long, wall: Long): Long = (wall + term.length - gone).let { if (abs(it - term.until) < CLOCK_SLACK_MS) term.until else it }

    /** Credits [from]..[until] to [app], cut at every midnight and wherever an exception starts or ends. */
    private fun count(app: String, from: Long, until: Long) {
        // What no rule counts is nobody's to know either: how long somebody was on the phone is not reported.
        if (app in never) {
            return
        }
        val zone = clock.zone()
        val hasExceptions = exceptions.isNotEmpty()
        var at = from
        while (at < until) {
            val date = dateOf(at, zone)
            val midnight = cachedNextMidnight
            var cut = Long.MAX_VALUE
            if (hasExceptions) {
                for (exception in exceptions) {
                    if (exception.from > at && exception.from < cut) cut = exception.from
                    if (exception.until > at && exception.until < cut) cut = exception.until
                }
            }
            // Never less than a millisecond on, whatever a zone's midnight does.
            val to = max(at + 1, minOf(until, midnight, cut))
            val delta = to - at
            val day = days.getOrPut(date) { Day() }
            if (day.turn == 0L || day.turn < turns) {
                turns += 1
                day.turn = turns
            }
            day.use.merge(app, delta, Long::plus)
            if (reportUse) {
                day.told.merge(app, delta, Long::plus)
            }
            if (hasExceptions && limitRules.isNotEmpty()) {
                for (rule in limitRules) {
                    if (counts(rule, app) && lifted(rule, at)) {
                        day.excused.getOrPut(rule.id) { HashMap() }.merge(app, delta, Long::plus)
                    }
                }
            }
            at = to
        }
    }

    private fun counts(rule: Rule, pkg: String): Boolean = pkg !in never && rule.apps.covers(pkg)

    private fun used(rule: Rule, day: Day): Long {
        val excused = day.excused[rule.id]
        var sum = 0L
        for ((pkg, ms) in day.use) {
            if (counts(rule, pkg)) {
                sum += max(0L, ms - (excused?.get(pkg) ?: 0L))
            }
        }
        return sum
    }

    private fun usedCached(rule: Rule, todayDay: Day?, cache: HashMap<String, Long>?): Long {
        if (todayDay == null) return 0L
        if (cache == null) return used(rule, todayDay)
        return cache.getOrPut(rule.id) { used(rule, todayDay) }
    }

    private fun standing(exception: RuleException, at: Long): Boolean =
        at >= exception.from && at < exception.until && exception.id !in over && (spent[exception.id] ?: 0) < exception.until - exception.from

    private fun lifted(rule: Rule, at: Long): Boolean = exceptions.isNotEmpty() && exceptions.any { it.rule == rule.id && standing(it, at) }

    // --- what holds now ----------------------------------------------------------------------------------------------

    private fun meet(wall: Long, zone: ZoneId, today: LocalDate, todayDay: Day?, usedByLimit: HashMap<String, Long>?) {
        val app = front?.takeIf { screenOn && it !in never } ?: return
        for (rule in rules) {
            if (!counts(rule, app) || lifted(rule, wall)) {
                continue
            }
            when (val term = rule.term) {
                Term.Block -> {
                    val key = "${rule.id}/$app"
                    val last = tried[key]
                    tried[key] = wall
                    if (last == null || wall - last > TRY_AGAIN_MS || last > wall) {
                        filled += Met(rule, app, null)
                    }
                }
                is Term.Hours -> window(rule.id, term, wall, zone, today)?.let { say(rule, it.date.toString(), app, null) }
                is Term.Limit -> if (holdsOn(term.days, today) && usedCached(rule, todayDay, usedByLimit) >= term.minutes * MINUTE) {
                    say(rule, "$today/${term.minutes}", app, term.minutes)
                }
                is Term.Once -> if (once(rule, term).let { it.begun && !it.over }) say(rule, "${term.from}", app, null)
                is Term.Streak -> Unit // Met by the scroll that fills it.
            }
        }
        looked = app
        if (tried.isNotEmpty()) {
            tried.values.removeAll { wall - it > TRY_AGAIN_MS || it > wall }
        }
    }

    private fun say(rule: Rule, occurrence: String, pkg: String, minutes: Int?) {
        if (said[rule.id] != occurrence) {
            said[rule.id] = occurrence
            filled += Met(rule, pkg, minutes)
        }
    }

    private fun closures(
        wall: Long,
        zone: ZoneId,
        today: LocalDate,
        tomorrowStart: Long,
        todayDay: Day?,
        usedByLimit: HashMap<String, Long>?,
        blind: Boolean,
    ): List<Closure> {
        if (stopRules.isEmpty()) {
            return emptyList()
        }
        val out = ArrayList<Closure>(stopRules.size)
        for (rule in stopRules) {
            if (lifted(rule, wall)) continue
            val closure = when (val term = rule.term) {
                Term.Block -> Closure(rule, null)
                is Term.Hours -> window(rule.id, term, wall, zone, today)?.let { Closure(rule, it.until) }
                is Term.Limit -> when {
                    !holdsOn(term.days, today) -> null
                    usedCached(rule, todayDay, usedByLimit) >= term.minutes * MINUTE -> Closure(rule, tomorrowStart)
                    blind -> Closure(rule, null, unheard = true)
                    else -> null
                }
                is Term.Once -> once(rule, term).takeIf { it.begun && !it.over }?.let { Closure(rule, it.until) }
                is Term.Streak -> rest[rule.id]?.let { Closure(rule, wall + it) } ?: if (blind) Closure(rule, null, unheard = true) else null
            }
            if (closure != null) out += closure
        }
        return out
    }

    private class Window(val date: LocalDate, val from: Long, val until: Long)

    /** The window [term] is in at [wall], if any. It belongs to the day it starts, which may be yesterday. */
    private fun window(ruleId: String, term: Term.Hours, wall: Long, zone: ZoneId, today: LocalDate): Window? {
        if (holdsOn(term.days, today)) {
            val w = windowOf(ruleId, term, today, zone)
            if (wall >= w.from && wall < w.until) return w
        }
        if (term.to <= term.from) {
            val yesterday = today.minusDays(1)
            if (holdsOn(term.days, yesterday)) {
                val w = windowOf(ruleId, term, yesterday, zone)
                if (wall >= w.from && wall < w.until) return w
            }
        }
        return null
    }

    // The zone's own rules decide what 02:30 means on a night the clock skips or repeats it.
    private fun windowOf(ruleId: String, term: Term.Hours, date: LocalDate, zone: ZoneId): Window {
        if (zone != cachedWindowZone) {
            windowCache.clear()
            cachedWindowZone = zone
        } else if (windowCache.size > 64) {
            windowCache.clear()
        }
        val key = ruleId to date
        windowCache[key]?.let { return it }
        val ends = if (term.to > term.from) date else date.plusDays(1)
        val computed = Window(date, ZonedDateTime.of(date, term.from, zone).toInstant().toEpochMilli(), ZonedDateTime.of(ends, term.to, zone).toInstant().toEpochMilli())
        windowCache[key] = computed
        return computed
    }

    private fun holdsOn(days: Set<Int>?, date: LocalDate): Boolean = days == null || date.dayOfWeek.value % 7 in days

    private fun finished(today: LocalDate, zone: ZoneId): List<DayUse> {
        var anyUnreported = false
        for ((date, day) in days) {
            if (date < today && !day.reported) {
                anyUnreported = true
                break
            }
        }
        val done = if (!anyUnreported) {
            emptyList()
        } else {
            val result = ArrayList<DayUse>()
            for ((date, day) in days.toSortedMap()) {
                if (date >= today || day.reported) {
                    continue
                }
                if (day.told.isNotEmpty()) {
                    result += DayUse(date, startOf(date.plusDays(1), zone) - 1, day.told.toMap())
                }
                day.told.clear()
                day.reported = true
            }
            result
        }
        // The last ones lived are kept, whatever their dates: a phone whose clock is moved a year away and back again finds
        // today with its use intact.
        while (days.size > DAYS_KEPT) {
            days.remove(days.minBy { it.value.turn }.key)
        }
        return done
    }

    private fun nextIn(
        wall: Long,
        zone: ZoneId,
        today: LocalDate,
        tomorrowStart: Long,
        todayDay: Day?,
        usedByLimit: HashMap<String, Long>?,
    ): Long? {
        var earliest = Long.MAX_VALUE
        fun consider(t: Long) {
            if (t > wall && t < earliest) earliest = t
        }
        for (rule in rules) {
            when (val term = rule.term) {
                Term.Block -> Unit
                is Term.Hours -> for (offset in -1L..7L) {
                    if (offset == -1L && term.to > term.from) continue
                    val date = today.plusDays(offset)
                    if (!holdsOn(term.days, date)) continue
                    val window = windowOf(rule.id, term, date, zone)
                    consider(window.from)
                    consider(window.until)
                    if (window.from > wall) break
                }
                is Term.Limit -> {
                    consider(tomorrowStart)
                    val app = front
                    if (screenOn && app != null && counts(rule, app) && !lifted(rule, wall) && holdsOn(term.days, today)) {
                        consider(wall + term.minutes * MINUTE - usedCached(rule, todayDay, usedByLimit))
                    }
                }
                is Term.Once -> once(rule, term).let {
                    if (!it.begun) consider(it.from) else if (!it.over) consider(wall + term.length - stood.getValue(onceKey(rule, term)))
                }
                is Term.Streak -> rest[rule.id]?.let { consider(wall + it) }
            }
        }
        for (exception in exceptions) {
            consider(exception.from)
            if (exception.id !in over) {
                consider(exception.until)
            }
        }
        if (reportUse) {
            consider(tomorrowStart)
        }
        return if (earliest == Long.MAX_VALUE) null else earliest - wall
    }

    private fun dateOf(wall: Long): LocalDate = dateOf(wall, clock.zone())

    private fun dateOf(wall: Long, zone: ZoneId): LocalDate {
        val held = cachedDate
        if (held != null && zone == cachedZone && wall >= cachedDayStart && wall < cachedNextMidnight) {
            return held
        }
        val date = Instant.ofEpochMilli(wall).atZone(zone).toLocalDate()
        val dayStart = startOf(date, zone)
        val nextMidnight = startOf(date.plusDays(1), zone)
        cachedZone = zone
        cachedDate = date
        cachedDayStart = dayStart
        cachedNextMidnight = nextMidnight
        return date
    }

    private fun startOf(date: LocalDate, zone: ZoneId): Long = date.atStartOfDay(zone).toInstant().toEpochMilli()

    // --- across a restart ----------------------------------------------------------------------------------------------

    /** What outlives the process: the days' use, what was already said, the rests and what is left of the exceptions. */
    fun save(): String {
        settle()
        val json = JSONObject().put("at", clock.wall())
        val dated = JSONObject()
        for ((date, day) in days) {
            val excused = JSONObject()
            day.excused.forEach { (rule, use) -> excused.put(rule, numbers(use)) }
            dated.put(date.toString(), JSONObject().put("use", numbers(day.use)).put("excused", excused).put("told", numbers(day.told)).put("reported", day.reported).put("turn", day.turn))
        }
        val saidJson = JSONObject()
        said.forEach { (rule, occurrence) -> saidJson.put(rule, occurrence) }
        return json.put("days", dated).put("said", saidJson).put("tried", numbers(tried)).put("rest", numbers(rest)).put("stood", numbers(stood))
            .put("spent", numbers(spent)).put("over", JSONArray(over.toList())).toString()
    }

    private fun numbers(map: Map<String, Long>): JSONObject = JSONObject().also { json -> map.forEach { (key, value) -> json.put(key, value) } }

    // Written by this class alone, so anything unreadable is a file cut short: what can be read is kept, the rest starts over.
    private fun load(text: String) {
        try {
            val json = JSONObject(text)
            // A phone that was off, or an app that was not running, still sat out its rest.
            val gone = max(0, clock.wall() - json.optLong("at"))
            each(json.optJSONObject("rest")) { rule, left -> if (left > gone) rest[rule] = left - gone }
            each(json.optJSONObject("stood")) { closure, ms -> stood[closure] = ms + gone }
            each(json.optJSONObject("spent")) { id, ms -> spent[id] = ms }
            each(json.optJSONObject("tried")) { key, at -> tried[key] = at }
            json.optJSONArray("over")?.let { array -> (0 until array.length()).forEach { over += array.optString(it) } }
            json.optJSONObject("said")?.let { keyed -> keyed.keys().forEach { said[it] = keyed.optString(it) } }
            val dated = json.optJSONObject("days") ?: return
            for (key in dated.keys()) {
                val stored = dated.optJSONObject(key) ?: continue
                val day = Day(reported = stored.optBoolean("reported"), turn = stored.optLong("turn"))
                turns = max(turns, day.turn)
                each(stored.optJSONObject("use")) { pkg, ms -> day.use[pkg] = ms }
                each(stored.optJSONObject("told")) { pkg, ms -> day.told[pkg] = ms }
                stored.optJSONObject("excused")?.let { byRule ->
                    for (rule in byRule.keys()) {
                        each(byRule.optJSONObject(rule)) { pkg, ms -> day.excused.getOrPut(rule) { HashMap() }[pkg] = ms }
                    }
                }
                days[LocalDate.parse(key)] = day
            }
        } catch (ignored: JSONException) {
            // Nothing readable: every count starts over.
        } catch (ignored: DateTimeException) {
            // The same, for a date.
        }
    }

    private inline fun each(json: JSONObject?, take: (String, Long) -> Unit) {
        json ?: return
        for (key in json.keys()) {
            take(key, json.optLong(key))
        }
    }

    companion object {
        const val MINUTE = 60_000L

        /**
         * The longest pause that is still scrolling. A text feed moves every few seconds, a feed of short videos once per
         * video, and most of those are over within this; somebody who has stopped to do something else is not.
         */
        const val BREATH_MS = 45_000L

        /** Writing or picking things out, not a feed: this many changes of text, or taps, within a minute ends a streak. */
        const val TYPED_MANY = 15
        const val TAPS_MANY = 12
        const val BUSY_WINDOW_MS = 60_000L

        /** Opening a blocked app again within this is the same try, said once. */
        const val TRY_AGAIN_MS = 10 * MINUTE

        private const val DAYS_KEPT = 14

        /** The two clocks drift apart by this much without anybody moving one: a network setting the time to the second. */
        private const val CLOCK_SLACK_MS = 30_000L
    }
}
