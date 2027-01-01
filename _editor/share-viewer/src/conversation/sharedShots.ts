import { attachedPathsOf, type ChatShot, shotKey, shotsByTurn } from "@intentic/web/features/chat/transcript/shots/shots";
import type { ShotPictures } from "@intentic/web/features/chat/transcript/shots/shotPictures";
import type { ChatTurn } from "@intentic/web/models/conversations/transcript/transcript";
import { computed, type Ref } from "vue";

// Stands in a shot's key for the call that showed it: nobody's, the person sent it.
const ATTACHED = `attached`;

const attachedShot = (turn: ChatTurn, path: string): ChatShot => ({ key: shotKey(ATTACHED, path), path, toolId: ATTACHED, turnId: turn.id });

/**
 * Every picture of a shared conversation, by turn: those a turn's prompt went out with, then those its tools showed the
 * agent (shots.ts). In the chat an attachment is a thumbnail a pointer rests on; here it opens in the one viewer too, whose
 * reader may hold a phone.
 */
export const useSharedShots = (turns: Ref<readonly ChatTurn[]>, stepsShown: Ref<boolean>, pictures: ShotPictures) => {
    const shown = computed(() => shotsByTurn(turns.value, attachedPathsOf(turns.value), undefined));
    const attachedTo = (turn: ChatTurn): readonly ChatShot[] =>
        [turn.messages[0], ...turn.folded]
            .flatMap((row) => (row?.role === `user` ? (row.attachments ?? []) : []))
            .filter((path) => pictures.picture(path, `view`)?.url !== undefined)
            .map((path) => attachedShot(turn, path));
    return {
        all: computed((): ReadonlyMap<number, readonly ChatShot[]> => new Map(turns.value.map((turn) => [turn.id, [...attachedTo(turn), ...(shown.value.get(turn.id) ?? [])]]))),
        // What the strip at a turn's end draws: nothing its cards already do, once the steps are drawn.
        strip: (turn: ChatTurn): readonly ChatShot[] => (shown.value.get(turn.id) ?? []).filter((shot) => !stepsShown.value || shot.left === true),
        attached: attachedShot,
    };
};
