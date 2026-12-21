import { type InjectionKey, provide, type Ref, ref } from "vue";

// A press on a composer that has nothing to send with (Enter, or hands-free voice ending a sentence) does not open
// anything: it points at the one way on, which shakes once per nudge: the plans an empty chat offers (FirstPlans.vue), else
// the account notice's own press. The pane counts the nudges and both read them.
export const ACCOUNT_NUDGE: InjectionKey<Readonly<Ref<number>>> = Symbol(`intentic.chat-account-nudge`);

// Whether this pane's empty chat is offering the plans to connect: the notice over its composer stands down while it is,
// so one screen never asks for a model twice (ChatAccountPanel.vue).
export const PLANS_OFFERED: InjectionKey<Ref<boolean>> = Symbol(`intentic.chat-plans-offered`);

/** Provides a pane's nudge count, and whether its plans are on screen, to what is under it; returns the nudge. */
export const provideAccountNudge = (): (() => void) => {
    const nudges = ref(0);
    provide(ACCOUNT_NUDGE, nudges);
    provide(PLANS_OFFERED, ref(false));
    return () => {
        nudges.value += 1;
    };
};
