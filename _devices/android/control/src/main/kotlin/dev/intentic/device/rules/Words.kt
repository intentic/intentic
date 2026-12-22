package dev.intentic.device.rules

import org.json.JSONObject
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import kotlin.math.ceil

/**
 * Every rule, every report and every signal as a sentence. The phone's user reads these before they accept anything and
 * whenever they want afterwards, so each says the whole of what the phone does, and the acceptance screen, the list of
 * rules and the notice over a closed app cannot word the same thing three ways.
 */
class Words(private val label: (String) -> String) {
    fun apps(apps: Apps): String =
        when {
            apps.only != null -> list(apps.only.map(label).distinct().sortedBy { it.lowercase() })
            apps.except.isEmpty() -> "every app"
            else -> "every app but ${list(apps.except.map(label).distinct().sortedBy { it.lowercase() })}"
        }

    /** The apps in a few words, for a title: "Feed and Video", "Feed and 2 more". */
    fun brief(apps: Apps): String {
        val names = apps.only?.map(label)?.distinct()?.sortedBy { it.lowercase() } ?: return apps(apps)
        return if (names.size > 2) "${names.first()} and ${names.size - 1} more" else list(names)
    }

    /** What a person calls the rule: its own name, or what it does. Apps closed for a while go by the apps. */
    fun name(rule: Rule): String = rule.name ?: if (rule.term is Term.Once) brief(rule.apps) else sentence(rule, null).removeSuffix(".")

    /** Apps closed for a while, as a title: "Feed closes at 17:05", "Feed is closed until 18:05". */
    fun closing(state: OnceState, now: Long, zone: ZoneId): String {
        val apps = upper(brief(state.rule.apps))
        return if (state.begun) "$apps ${isAre(state.rule.apps)} closed ${until(state.until, now, zone)}" else "$apps ${if (many(state.rule.apps) && state.rule.apps.only != null) "close" else "closes"} ${at(state.from, now, zone)}"
    }

    /** The whole of it: which apps, from when, until when. */
    fun closed(state: OnceState, now: Long, zone: ZoneId): String {
        val apps = upper("${apps(state.rule.apps)} ${isAre(state.rule.apps)} closed")
        return if (state.begun) "$apps ${until(state.until, now, zone)}." else "$apps ${at(state.from, now, zone).replaceFirst("at ", "from ")} ${until(state.until, now, zone)}."
    }

    /** Whose doing it is that apps are closed for a while. [manager] is null on a phone nobody manages. */
    fun closer(term: Term.Once, manager: String?): String = if (term.agent) "Your agent" else upper(manager ?: "your sandbox")

    /** [told] is who hears of a `report` rule. */
    fun sentence(rule: Rule, told: String?): String {
        val apps = apps(rule.apps)
        val whenUsed = when (val term = rule.term) {
            Term.Block -> "you open $apps"
            is Term.Hours -> "you open $apps ${hours(term)}"
            is Term.Limit -> "$apps ${was(rule.apps)} used for ${minutes(term.minutes)} in a day${on(term.days)}"
            is Term.Streak -> "you scroll in $apps for ${minutes(term.minutes)} without a break"
            is Term.Once -> "you open $apps while ${if (many(rule.apps)) "they are" else "it is"} closed"
        }
        return when (rule.act) {
            Act.STOP -> upper(
                "$apps ${isAre(rule.apps)} closed" + when (val term = rule.term) {
                    Term.Block -> ", always."
                    is Term.Hours -> " ${hours(term)}."
                    is Term.Limit -> " after ${minutes(term.minutes)} a day${on(term.days)}${if (many(rule.apps)) ", all of them together" else ""}."
                    is Term.Streak -> " for ${minutes(term.rest)} after ${minutes(term.minutes)} of scrolling without a break."
                    is Term.Once -> " for ${minutes(ceil(term.length / 60_000.0).toInt())}."
                },
            )
            Act.REMIND -> "You are reminded when $whenUsed."
            Act.REPORT -> "${upper(told ?: "your sandbox")} is told when $whenUsed. Nothing is closed."
        }
    }

