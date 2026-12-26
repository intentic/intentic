import { ZoneSchema } from "@intentic/sandbox-contract/time";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { scheduleBadge, scheduleSentence } from "./scheduleWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const UTC = ZoneSchema.parse(`UTC`);
const WARSAW = ZoneSchema.parse(`Europe/Warsaw`);

it.each([
    [`*/10 * * * *`, `Every 10 minutes`],
    [`37 * * * *`, `Every hour at :37`],
    [`0 */2 * * 1-5`, `Every 2 hours at :00, weekdays`],
    [`11 9-22 * * 1,3,4`, `Every hour from 09:11 to 22:11, on Mon, Wed and Thu`],
    // A stepped window stops at the last hour it actually fires in.
    [`0 9-22/4 * * *`, `Every 4 hours from 09:00 to 21:00`],
    [`0 5 * * *`, `Every day at 05:00`],
    [`0 10 * * 6,7`, `Weekends at 10:00`],
    [`7 11 * * 0,5,2`, `Every Tue, Fri and Sun at 11:07`],
    [`0 9,14 * * 1-5`, `Weekdays at 09:00 and 14:00`],
    [`0 9 1 * *`, `Monthly on the 1st at 09:00`],
])(`says %s as "%s"`, (cron, sentence) => {
    expect(scheduleSentence(cron, UTC, UTC)).toBe(sentence);
});

it.each([`0 0 L * *`, `0 9 * 1 *`, `0 9 1 * 1`, `*/5 9 * * *`, `0 9 * *`, `61 9 * * *`, `0 9 * * 5-2`])(
    `leaves %s to the caller, never guessed`,
    (cron) => {
        expect(scheduleSentence(cron, UTC, UTC)).toBeUndefined();
    },
);

test(`names the clock only for a reader on another one, and only where a time is named`, () => {
    expect(scheduleSentence(`7 9-22 * * *`, WARSAW, UTC)).toBe(`Every hour from 09:07 to 22:07 UTC`);
    expect(scheduleSentence(`47 */2 * * *`, WARSAW, UTC)).toBe(`Every 2 hours at :47`);
});

test(`a row's badge stays short, and is the sentence before it is the bare cron`, () => {
    expect(scheduleBadge({ cron: `30 17 * * 1-5` }, UTC, UTC)).toBe(`Weekdays 17:30`);
    expect(scheduleBadge({ cron: `0 9,14 * * 1-5` }, UTC, UTC)).toBe(`Weekdays at 09:00 and 14:00`);
    expect(scheduleBadge({ cron: `0 0 L * *` }, UTC, UTC)).toBe(`0 0 L * *`);
});
