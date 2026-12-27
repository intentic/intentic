import type { CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { t } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// THE ONE STEP LEFT FOR A PERSON once a thing is here, and the page it is done on. An app's own sign-in is in the app,
// which the row opens itself (CopyJobRow.vue).

const signInPath = ({ kind }: Pick<CopyJobItem, `kind`>): string =>
    kind === `ai-account` ? here(page.sandboxSettings(`models`)) : kind === `browser` ? here(page.browsers()) : here(page.capabilities());

const turnOnPath = ({ kind }: Pick<CopyJobItem, `kind`>): string =>
    kind === `automation`
        ? here(page.extension(`automations`))
        : kind === `extension`
          ? here(page.sandboxSettings(`extensions`))
          : here(page.capabilities());

const credentialPath = ({ kind }: Pick<CopyJobItem, `kind`>): string =>
    kind === `extension`
        ? here(page.sandboxSettings(`extensions`))
        : kind === `role`
          ? here(page.sandboxSettings(`roles`))
          : kind === `secret` || kind === `repo`
            ? here(page.sandboxSettings(`secrets`))
            : here(page.capabilities());

export const nextPath = (item: Pick<CopyJobItem, `kind` | `next`>): string | undefined => {
    switch (item.next?.kind) {
        case `sign-in`:
            return signInPath(item);
        case `rebuild`:
            return here(page.sandboxSettings(`environment`));
        case `turn-on`:
            return turnOnPath(item);
        case `add-credential`:
            return credentialPath(item);
        default:
            return undefined;
    }
};

export const nextLabel = (item: Pick<CopyJobItem, `next`>): string => {
    switch (item.next?.kind) {
        case `sign-in`:
            return t(`sandbox.copy.signIn`);
        case `rebuild`:
            return t(`sandbox.copy.rebuild`);
        case `turn-on`:
            return t(`sandbox.copy.turnOn`);
        default:
            return t(`sandbox.copy.addCredential`);
    }
};
