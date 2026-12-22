import type { Services } from "../../../composition.js";
import { contactNeedOf } from "./contact-need.js";
import { contactPairNeedOf } from "./contact-pair-need.js";

/** Both ways another sandbox is asked for as a contact: by its address or its waiting request, and one of the owner's own. */
export const contactNeedsOf = (whole: () => Services) => ({ contact: contactNeedOf(whole), "contact-pair": contactPairNeedOf(whole) });
