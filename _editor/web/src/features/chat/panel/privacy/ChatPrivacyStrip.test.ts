// The privacy shield's strip above the composer: its press lets one provider read this one conversation, then sends what
// the refusal held. The only way through was once trusting the provider in every conversation (2026-10-02). When it stands
// at all is privacyStanding.test.ts's.
import "@intentic/testing/dom";
import { ACP, type AgentCapabilities, CURSOR } from "@intentic/sandbox-contract/models/agent-runtimes";
import { holdsRight, type ManageRight } from "@intentic/sandbox-contract/schemas/members";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { computed, nextTick, ref, shallowRef } from "vue";
import * as vueRouterOriginal from "vue-router";
import { mounting } from "../../../../testing/mounting";
import { RouterLinkStub } from "../../../../testing/routerLinkStub";

const provider = ref(`my-acp`);
const capabilities = ref<AgentCapabilities>(ACP);
const lastFailure = ref<{ code: string; text?: string }>();
const resumeQueue = jest.fn(async () => {});
jest.doMock(`../../../../models/conversations/panel/useChat-view`, () => ({
    usePaneView: () => ({
        conversation: shallowRef({
            conversationId: `c-1`,
        }),
        provider,
        capabilities,
        queuePaused: ref(`refused`),
        lastFailure,
        resumeQueue,
        streaming: ref(false),
    }),
}));
jest.doMock(`../../../../models/placement/runnerPlacement`, () => ({ placedRunner: () => undefined }));
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable: ref(true) }) }));
// The reader's tier and the parts they were given: granting is for whoever runs the shield (sandbox-contract `holdsRight`).
const caller = ref<{ tier: MemberTier; manages?: ManageRight[] }>({ tier: `owner` });
jest.doMock(`../../../../client/sandbox/access/useAccess`, () => ({
    useAccess: () => ({ holds: (right: ManageRight) => holdsRight(caller.value, right) }),
}));
const policy = ref<PrivacyShieldPolicy>(DEFAULT_PRIVACY_SHIELD);
const updatePolicy = jest.fn<(change: (current: PrivacyShieldPolicy) => PrivacyShieldPolicy) => Promise<void>>();
jest.doMock(`../../../../models/sandbox/usePrivacyShield`, () => ({
    usePrivacyShield: () => ({
        status: computed(() => ({
            policy: policy.value,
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
                    id: `my-acp`,
                    label: `My agent`,
                    shieldable: false,
                    local: false,
                },
            ],
        })),
        updatePolicy,
        isSaving: ref(false),
    }),
}));
// SAFETY: the stub renders the one prop the strip passes (`to`), which is all a RouterLink is asked for here.
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { default: ChatPrivacyStrip } = await import("./ChatPrivacyStrip.vue");
const mount = mounting();
const strip = () => {
    const element = mount(ChatPrivacyStrip);
    const button = (label: string) => [...element.querySelectorAll(`button`)].find((control) => control.textContent?.includes(label));
    return {
        said: (): string => element.textContent ?? ``,
        button,
        press: async (label: string): Promise<void> => {
            button(label)!.click();
            for (let turn = 0; turn < 5; turn += 1) {
                await nextTick();
            }
        },
    };
};

beforeEach(() => {
    provider.value = `my-acp`;
    capabilities.value = ACP;
    lastFailure.value = { code: `privacy-unshielded` };
    caller.value = { tier: `owner` };
    policy.value = { ...DEFAULT_PRIVACY_SHIELD, mode: `on` };
    resumeQueue.mockClear();
    updatePolicy.mockImplementation(async (change) => void (policy.value = change(policy.value)));
});

it(`lets the agent read this conversation alone, sends what the refusal held, and takes the grant back`, async () => {
    const { press, said } = strip();
    await press(`Let My agent read this conversation`);
    expect(policy.value.conversations).toEqual([{ conversationId: `c-1`, provider: `my-acp` }]);
    // Never the everywhere switch: that stays the owner's choice on the Safety page.
    expect(policy.value.trusted).toEqual([]);
    expect(resumeQueue).toHaveBeenCalledTimes(1);
    expect(said()).toContain(`My agent reads this conversation as it is`);
    await press(`Take back`);
    expect(policy.value.conversations).toEqual([]);
});

it(`says what the shield found once a turn was refused for it, in the daemon's words`, async () => {
    provider.value = `cursor`;
    capabilities.value = CURSOR;
    const text = `The privacy shield did not send this to Cursor: AGENTS.md holds personal data (names).`;
    lastFailure.value = { code: `privacy-instructions`, text };
    const { press, said } = strip();
    expect(said()).toContain(text);
    await press(`Let Cursor read this conversation`);
    expect(policy.value.conversations).toEqual([{ conversationId: `c-1`, provider: `cursor` }]);
    expect(resumeQueue).toHaveBeenCalledTimes(1);
});

it(`sends nothing when the queue is held for another reason, or the grant is refused`, async () => {
    lastFailure.value = { code: `sandbox-memory-low` };
    await strip().press(`Let My agent read this conversation`);
    expect(policy.value.conversations).toHaveLength(1);

    policy.value = { ...DEFAULT_PRIVACY_SHIELD, mode: `on` };
    lastFailure.value = { code: `privacy-unshielded` };
    updatePolicy.mockRejectedValue(new Error(`403`));
    const { press, said } = strip();
    await press(`Let My agent read this conversation`);
    expect(said()).toContain(`That didn't save.`);
    expect(resumeQueue).not.toHaveBeenCalled();
});

it.each([
    [{ tier: `collaborator`, manages: [`secrets`] }, false],
    [{ tier: `collaborator`, manages: [`privacy`] }, true],
    [{ tier: `maintainer` }, true],
] as [typeof caller.value, boolean][])(`offers the grant only to someone who runs the shield: %j`, (who, offered) => {
    caller.value = who;
    const { button, said } = strip();
    expect(button(`Let My agent read this conversation`) !== undefined).toBe(offered);
    expect(said().includes(`can let it through`)).toBe(!offered);
});
