import { LEGAL_CONTACT_EMAIL, type LegalDoc } from "./legal";

// The page Google Play's listing links to for account deletion. Play asks it to name the app, give the steps, and say what
// is deleted and what is kept; it must read without signing in. What it says is kept is the privacy policy's own
// "How long we keep things", said shorter.
export const deleteAccountDoc: LegalDoc = {
    title: "Delete your intentic account",
    intro: "You delete your account yourself, in the intentic app for Android or in a browser. It applies immediately.",
    sections: [
        {
            heading: "How to delete it",
            paragraphs: [],
            list: [
                "Sign in with the account you want to delete.",
                "Open Settings, then Data & privacy.",
                "Next to Delete account, press Delete, then confirm.",
            ],
        },
        {
            heading: "If you cannot sign in",
            paragraphs: [`Write to ${LEGAL_CONTACT_EMAIL} from the account's email address. We answer within 30 days.`],
        },
        {
            heading: "What is deleted",
            paragraphs: [],
            list: [
                "Your account: name, email address, avatar and sign-ins.",
                "Your sandbox records, the problems they reported, and the access you gave other people.",
                "Sandboxes we host for you, with everything on their disks. Our infrastructure provider's automatic snapshots of a disk expire within five days.",
                "Your hosted plan, which is cancelled, and your customer record at Stripe.",
            ],
        },
        {
            heading: "What is kept, and for how long",
            paragraphs: [],
            list: [
                "Payment records: as long as tax law requires, currently five years from the end of the accounting year.",
                "A keyed hash of your email address and Google account, against abuse of the free hosted plan: until the end of the month, or 12 months if a hosted sandbox was suspended.",
                `Product analytics, where you allowed them: until PostHog's retention ends. Write to ${LEGAL_CONTACT_EMAIL} and we delete them sooner.`,
                "Messages you reported to us from the Android app: at most 12 months.",
                "A sandbox on your own computer stays there until you remove it.",
            ],
        },
        {
            heading: "What can hold it back",
            paragraphs: [
                "While an organisation holds a sandbox your account owns, one of its admins must release it first. While you are the only admin of an organisation other people belong to, make one of them an admin first.",
            ],
        },
    ],
};
