import type { ReactNode } from "react";
import Button from "../ui/Button";
import { cx } from "../ui/cx";
import Icon from "../ui/Icon";
import IconButton from "../ui/IconButton";
import styles from "./SaveBar.module.css";

interface SaveBarProps {
    /** The number of pending changes. */
    count: number;
    /** True while an edit is open with no change yet. The bar then shows "Editing". */
    editing?: boolean;
    /** One status line, such as "2 rows need an explanation", or the error of the last save. */
    status?: ReactNode;
    statusTone?: "normal" | "error";
    /** "Save", "Save changes", or "Save {month}". */
    saveLabel?: string;
    onSave: () => void;
    onDiscard: () => void;
    saving?: boolean;
    /** True when a problem stops the save, such as a missing explanation. */
    saveDisabled?: boolean;
    /** The message after a save, from `useSavedFlash`. */
    savedMessage?: string | null;
    onDismissSaved?: () => void;
    className?: string;
}

/** The dark bar at the bottom of a page with pending changes: the count, Discard, and Save. */
export default function SaveBar({
    count,
    editing = false,
    status,
    statusTone = "normal",
    saveLabel = "Save changes",
    onSave,
    onDiscard,
    saving = false,
    saveDisabled = false,
    savedMessage,
    onDismissSaved,
    className,
}: SaveBarProps) {
    if (count === 0 && !editing && !savedMessage) return null;

    return (
        <section aria-label="Save changes" className={cx(styles.bar, className)}>
            {count > 0 || editing ? (
                <>
                    <div className={styles.summary} role="status">
                        <span className={styles.count}>
                            {count > 0 ? `${count} ${count === 1 ? "change" : "changes"} unsaved` : "Editing"}
                        </span>
                        {status && (
                            <span className={cx(styles.status, statusTone === "error" && styles.error)}>
                                {statusTone === "error" && <Icon name="warning" size={12} />}
                                {status}
                            </span>
                        )}
                    </div>
                    <div className={styles.buttons}>
                        <button type="button" onClick={onDiscard} disabled={saving} className={styles.discard}>
                            Discard
                        </button>
                        <Button
                            variant="save"
                            icon="check"
                            onClick={onSave}
                            disabled={saveDisabled}
                            busy={saving}
                            busyLabel="Saving…"
                        >
                            {saveLabel}
                        </Button>
                    </div>
                </>
            ) : (
                <>
                    <div className={styles.saved} role="status">
                        <Icon name="check" className={styles.savedIcon} />
                        <span>{savedMessage}</span>
                    </div>
                    {onDismissSaved && (
                        <IconButton
                            icon="close"
                            label="Dismiss"
                            look="bare"
                            size="page"
                            iconSize={14}
                            onClick={onDismissSaved}
                        />
                    )}
                </>
            )}
        </section>
    );
}
