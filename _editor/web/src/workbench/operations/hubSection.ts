import { inject, type InjectionKey, provide, type Ref } from "vue";

/** `<hub route name>:<section slug>`: the one address a hub row and the work behind it agree on (StartContext.hub). */
export const hubWorkKey = (hub: string, slug: string): string => `${hub}:${slug}`;

// The section a view is mounted in, provided by <HubLayout> so no view has to be told its own address. Read at the
// moment work starts, not at setup: the same component can be reused across two sections of one hub.
const HUB_SECTION: InjectionKey<Ref<string>> = Symbol(`hub-section`);

export const provideHubSection = (key: Ref<string>): void => provide(HUB_SECTION, key);

/** The hub section a view is mounted in, read at setup; undefined outside a hub. Read its value when work starts. */
export const injectHubSection = (): Ref<string> | undefined => inject(HUB_SECTION, undefined);
