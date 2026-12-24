import { ACP, CLAUDE_CODE, CODEX, CURSOR } from "@intentic/sandbox-contract/models/agent-runtimes";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { type LastFailure, type PrivacyStanding, privacyStanding } from "./privacyStanding";

// What the strip says before a send is the daemon's own verdict on the route the next turn would take: said wrongly, it
// asks for a grant that lets a provider read the conversation as it is for nothing.

const RUNTIMES = { "my-acp": ACP, claude: CLAUDE_CODE, codex: CODEX, cursor: CURSOR };
const standing = (
    provider: keyof typeof RUNTIMES,
    policy: Partial<PrivacyShieldPolicy> = {},
    failure?: LastFailure,
    runner?: string,
): PrivacyStanding | undefined =>
    privacyStanding(
        {
            policy: {
                ...DEFAULT_PRIVACY_SHIELD,
                mode: `on`,
                ...policy,
            },
            known: 0,
            tokens: 0,
            readers: {
                ocr: false,
                model: false,
            },
            providers: [
                {
                    id: `cursor`,
                    label: `Cursor`,
                    shieldable: true,
                    local: false,
                },
                {
                    id: `claude`,
                    label: `Claude`,
                    shieldable: true,
                    local: false,
                },
                {
                    id: `my-acp`,
                    label: `My agent`,
                    shieldable: false,
                    local: false,
                },
            ],
        },
        provider,
        RUNTIMES[provider],
        `c-1`,
        failure,
        runner,
    );
const granted = (provider: string, conversationId = `c-1`) => ({ conversations: [{ conversationId, provider }] });
const FOUND: LastFailure = { code: `privacy-instructions`, text: `AGENTS.md holds personal data (names).` };
const UNSHIELDED: LastFailure = { code: `privacy-unshielded`, text: `…` };

it.each<[string, PrivacyStanding | undefined, PrivacyStanding | undefined]>([
    [`a runtime the shield can't read at all is turned away`, standing(`my-acp`), { kind: `refused`, provider: `my-acp`, label: `My agent` }],
    [`not while the shield is off`, standing(`my-acp`, { mode: `off` }), undefined],
    [`nor while it only watches`, standing(`my-acp`, { mode: `watch` }), undefined],
    [`nor for a provider trusted everywhere`, standing(`my-acp`, { trusted: [`my-acp`] }), undefined],
    [`nor before the shield is read`, privacyStanding(undefined, `my-acp`, ACP, `c-1`), undefined],
    [`the gateway masks this one`, standing(`claude`), undefined],
    // 2026-10-08: opening a Cursor chat showed the refusal before a word was written.
    [`hooks read this one, and nothing was found yet`, standing(`cursor`), undefined],
    [`its last turn failed over something else`, standing(`cursor`, {}, { code: `sandbox-memory-low` }), undefined],
    [
        `what was found is said in the daemon's words`,
        standing(`cursor`, {}, FOUND),
        { kind: `found`, provider: `cursor`, label: `Cursor`, reason: FOUND.text },
    ],
    // 2026-10-11: a chat placed on a runner was turned away only after the send. A runner calls its provider from its own machine.
    [
        `a runner turns it away whatever the runtime`,
        standing(`claude`, {}, undefined, `omen`),
        { kind: `refused`, provider: `claude`, label: `Claude`, runner: `omen` },
    ],
    [
        `and over what a turn found before`,
        standing(`cursor`, {}, UNSHIELDED, `omen`),
        { kind: `refused`, provider: `cursor`, label: `Cursor`, runner: `omen` },
    ],
    [`until its provider is trusted`, standing(`cursor`, { trusted: [`cursor`] }, undefined, `omen`), undefined],
    // 2026-10-21: a runner's refusal, or another provider's, was said as found after the conversation came back from it.
    [`a runner's refusal, back here`, standing(`claude`, {}, { ...UNSHIELDED, route: `runner`, provider: `claude` }), undefined],
    [`a hooked one's too`, standing(`cursor`, {}, { ...UNSHIELDED, route: `runner`, provider: `cursor` }), undefined],
    [`another provider's refusal`, standing(`claude`, {}, { ...UNSHIELDED, route: `runtime`, provider: `my-acp` }), undefined],
    // Codex called with the container's own key goes past the gateway: only its turn finds that, and the grant clears it.
    [
        `a route only a turn finds`,
        standing(`codex`, {}, { ...UNSHIELDED, route: `own-key`, provider: `codex` }),
        { kind: `found`, provider: `codex`, label: `Codex`, reason: `…` },
    ],
])(`%s`, (_name, said, expected) => {
    expect(said).toEqual(expected);
});

it(`reads a grant for this conversation as granted on every route, and one for another conversation as none`, () => {
    expect(
        [standing(`my-acp`, granted(`my-acp`)), standing(`claude`, granted(`claude`)), standing(`cursor`, granted(`cursor`), undefined, `omen`)].map(
            (said) => said?.kind,
        ),
    ).toEqual([`granted`, `granted`, `granted`]);
    expect([standing(`my-acp`, granted(`my-acp`, `c-2`))?.kind, standing(`claude`, granted(`claude`, `c-2`))]).toEqual([`refused`, undefined]);
});