    /** What leaves the phone, line by line, beginning with what every rule implies. */
    fun reports(policy: Policy): List<String> {
        val lines = ArrayList<String>()
        if (policy.held.any { it.enabled }) {
            lines += "Each time a rule is met: which rule, which app, and when."
        }
        if (policy.report.usage) {
            lines += "Once a day, how long each app was in front. Calls, the home screen, the keyboard and settings are not counted."
        }
        if (policy.report.apps) {
            lines += "Apps installed and removed."
        }
        policy.report.notices?.let {
            lines += "Notifications from ${apps(it.apps)} that hold one of these phrases: ${it.phrases.joinToString(", ") { phrase -> "\"$phrase\"" }}. " +
                "The app's name, the title and up to ${NoticeMatcher.AROUND_CHARS} characters around the phrase are sent. The phone compares them itself, and any other notification stays on it."
        }
        if (policy.managed || lines.isNotEmpty()) {
            lines += "When this phone can no longer hold its rules, and when it can again."
            lines += "When you ask for more time, with the reason you give."
        }
        if (policy.managed) {
            lines += "Whether you accept or decline being managed, and if this phone is released with its recovery code."
        }
        return lines
    }

    /** One line about a signal, for the list of what was reported. */
    fun signal(json: JSONObject, rule: (String) -> Rule?): String {
        val app = json.optString("label").ifEmpty { json.optString("package").ifEmpty { "an app" } }
        // A closure is gone from the policy once it is over, and its id says nothing to anybody.
        val named = json.optString("rule").let { rule(it)?.let(::name) }
        val minutes = json.optInt("minutes")
        val text = json.optString("text")
        return when (SignalKind.of(json.optString("kind"))) {
            SignalKind.RULE_MET -> if (json.optString("ruleKind") == "closure") "$app was closed for a while." else "The rule \"${named ?: json.optString("rule")}\" was met in $app${if (minutes > 0) ", at ${minutes(minutes)}" else ""}."
            SignalKind.DAY_USAGE -> {
                val used = json.optJSONArray("usage")
                val lines = (0 until (used?.length() ?: 0)).mapNotNull { used?.optJSONObject(it) }
                    .map { "${it.optString("label")} ${minutes(ceil(it.optDouble("minutes")).toInt())}" }
                "How long each app was in front on ${json.optString("what")}: ${lines.joinToString(", ")}."
            }
            SignalKind.APP_INSTALLED -> "$app was installed."
            SignalKind.APP_REMOVED -> "$app was removed."
            SignalKind.NOTICE_MATCHED -> "A notification from $app held \"${json.optString("phrase")}\". Sent: \"${json.optString("title")}\", \"$text\"."
            SignalKind.TIME_ASKED -> "You asked for ${minutes(minutes)} more${named?.let { " for \"$it\"" }.orEmpty()}${if (text.isEmpty()) "" else ": \"$text\""}."
            SignalKind.ACCESS_LOST, SignalKind.ACCESS_RESTORED, SignalKind.MANAGEMENT -> text
            null -> json.optString("kind")
        }
    }

    companion object {
        private val DAYS = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")

        fun minutes(count: Int): String {
            val hours = count / 60
            val left = count % 60
            val hoursText = if (hours == 1) "1 hour" else "$hours hours"
            val leftText = if (left == 1) "1 minute" else "$left minutes"
            return when {
                count < 60 -> leftText
                left == 0 -> hoursText
                else -> "$hoursText $leftText"
            }
        }

        fun time(at: LocalTime): String = "%02d:%02d".format(at.hour, at.minute)

        private fun hours(term: Term.Hours): String = "from ${time(term.from)} to ${time(term.to)}${on(term.days)}"

        private fun on(days: Set<Int>?): String =
            when {
                days == null || days.size == 7 -> ""
                days == setOf(1, 2, 3, 4, 5) -> " on weekdays"
                days == setOf(0, 6) -> " at weekends"
                // Monday first, as a week is read, though the sandbox counts from Sunday.
                else -> " on ${list(days.sortedBy { (it + 6) % 7 }.map { DAYS[it] })}"
            }

        private fun many(apps: Apps): Boolean = apps.only == null || apps.only.size > 1

        private fun isAre(apps: Apps): String = if (apps.only != null && apps.only.size > 1) "are" else "is"

        private fun was(apps: Apps): String = if (apps.only != null && apps.only.size > 1) "were" else "was"

        fun list(items: List<String>): String = if (items.size < 2) items.firstOrNull().orEmpty() else "${items.dropLast(1).joinToString(", ")} and ${items.last()}"

        /** [text] at the start of a sentence. An address stays as it is written: that is somebody's name here. */
        fun upper(text: String): String = if ('@' in text.substringBefore(' ')) text else text.replaceFirstChar { it.uppercase() }

        /** "until 07:00", "until midnight", "until tomorrow at 07:00", "until Monday at 07:00"; null has no end of its own. */
        fun until(at: Long?, now: Long, zone: ZoneId): String {
            if (at == null) {
                return "until the rule is changed"
            }
            return "until ${moment(at, now, zone, midnight = "midnight")}"
        }

        /** "at 17:05", "tomorrow at 07:00", "Monday at 07:00": when something begins. */
        fun at(at: Long, now: Long, zone: ZoneId): String = moment(at, now, zone, midnight = null).let { if (it.first().isDigit()) "at $it" else it }

        private fun moment(at: Long, now: Long, zone: ZoneId, midnight: String?): String {
            // To the minute, upward: "until 21:30" must not still be closed at 21:30.
            val end = roundUp(Instant.ofEpochMilli(at).atZone(zone))
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            val clock = time(end.toLocalTime())
            return when (end.toLocalDate()) {
                today -> clock
                today.plusDays(1) -> if (midnight != null && end.toLocalTime() == LocalTime.MIDNIGHT) midnight else "tomorrow at $clock"
                else -> "${DAYS[end.dayOfWeek.value % 7]} at $clock"
            }
        }

        private fun roundUp(at: ZonedDateTime): ZonedDateTime {
            val minute = at.truncatedTo(ChronoUnit.MINUTES)
            return if (minute == at) at else minute.plusMinutes(1)
        }
    }
}
