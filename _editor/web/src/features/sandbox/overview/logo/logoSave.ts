import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { ref } from "vue";

/** A logo dialog's Save: one write at a time, the dialog closed once it lands, and its refusal said in the dialog. */
export const useLogoSave = (write: (image: string) => Promise<void>, image: () => string, close: () => void) => {
    const saving = ref(false);
    const error = ref<string>();
    const save = async (): Promise<void> => {
        if (saving.value) {
            return;
        }
        saving.value = true;
        error.value = undefined;
        try {
            await write(image());
            close();
        } catch (cause) {
            error.value = messageOr(cause, t(`sandbox.sandboxOverview.couldntSaveLogo`));
        } finally {
            saving.value = false;
        }
    };
    return { saving, error, save };
};
