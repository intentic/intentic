import { t } from "@intentic/ui/i18n";
import { useRoute, useRouter } from "vue-router";
import { z } from "zod";

// WHAT GOOGLE'S OWN PAGE CAME BACK WITH INSTEAD OF A SIGN-IN (2026-12-24). The platform's sign-in library answers a cancel
// there, or an account it cannot take, by sending the browser to the page it was told to, with `?error=<code>` on it.
// Told no page, it sent the reader to an address of its own on the API's origin: a bare "404 Not Found", with the invite
// or the sandbox they were on the way to gone. So every press that leaves for Google names the page it was made on
// (useAuth.ts), and that page says what happened.

const ERROR_QUERY = `error`;
const ERROR_DETAIL_QUERY = `error_description`;
const Code = z.string().min(1);

/** The page the press is made on, as an address for a refusal to come back to, without what an earlier one left on it. */
export const googleErrorReturn = (href: string): string => {
    const page = new URL(href);
    page.searchParams.delete(ERROR_QUERY);
    page.searchParams.delete(ERROR_DETAIL_QUERY);
    return page.toString();
};

/** What a refusal's code says, in the reader's words; `email` is the account's own address, where one is signed in. */
export const googleReturnWords = (code: string, email?: string): string => {
    switch (code) {
        case `access_denied`: {
            return t(`auth.googleReturn.cancelled`);
        }
        // Linking: the platform keeps one address to one person, so the Google account has to be the same one.
        case `email_does_not_match`: {
            return email === undefined ? t(`auth.googleReturn.otherAddress`) : t(`auth.googleReturn.otherAddressThan`, { email });
        }
        case `account_already_linked_to_different_user`: {
            return t(`auth.googleReturn.linkedElsewhere`);
        }
        default: {
            return t(`auth.googleReturn.didntFinish`);
        }
    }
};

/**
 * What the page the reader came back to says, or undefined where nothing was refused. Read once, as the page opens, and
 * taken off the address, so a reload does not say it again. Only a page that sends readers to Google asks.
 */
export const useGoogleReturn = (email?: () => string | undefined): string | undefined => {
    const route = useRoute();
    const router = useRouter();
    const code = Code.safeParse(route.query[ERROR_QUERY]);
    if (!code.success) {
        return undefined;
    }
    const { [ERROR_QUERY]: _code, [ERROR_DETAIL_QUERY]: _detail, ...rest } = route.query;
    void router.replace({ query: rest, hash: route.hash });
    return googleReturnWords(code.data, email?.());
};
