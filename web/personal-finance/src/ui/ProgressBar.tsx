import type { CSSProperties, ReactNode } from "react";
import styles from "./ProgressBar.module.css";
import { cx } from "./cx";

interface ProgressBarProps {
    /** The filled part, in percent. The bar keeps it between 0 and 100. */
    value: number;
    tone?: "accent" | "warn";
    /** "month" is the 4px month progress bar. "row" is the 2px bar in a table row. */
    look?: "month" | "row";
    /**
     * An optional text above the bar, such as "Spent 22% of budget". It is centered above the end of
     * the filled part, but it never goes past the left or the right edge of the bar.
     */
    label?: ReactNode;
    className?: string;
}

function clamp(percent: number): number {
    return Math.min(100, Math.max(0, percent));
}

/** A thin bar. A text gives the same value, so a screen reader skips the bar itself. */
export default function ProgressBar({ value, tone = "accent", look = "row", label, className }: ProgressBarProps) {
    const fill = clamp(value);
    const bar = (
        <div aria-hidden="true" className={cx(styles.track, styles[look], label === undefined && className)}>
            <div className={cx(styles.fill, tone === "warn" && styles.warn)} style={{ width: `${fill}%` }} />
        </div>
    );
    if (label === undefined) return bar;
    return (
        <div className={cx(styles.labelled, className)} style={{ "--fill": fill } as CSSProperties}>
            <div>
                <span className={styles.label}>{label}</span>
            </div>
            {bar}
        </div>
    );
}
