import type { TurnTimePart } from "@intentic/sandbox-contract/time/turn-time";
import { formatList } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { TimeSlice } from "../../../../models/conversations/transcript/turnTimeSplit";

/* HOW A TURN'S TIME SPLIT LOOKS (NoticeReceipt's bar, NoticeTimeSplit's rows). Each part keeps its colour whatever else
   the turn held, so "blue is the model" is learned once: a chart series per kind of hold, and a part that stands beside
   another drawn in its lighter shade (the provider's retries by the model, the other tools by the commands). The sandbox's
   own work is the achromatic series, and the small parts folded together fainter still. */

const FILL = {
    model: `bg-series-2`,
    provider: `bg-series-2/45`,
    commands: `bg-series-1`,
    tools: `bg-series-1/45`,
    delegated: `bg-series-3`,
    memory: `bg-series-4`,
    person: `bg-series-5`,
    sandbox: `bg-series-other`,
    other: `bg-content/15`,
} as const satisfies Readonly<Record<TimeSlice[`part`], string>>;

/** The slice's colour, as a background class. */
export const sliceFill = (slice: Pick<TimeSlice, `part`>): string => FILL[slice.part];

const NAMES = {
    model: () => t(`chat.noticeTimeSplit.parts.model.name`),
    provider: () => t(`chat.noticeTimeSplit.parts.provider.name`),
    commands: () => t(`chat.noticeTimeSplit.parts.commands.name`),
    memory: () => t(`chat.noticeTimeSplit.parts.memory.name`),
    delegated: () => t(`chat.noticeTimeSplit.parts.delegated.name`),
    person: () => t(`chat.noticeTimeSplit.parts.person.name`),
    tools: () => t(`chat.noticeTimeSplit.parts.tools.name`),
    sandbox: () => t(`chat.noticeTimeSplit.parts.sandbox.name`),
} as const satisfies Readonly<Record<TurnTimePart, () => string>>;

// What each part is, in a few words: the model "reading, thinking and writing", memory "heavy commands waiting for free
// memory" (the contract's TurnTimePartsSchema says each in full).
const MEANINGS = {
    model: () => t(`chat.noticeTimeSplit.parts.model.meaning`),
    provider: () => t(`chat.noticeTimeSplit.parts.provider.meaning`),
    commands: () => t(`chat.noticeTimeSplit.parts.commands.meaning`),
    memory: () => t(`chat.noticeTimeSplit.parts.memory.meaning`),
    delegated: () => t(`chat.noticeTimeSplit.parts.delegated.meaning`),
    person: () => t(`chat.noticeTimeSplit.parts.person.meaning`),
    tools: () => t(`chat.noticeTimeSplit.parts.tools.meaning`),
    sandbox: () => t(`chat.noticeTimeSplit.parts.sandbox.meaning`),
} as const satisfies Readonly<Record<TurnTimePart, () => string>>;

/** The slice's name: the part's own, or "Other" for the small ones folded together. */
export const sliceName = (slice: Pick<TimeSlice, `part`>): string => (slice.part === `other` ? t(`chat.noticeTimeSplit.other`) : NAMES[slice.part]());

/** What the slice is, in a few words; for the folded slice, the names of the parts it holds. */
export const sliceMeaning = (slice: Pick<TimeSlice, `part` | `folded`>): string =>
    slice.part === `other` ? formatList(slice.folded.map((part) => NAMES[part]()), `unit`) : MEANINGS[slice.part]();
