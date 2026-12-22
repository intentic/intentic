package dev.intentic.app

import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxRow

/** A board card with everything the test does not name at rest: an idle card of nobody's, nothing to offer. */
fun boardCard(
    id: String,
    lane: BoardLane = BoardLane.Active,
    updatedAt: Double = 1.0,
    status: String = "idle",
    working: Boolean = false,
    title: String? = null,
): BoardCard =
    BoardCard(
        id = id,
        title = title,
        lane = lane,
        status = status,
        working = working,
        unread = false,
        updatedAt = updatedAt,
        familyCalls = 0u,
        failureOwn = false,
        ring = Ring(segments = 1u, filled = 0u, active = 0u, asking = false, seal = RingSeal.Open),
        answeredAt = updatedAt,
        calls = false,
        archived = false,
        canArchive = false,
        clearable = false,
        familyGoing = false,
        watching = false,
        reactions = emptyList(),
    )

/** A sandbox row of the reader's own, on their own machine. */
fun sandboxRow(id: String, name: String, role: String = "owner", asleep: Boolean = false, access: SandboxAccess? = null): SandboxRow =
    SandboxRow(id = id, name = name, role = role, asleep = asleep, placement = Placement.Own, shared = role != "owner", unfinished = false, access = access)
