import { t } from "@intentic/ui/i18n";
import type { LocalBrowserAsk } from "../../app/environments/localHost";
import { answersOf, askWords } from "./agentAsks";

const from = { id: 1, name: `Mine`, host: `sandbox-1.sbx.test` } as const;
const deed = (parts: { kind: string; what?: string; text?: string; submit?: boolean }): LocalBrowserAsk => ({
    ...from,
    kind: `deed`,
    site: `https://shop.test`,
    about: `https://shop.test/cart`,
    deed: parts,
});

describe(`what an agent asks in the browser`, () => {
    it(`says who asks for a site and shows the agent's own reason`, () => {
        expect(askWords({ ...from, kind: `site`, site: `https://github.com`, why: `To read\n the build log.` }, t)).toEqual({
            question: `Mine asks to use github.com`,
            said: `To read the build log.`,
        });
    });

    it(`says one action by its parts, on the page it is on`, () => {
        const asked = (parts: Parameters<typeof deed>[0]): string => askWords(deed(parts), t).question;
        expect(askWords(deed({ kind: `click`, what: `Pay €20` }), t)).toEqual({ question: `Mine asks to click “Pay €20”`, said: `shop.test/cart` });
        expect(asked({ kind: `type`, what: `Amount`, text: `20`, submit: true })).toBe(`Mine asks to type “20” into “Amount” and press Enter`);
        expect(asked({ kind: `type`, what: `Amount`, text: `20` })).toBe(`Mine asks to type “20” into “Amount”`);
        // One a newer file server asks about that this page has no words for.
        expect(asked({ kind: `drag` })).toBe(`Mine asks to go on`);
        expect(asked({ kind: `click`, what: `x`.repeat(400) })).toBe(`Mine asks to click “${`x`.repeat(119)}…”`);
    });

    it(`offers reading apart from acting for a site alone, and No first`, () => {
        const answers = (ask: LocalBrowserAsk): readonly string[] => answersOf(ask, t).map(({ answer }) => answer);
        expect(answers({ ...from, kind: `site`, site: `https://a.test`, why: `` })).toEqual([`no`, `read`, `act`]);
        expect(answers(deed({ kind: `secret` }))).toEqual([`no`, `yes`]);
        expect(answers({ ...from, kind: `signIn`, site: `https://a.test`, account: `a` })).toEqual([`no`, `yes`]);
        expect(answers({ ...from, kind: `pair` })).toEqual([`no`, `yes`]);
    });
});
