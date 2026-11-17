import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import Button from "./Button";
import Field from "./Field";
import styles from "./InlineConfirm.module.css";
import TextInput from "./TextInput";

interface InlineConfirmProps {
    /** The name of the dialog for a screen reader, such as "Delete group Fixed expenses". */
    label: string;
    /** The question or the effect of the action. */
    text: ReactNode;
    /** The text of the action button, such as "Delete group". */
    actionLabel: string;
    /** True to ask for an explanation. The action stays disabled until the explanation has text. */
    explanation?: boolean;
    onConfirm: (explanation: string) => void;
    onCancel: () => void;
    busy?: boolean;
    busyLabel?: string;
}

/**
 * A question in a row of the page, with Cancel and one action. It replaces `window.confirm` and
 * `window.prompt`. It gets the focus when it opens, and Escape cancels it.
 */
export default function InlineConfirm({
    label,
    text,
    actionLabel,
    explanation = false,
    onConfirm,
    onCancel,
    busy = false,
    busyLabel,
}: InlineConfirmProps) {
    const textId = useId();
    const ref = useRef<HTMLDivElement>(null);
    const [why, setWhy] = useState("");

    useEffect(() => {
        ref.current?.querySelector<HTMLElement>("input, button")?.focus();
    }, []);

    const missing = explanation && why.trim() === "";

    return (
        <div
            ref={ref}
            role="alertdialog"
            aria-label={label}
            aria-describedby={textId}
            className={styles.confirm}
            onKeyDown={(e) => {
                if (e.key === "Escape" && !busy) {
                    e.stopPropagation();
                    onCancel();
                }
            }}
        >
            <div id={textId} className={styles.text}>
                {text}
            </div>
            {explanation && (
                <Field label="Explanation" className={styles.why}>
                    <TextInput
                        size="row"
                        placeholder="Required"
                        value={why}
                        onChange={(e) => setWhy(e.target.value)}
                    />
                </Field>
            )}
            <div className={styles.actions}>
                <Button size="row" onClick={onCancel} disabled={busy}>
                    Cancel
                </Button>
                <Button
                    variant="warn"
                    size="row"
                    onClick={() => onConfirm(why.trim())}
                    disabled={missing}
                    busy={busy}
                    busyLabel={busyLabel}
                >
                    {actionLabel}
                </Button>
            </div>
        </div>
    );
}
