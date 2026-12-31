import type { LiveLog } from "@intentic/sandbox-contract/schemas/s2s";
import type { TypedT } from "@intentic/ui/i18n";
import { callLogWords } from "./callLog";

// The keys and what fills them stand for the words, so a case reads the rule and not the copy.
const t = ((key: string, values?: Record<string, unknown>) => (values === undefined ? key : `${key}(${Object.values(values).join(`,`)})`)) as TypedT;
const log = (more: Partial<LiveLog>): LiveLog => ({ outcome: `answered`, video: false, ...more });

it.each([
    [`a talk`, `out`, log({ seconds: 734 }), { words: `calls.log.voice`, lasted: `12m 14s`, missed: false, again: false }],
    [`a talk with a camera`, `in`, log({ video: true, seconds: 5 }), { words: `calls.log.video`, lasted: `5s`, missed: false, again: false }],
    [`one of four`, `out`, log({ seconds: 60, people: 4 }), { words: `calls.log.group(4)`, lasted: `1m`, missed: false, again: false }],
    [`one that came in and nobody took`, `in`, log({ outcome: `missed` }), { words: `calls.log.missedVoice`, lasted: undefined, missed: true, again: true }],
    [`the same with a camera`, `in`, log({ outcome: `missed`, video: true }), { words: `calls.log.missedVideo`, lasted: undefined, missed: true, again: true }],
    [`one turned away here`, `in`, log({ outcome: `declined` }), { words: `calls.log.declinedIn`, lasted: undefined, missed: false, again: true }],
    [`one nobody there took`, `out`, log({ outcome: `missed` }), { words: `calls.log.noAnswer`, lasted: undefined, missed: false, again: true }],
    [`one turned away there`, `out`, log({ outcome: `declined` }), { words: `calls.log.declined`, lasted: undefined, missed: false, again: true }],
    [`one that never rang`, `out`, log({ outcome: `unreachable` }), { words: `calls.log.unreachable`, lasted: undefined, missed: false, again: true }],
] as const)(`says %s`, (_what, direction, held, told) => {
    expect(callLogWords(held, direction, t)).toEqual(told);
});
