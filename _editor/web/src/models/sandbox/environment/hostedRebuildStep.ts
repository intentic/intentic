import { type Component, shallowRef } from "vue";

// The Environment card's hosted rebuild step (features/sandbox/environment/rebuild/HostedRebuild.vue, props `sandboxId`,
// `hash`, `content`), drawn also on an environment need's card in the chat. main.ts hands it in: the chat's features may
// not import the sandbox's, which import the chat. Until it is in, the need's card links to the Environment card instead.
// allow(module-state): the one component main.ts provides at startup
const provided = shallowRef<Component | undefined>();

/** Hands in the hosted rebuild step. */
export const provideHostedRebuildStep = (step: Component): void => {
    provided.value = step;
};

export const hostedRebuildStep = (): Component | undefined => provided.value;
