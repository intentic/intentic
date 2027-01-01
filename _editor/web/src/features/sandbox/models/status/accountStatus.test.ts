import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { t } from "@intentic/ui/i18n";
import de from "../../../../app/i18n/locales/de.json";
import en from "../../../../app/i18n/locales/en.json";
import es from "../../../../app/i18n/locales/es.json";
import fr from "../../../../app/i18n/locales/fr.json";
import pl from "../../../../app/i18n/locales/pl.json";
import { accountStatus, fitsLine, type StatusFacts } from "./accountStatus";

// An account's row says why it is not serving in one line that fits a phone. What a person has to do about it, and whatever
// the provider wrote, stand in the card behind that line.

const PAGE = `https://accounts.google.com/v3/signin/continue`;
// Anthropic's words for a seat an organization turned off, as they arrived.
const LONG = `Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access`;

const facts = (state: AccountState, over: Partial<StatusFacts> = {}): StatusFacts => ({
    provider: `claude`,
    name: `Claude`,
    state,
    account: { id: `a`, label: `lin@acme.dev` },
    signedOut: false,
    presses: { verify: true, reconnect: true },
    ...over,
});
const blocked = (fix: `admin` | `reconnect` | `wait`, reason: string, until?: number): AccountState => ({
    kind: `blocked`,
    fix,
    reason,
    ...(until === undefined ? {} : { until }),
});
const VERIFY: AccountState = { kind: `blocked`, fix: `verify`, reason: `Verify your account to continue.`, url: PAGE };
const words = (status: ReturnType<typeof accountStatus>): string[] => (status?.why?.lanes ?? []).flatMap((lane) => lane.steps.map((step) => step.text));

describe(`accountStatus`, () => {
    it(`says nothing of an account that is serving`, () => {
        expect(accountStatus(facts({ kind: `ready`, room: 40 }))).toBeUndefined();
        expect(accountStatus(facts({ kind: `unknown` }))).toBeUndefined();
    });

    it.each([
        [`Google's ask for the owner`, facts(VERIFY, { provider: `gemini`, name: `Google` })],
        [`a seat turned off`, facts(blocked(`admin`, LONG))],
        [`a refused sign-in`, facts(blocked(`reconnect`, LONG))],
        [`a Google account with no project`, facts(blocked(`reconnect`, LONG), { provider: `gemini`, name: `Google` })],
        [`a bench with an end`, facts(blocked(`wait`, LONG, 2_000_000_000))],
        [`a bench with none`, facts(blocked(`wait`, LONG))],
    ])(`keeps %s to one line, with the rest in its card`, (_what, given) => {
        const status = accountStatus(given);
        expect(fitsLine(status?.line ?? LONG)).toBe(true);
        expect(status?.why?.lanes.length).toBeGreaterThan(0);
    });

    it.each([`admin`, `reconnect`, `wait`] as const)(`hands on the provider's sentence whole where the fix is %s`, (fix) => {
        expect(accountStatus(facts(blocked(fix, LONG)))?.why?.said).toBe(LONG);
    });

    it(`leaves a provider's short sentence as the line, with no card to repeat it`, () => {
        expect(accountStatus(facts(blocked(`reconnect`, `401 token revoked`)))).toEqual({ line: `401 token revoked` });
    });

    // Several accounts are verified side by side, so each row's line has to tell its own stage from the others'.
    it(`says how far an account being verified is, and that it came back`, () => {
        const line = (verification: StatusFacts[`verification`], state: AccountState = VERIFY) => accountStatus(facts(state, { provider: `gemini`, name: `Google`, verification }));
        const stages = [undefined, `opened`, `asking`, `wanted`, `unanswered`] as const;
        expect(new Set(stages.map((stage) => line(stage)?.line)).size).toBe(stages.length);
        expect(stages.filter((stage) => line(stage)?.busy === true)).toEqual([`asking`]);
        expect(line(`wanted`, { kind: `ready`, room: 40 })).toEqual({ line: en.sandbox.accountStatus.verify.done, good: true });
    });

    it(`names no button its reader does not have`, () => {
        const gemini = { provider: `gemini`, name: `Google` } as const;
        expect(words(accountStatus(facts(VERIFY, gemini)))).toContain(en.sandbox.aiAccountSection.verify);
        expect(words(accountStatus(facts(VERIFY, gemini)))).toContain(t(`ui.action.reconnect`));
        expect(words(accountStatus(facts(VERIFY, { ...gemini, presses: { verify: false, reconnect: false } })))).not.toContain(en.sandbox.aiAccountSection.verify);
        expect(words(accountStatus(facts(VERIFY, { ...gemini, presses: { verify: true, reconnect: false } })))).not.toContain(t(`ui.action.reconnect`));
        expect(words(accountStatus(facts(blocked(`reconnect`, LONG), { presses: { verify: false, reconnect: false } })))).not.toContain(t(`ui.action.reconnect`));
    });
});

// The letters a phone holds in the 170px a row leaves its text beside a lone Disconnect. A row with a second button gives the
// words the whole width, which is what `fitsLine` measures. A language that runs long is where a line is cut.
const BESIDE_A_BUTTON = 28;
describe.each(Object.entries({ en, de, es, fr, pl }))(`the status lines in %s`, (_language, { sandbox: { accountStatus: status } }) => {
    it(`fit a phone`, () => {
        const beside = [status.off.line, status.setup.line, status.signIn.line, status.resting.line, status.resting.lineUntil.replace(`{when}`, `Sun 12:58`)];
        expect(beside.filter((line) => line.length > BESIDE_A_BUTTON)).toEqual([]);
        const { line, opened, asking, notYet, unanswered, done } = status.verify;
        expect([line, opened, asking, notYet, unanswered, done].filter((each) => !fitsLine(each))).toEqual([]);
    });
});
