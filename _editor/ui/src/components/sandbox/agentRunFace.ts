import { type Component, shallowRef } from "vue";

// THE MODEL A RUN BUTTON WOULD START, AS THE APP DRAWS IT: its provider's mark, its name and its effort (props `choice`,
// an AgentRunChoice, and `compact`, for the mark alone). The marks and the ladders are the app's to know, so it hands the
// component in, and a button an extension draws wears the same one. Until it is in, the button says the name alone.
// the one component the app provides at startup
const provided = shallowRef<Component | undefined>();

/** Hands in the face every AgentRunButton draws its model with. */
export const provideAgentRunFace = (face: Component): void => {
    provided.value = face;
};

export const agentRunFace = (): Component | undefined => provided.value;
