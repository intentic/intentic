import { capabilityEffects } from "@intentic/capability-catalog";
import { setLocale } from "@intentic/ui/i18n";
import { grantWords, phoneGrantChips } from "./grants";

// Every grant effects.ts can put in a device, browser or phone effect: each switch on, then each off, so a phrase
// behind either position of a switch is in the list.
const SWITCHES = [`shell`, `write`, `screen`, `control`, `sandboxes`, `read`, `act`, `screenshot`, `cookies`, `scripts`, `files`, `notifications`, `apps`];
const everyGrant = (): string[] => {
    const phrases = new Set<string>();
    for (const position of [`on`, `off`]) {
        const config = Object.fromEntries(SWITCHES.map((key) => [key, position]));
        for (const kind of [`device`, `webext`, `phone`] as const) {
            for (const effect of capabilityEffects({ kind, id: kind, config })) {
                if (`grants` in effect) {
                    effect.grants.forEach((grant) => phrases.add(grant));
                }
            }
        }
    }
    return [...phrases];
};

// The phone's pairing draws its switches as chips found by these phrases: a phrase effects.ts rewords would leave
// its chip dim while the switch is on.
test(`every grant a phone's switches produce lights one of its seven chips, and none lights with every switch off`, () => {
    const phoneGrantsWith = (position: string): readonly string[] => {
        const config = Object.fromEntries([`screen`, `control`, `files`, `write`, `notifications`, `apps`, `debug`].map((key) => [key, position]));
        const phone = capabilityEffects({ kind: `phone`, id: `phone`, config }).find((effect) => effect.kind === `own-phone`);
        return phone !== undefined && `grants` in phone ? phone.grants : [];
    };
    const all = phoneGrantsWith(`on`);
    expect(all).toHaveLength(7);
    expect(phoneGrantChips(all).map((chip) => [chip.key, chip.on])).toEqual([
        [`screen`, true],
        [`control`, true],
        [`files`, true],
        [`write`, true],
        [`notifications`, true],
        [`apps`, true],
        [`debug`, true],
    ]);
    expect(phoneGrantsWith(`off`)).toEqual([]);
    expect(phoneGrantChips([]).filter((chip) => chip.on)).toEqual([]);
});

describe(`in Polish`, () => {
    beforeAll(async () => {
        await setLocale(`pl`);
    });
    afterAll(async () => {
        await setLocale(`en`);
    });

    // A grant the package gains would otherwise be the one English phrase in a Polish sentence.
    test(`every grant effects.ts can produce has words`, () => {
        expect(everyGrant().filter((phrase) => grantWords(phrase) === phrase)).toEqual([]);
    });
});
