package dev.intentic.app.core

/**
 * The numbers [Core.row] answers with. The core holds the same ones (`src/conversation/row.blood` for the view kinds,
 * `src/render/spans.blood` for the span kinds), and a change there is a change here.
 */
object Spans {
    // A row's view kind: the first int of its answer.
    const val VIEW_USER = 0
    const val VIEW_ASSISTANT = 1
    const val VIEW_NOTICE = 2
    const val VIEW_CARD = 3
    const val VIEW_PAGE = 4
    /** Something that arrived for the agent (a report, a message, news of a subagent): framed, with no buttons. */
    const val VIEW_BOX = 5
    /** Drawn by another row (its turn's receipt, the block of reports before it): no height at all. */
    const val VIEW_HIDDEN = 6

    // A span's kind, the third int of each quad; what its fourth (`arg`) means is noted where it means anything.
    const val BOLD = 1
    const val ITALIC = 2
    /** Inline code, on [RowLook]'s wash for it. */
    const val CODE = 3
    /** A fenced block's lines, on [RowLook]'s well. */
    const val BLOCK = 4
    const val LINK = 6
    /** arg: the level, 1 to 6. */
    const val HEADING = 7
    /** A table, drawn monospace. */
    const val TABLE = 8
    /** A tool line; arg: 0 running, 1 done, 2 failed. */
    const val TOOL = 9
    const val STRIKE = 10
    const val QUOTE = 11
    const val THINKING = 12
    /** A checklist item; arg: 0 pending, 1 in progress, 2 done. */
    const val TODO = 13
    const val MUTED = 14
    /** A card's title. */
    const val TITLE = 15
    /** A range a tap acts on; arg: the action ([ACT_FOLD], [ACT_TARGET], [ACT_STEPS]) << 16 | its value. */
    const val PRESS = 16
    /** One of the web's glyphs over the one placeholder character it covers; arg: glyph | tone << 8 (Glyphs.kt). */
    const val ICON = 17
    /** arg: one of the theme's inks, a TONE_*. */
    const val TONE = 18
    /** arg: the size, in percent of the row's. */
    const val SIZE = 19
    /** The code face, with no background. */
    const val MONO = 20
    /** The lines it covers start arg sp in. */
    const val INDENT = 21
    /** A tool's output: monospace on the inset, scrolled sideways rather than wrapped. */
    const val OUTPUT = 22
    /** A diff line; arg: 1 added, 2 removed. */
    const val DIFF = 23
    /** Pushed to the far edge of its line, after the tab before it. */
    const val END = 24
    /** A code token; arg: its role, a SYNTAX_*, drawn in this look's colour for it ([Inks.syntax]). */
    const val SYNTAX = 25
    /** The row opens on another day than the one before it; arg: that day, from the epoch, here. Drawn above the row. */
    const val DAY = 26
    /** A prompt's own words, apart from its files, notes and clock: what the pin above the turn says. */
    const val SAID = 27
    /**
     * A line hung under its mark: every line it wraps to starts where its words do. arg: lead | column << 8 | above << 16 |
     * marks << 24, in sp. With a `column` the mark ends at the line's first tab and is set right against its words, which
     * start `lead` + `column` in; without one it is the line's first `marks` characters, and its words follow it.
     */
    const val HANG = 28
    /** What a card's or a page's row says over its frame: the steps that led to it, and the newline after them the frame's. */
    const val LEAD = 29
    /** The row opens a new topic: a line is drawn above it, over its date. */
    const val TOPIC = 30
    /** The row is of a topic the conversation has left: drawn faded. */
    const val PAST = 31

    // What a press does.
    /** Opens or folds part `value` of the row: Request.Fold. */
    const val ACT_FOLD = 1
    /** Goes where the row's target `value` says (Core.rowTarget): a web address, `file:<path>`, `agent:<id>`. */
    const val ACT_TARGET = 2
    /** Shows every run's steps (`value` 1) or folds them again (0): the app's own setting, sent as RowSettings. */
    const val ACT_STEPS = 3

    // What a code token is: the approved mock's `.code` classes, and the web's comment.
    const val SYNTAX_KEYWORD = 1
    const val SYNTAX_STRING = 2
    const val SYNTAX_FUNCTION = 3
    const val SYNTAX_NUMBER = 4
    const val SYNTAX_COMMENT = 5

    // The theme's inks.
    const val TONE_CONTENT = 0
    const val TONE_MUTED = 1
    const val TONE_SUBTLE = 2
    const val TONE_ACCENT = 3
    const val TONE_LINK = 4
    const val TONE_DANGER = 5
    const val TONE_SUCCESS = 6
    const val TONE_WARNING = 7
}
