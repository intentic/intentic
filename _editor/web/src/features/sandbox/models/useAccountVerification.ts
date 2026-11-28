import { onScopeDispose, readonly, ref, watch } from "vue";
import { refreshConnections } from "../../../models/conversations/accounts/useChat-accounts";

interface VerificationSeams {
    readonly refresh: () => Promise<void>;
    readonly open: (url: string) => void;
    readonly shown: () => boolean;
}

// Google returns no callback to this window when its verification page is done. Once the reader has gone there, coming
// back is the signal to ask again; the account list, not the act of opening the page, decides whether Verify disappears.
export const useAccountVerification = (needsVerification: () => boolean, seams: Partial<VerificationSeams> = {}) => {
    const refresh = seams.refresh ?? (() => refreshConnections(true));
    const open = seams.open ?? ((url: string) => void window.open(url, `_blank`, `noopener,noreferrer`));
    const shown = seams.shown ?? (() => document.visibilityState === `visible`);
    const checking = ref(false);
    let opened = false;

    const recheck = (): void => {
        if (!opened || checking.value || !shown()) {
            return;
        }
        checking.value = true;
        const attempt = refresh();
        // allow(silent-catch): a failed read leaves Verify in place; the next return tries it again.
        void attempt.catch(() => undefined).finally(() => {
            checking.value = false;
        });
    };
    const openVerify = (url: string): void => {
        open(url);
        opened = true;
    };
    const onReturn = (): void => recheck();
    window.addEventListener(`focus`, onReturn);
    document.addEventListener(`visibilitychange`, onReturn);
    // Other blocked accounts keep the errand armed: each may be the one the reader verifies next.
    watch(needsVerification, (needed) => {
        if (!needed) {
            opened = false;
        }
    });
    onScopeDispose(() => {
        window.removeEventListener(`focus`, onReturn);
        document.removeEventListener(`visibilitychange`, onReturn);
    });

    return { openVerify, checking: readonly(checking) };
};
