import { computed, onMounted, type Ref, ref } from "vue";
import { useRoute } from "vue-router";
import { useAuth } from "../../client/auth/useAuth";
import { toTop } from "../../lib/routes/links";
import { readSignInOptions } from "./signInOptions";

// THE WAYS IN BESIDE GOOGLE'S BUTTON on the desktop app's sign-in page (DesktopAuth.vue): Google's own page, and a code by
// email on /login. Both leave the page and come back to it to run the hand-off.

interface OtherWaysOptions {
    /** The reader is choosing another account than the one this browser is signed in with. */
    readonly picking: Readonly<Ref<boolean>>;
    /** Google's own page could not be opened. */
    readonly failed: (error: unknown) => void;
}

export const useOtherWays = ({ picking, failed }: OtherWaysOptions) => {
    const route = useRoute();
    const { signInWithGoogle } = useAuth();

    // The page's address once an account was picked elsewhere: the switch is answered, and asking again on the way back would
    // leave a reader whose Google button is broken with no way past it.
    const settledPath = (): string => {
        const [path = ``, search = ``] = route.fullPath.split(`?`, 2);
        const query = new URLSearchParams(search);
        query.delete(`switch`);
        return `${path}?${query.toString()}`;
    };

    // Offered where codes are mailed. For a switch the code is for another account beside this browser's own (`add`).
    const emailOffered = ref(false);
    const emailSignInLink = computed(() =>
        picking.value ? toTop(`login`, {}, { add: `1`, returnTo: settledPath() }) : toTop(`login`, {}, { returnTo: route.fullPath }),
    );
    onMounted(async () => {
        emailOffered.value = (await readSignInOptions()).email;
    });

    // Last resort: a full-page redirect works even where Google's in-page frame won't run. It comes back to this same page
    // with fresh tokens stored, so the platform's own check then succeeds.
    const useGooglesOwnPage = async (): Promise<void> => {
        try {
            await (picking.value ? signInWithGoogle(settledPath(), { chooseAccount: true }) : signInWithGoogle(route.fullPath));
        } catch (error) {
            failed(error);
        }
    };

    return { emailOffered, emailSignInLink, useGooglesOwnPage };
};
