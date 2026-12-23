import { t } from "@intentic/ui/i18n";
import type { LocalBrowserAsk } from "../../../app/environments/localHost";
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

    it(`says what a file, a script or a borrowed sign-in comes to`, () => {
        const about = `shop.test/cart`;
        expect(askWords(deed({ kind: `upload`, what: `a.pdf`, text: `1.2 MB` }), t)).toEqual({
            question: `Mine asks to attach “a.pdf” (1.2 MB)`,
            said: about,
        });
        const means = `A script can press and send anything here as you.`;
        expect(askWords(deed({ kind: `try`, text: `15` }), t)).toEqual({
            question: `Mine asks to try scripts here for 15 minutes`,
            said: about,
            means,
        });
        // Where its card says to ask always, a yes is to one.
        expect(askWords(deed({ kind: `try` }), t)).toEqual({ question: `Mine asks to try a script here`, said: about, means });
        expect(askWords({ ...from, kind: `lend`, site: `https://github.com`, account: `bot` }, t)).toEqual({
            question: `Mine asks to sign this browser in to github.com as “bot”`,
            means: `It replaces your own sign-in for github.com here.`,
        });
        const script = { name: `Sizes`, version: `1`, description: ``, sites: [`https://a.test`, `http://b.test:8080`] };
        expect(askWords({ ...from, kind: `script`, script, update: false }, t)).toEqual({
            question: `Mine asks to install “Sizes”`,
            means: `It changes pages on a.test, http://b.test:8080 and can send what it sees there anywhere.`,
        });
        const changed = { ...from, kind: `script`, script: { ...script, description: `Shows sizes.` }, update: true } as const;
        expect(askWords(changed, t)).toMatchObject({ question: `Mine asks to update “Sizes”`, said: `Shows sizes.` });
        expect(answersOf(changed, t).map(({ label }) => label)).toEqual([`No`, `Update`]);
    });

    it(`offers reading apart from acting for a site alone, and No first`, () => {
        const answers = (ask: LocalBrowserAsk): readonly string[] => answersOf(ask, t).map(({ answer }) => answer);
        expect(answers({ ...from, kind: `site`, site: `https://a.test`, why: `` })).toEqual([`no`, `read`, `act`]);
        expect(answers(deed({ kind: `secret` }))).toEqual([`no`, `yes`]);
        expect(answers({ ...from, kind: `signIn`, site: `https://a.test`, account: `a` })).toEqual([`no`, `yes`]);
        expect(answers({ ...from, kind: `pair` })).toEqual([`no`, `yes`]);
    });
});
