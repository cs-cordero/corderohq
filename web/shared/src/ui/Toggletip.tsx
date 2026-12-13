import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./Toggletip.module.css";
import { cx } from "./cx";

interface ToggletipProps {
    /** The name of the button for a screen reader, such as "About Invested". */
    label: string;
    /** The help text. The hover text of the button is the same text. */
    tip: string;
    /** The side where the bubble lines up with the button. Use "right" near the right edge of a table. */
    align?: "left" | "right";
    className?: string;
    /** The visible button, such as an icon. */
    children: ReactNode;
}

/**
 * A small help text that opens on a click or a tap, and shows as a hover text. It closes on Escape, on a
 * second click, or on a click outside it.
 */
export default function Toggletip({ label, tip, align = "left", className, children }: ToggletipProps) {
    const ref = useRef<HTMLDetailsElement>(null);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (ref.current && !ref.current.contains(event.target as Node)) ref.current.open = false;
        };
        document.addEventListener("pointerdown", onPointerDown);
        return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [open]);

    return (
        <details
            ref={ref}
            className={cx(styles.tip, className)}
            onToggle={(e) => setOpen(e.currentTarget.open)}
            onKeyDown={(e) => {
                if (e.key === "Escape" && ref.current?.open) {
                    e.stopPropagation();
                    ref.current.open = false;
                    ref.current.querySelector("summary")?.focus();
                }
            }}
        >
            <summary aria-label={label} title={tip} className={styles.summary}>
                {children}
            </summary>
            <span role="note" className={cx(styles.bubble, styles[align])}>
                {tip}
            </span>
        </details>
    );
}

/** The small "i" mark of a help text, as next to "Invested". */
export function InfoMark() {
    return (
        <span aria-hidden="true" className={styles.info}>
            i
        </span>
    );
}
