import type { ReactNode } from "react";
import Button from "../ui/Button";
import { cx } from "../ui/cx";
import Icon from "../ui/Icon";
import IconButton from "../ui/IconButton";
import styles from "./SaveBar.module.css";

interface SaveBarProps {
    /** The number of pending changes. */
    count: number;
    /** A text in place of the count, such as "12 rows to import". With it, the bar always shows. */
    summary?: string;
    /** The name of the bar for a screen reader. */
    label?: string;
    /** True while an edit is open with no change yet. The bar then shows "Editing". */
    editing?: boolean;
    /** One status line, such as "2 rows need an explanation", or the error of the last save. */
    status?: ReactNode;
    statusTone?: "normal" | "error";
    /** "Save", "Save changes", or "Save {month}". */
    saveLabel?: string;
    /** The text of the Save button while the save runs. */
    savingLabel?: string;
    onSave: () => void;
    onDiscard: () => void;
    /** "Discard", or a text such as "Cancel import". */
    discardLabel?: string;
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
    summary,
    label = "Save changes",
    editing = false,
    status,
    statusTone = "normal",
    saveLabel = "Save changes",
    savingLabel = "Saving…",
    onSave,
    onDiscard,
    discardLabel = "Discard",
    saving = false,
    saveDisabled = false,
    savedMessage,
    onDismissSaved,
    className,
}: SaveBarProps) {
    const open = count > 0 || editing || summary !== undefined;
    if (!open && !savedMessage) return null;

    const countText = count > 0 ? `${count} ${count === 1 ? "change" : "changes"} unsaved` : "Editing";
    return (
        <section aria-label={label} className={cx(styles.bar, className)}>
            {open ? (
                <>
                    <div className={styles.summary} role="status">
                        <span className={styles.count}>{summary ?? countText}</span>
                        {status && (
                            <span className={cx(styles.status, statusTone === "error" && styles.error)}>
                                {statusTone === "error" && <Icon name="warning" size={12} />}
                                {status}
                            </span>
                        )}
                    </div>
                    <div className={styles.buttons}>
                        <button type="button" onClick={onDiscard} disabled={saving} className={styles.discard}>
                            {discardLabel}
                        </button>
                        <Button
                            variant="save"
                            icon="check"
                            onClick={onSave}
                            disabled={saveDisabled}
                            busy={saving}
                            busyLabel={savingLabel}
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
