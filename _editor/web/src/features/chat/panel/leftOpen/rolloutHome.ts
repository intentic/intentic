import { inject, type InjectionKey, onBeforeUnmount, provide, readonly, type Ref, ref, watchEffect } from "vue";

// WHICH LINE OF A PANE'S DOCK SAYS ITS ROLLOUTS. The Landed line (ChatShipStrip) says them while it is drawn, beside
// the change they wait to deploy; the Left open line (ChatLeftOpen) says them otherwise. The two are siblings that only
// the pane's dock (ChatPaneDock) holds, so it provides the one fact between them: whether the Landed line is up.

const KEY: InjectionKey<Ref<boolean>> = Symbol(`rollouts-on-landed`);

/** In the pane's dock: the place the Landed line says whether it is drawn. */
export const provideRolloutHome = (): void => {
    provide(KEY, ref(false));
};

/** In the Landed line: it holds the rollouts while `drawn` is true, and lets them go when it unmounts. */
export const holdRollouts = (drawn: () => boolean): void => {
    const home = inject(KEY, undefined);
    if (home === undefined) {
        return;
    }
    watchEffect(() => {
        home.value = drawn();
    });
    onBeforeUnmount(() => {
        home.value = false;
    });
};

/** In the Left open line: whether the Landed line says the rollouts, so this one leaves them out. */
export const useRolloutsOnLanded = (): Readonly<Ref<boolean>> => readonly(inject(KEY, ref(false)));
