import type { DoorKind, DoorTokens } from "./door-tokens.js";

// The door credentials in memory, for suites with no workspace to persist into. A rotation changes the credential.
export const memoryDoorTokens = (): DoorTokens => {
    const doors = new Map<string, string>();
    let minted = 0;
    const at = (kind: DoorKind, id: string): string => `${kind}:${id}`;
    const mint = (kind: DoorKind, id: string): string => {
        minted += 1;
        const token = `${kind}-door-token-${String(minted)}`;
        doors.set(at(kind, id), token);
        return token;
    };
    return {
        ensure: async (kind, id) => doors.get(at(kind, id)) ?? mint(kind, id),
        peek: async (kind, id) => doors.get(at(kind, id)),
        verify: async (kind, id, presented) => presented !== "" && doors.get(at(kind, id)) === presented,
        rotate: async (kind, id) => mint(kind, id),
        remove: async (kind, id) => void doors.delete(at(kind, id)),
    };
};
