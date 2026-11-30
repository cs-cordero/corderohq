import { useEffect, useId, useRef } from "react";
import Button from "../ui/Button";
import styles from "./LeaveDialog.module.css";

interface LeaveDialogProps {
    open: boolean;
    onStay: () => void;
    onLeave: () => void;
}

/**
 * The question before a page with unsaved work goes away. It uses a modal `<dialog>`: the browser keeps
 * the focus inside it, and Escape is the same as "Stay on this page". `useLeaveGuard` gives the props.
 */
export default function LeaveDialog({ open, onStay, onLeave }: LeaveDialogProps) {
    const ref = useRef<HTMLDialogElement>(null);
    const stayRef = useRef<HTMLButtonElement>(null);
    const titleId = useId();
    const textId = useId();

    useEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        if (open && !dialog.open) {
            dialog.showModal();
            stayRef.current?.focus();
        } else if (!open && dialog.open) {
            dialog.close();
        }
    }, [open]);

    return (
        <dialog
            ref={ref}
            role="alertdialog"
            aria-labelledby={titleId}
            aria-describedby={textId}
            className={styles.dialog}
            onCancel={(e) => {
                e.preventDefault();
                onStay();
            }}
        >
            <h2 id={titleId} className={styles.title}>
                Leave without saving?
            </h2>
            <p id={textId} className={styles.text}>
                You have unsaved changes on this page. If you leave now, they’ll be lost.
            </p>
            <div className={styles.buttons}>
                <Button variant="warn" size="page" onClick={onLeave}>
                    Leave and discard
                </Button>
                <Button ref={stayRef} variant="strong" onClick={onStay}>
                    Stay on this page
                </Button>
            </div>
        </dialog>
    );
}
