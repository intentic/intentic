import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { computed } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { useAccess } from "../../client/sandbox/access/useAccess";

/**
 * The person at this window, as the rules that say what reaches somebody read one (sandbox-contract
 * models/board/places.ts, endings.ts): the one reader every badge, sound and list is worked out for. Read as the owner
 * until the tier has loaded, as useTier reads it.
 */
export const boardReader = computed<Reader>(() => ({
    email: useAuth().user.value?.email,
    operates: tierAtLeast(useAccess().tier.value ?? `owner`, `maintainer`),
}));
