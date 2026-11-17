import styles from "./ProgressBar.module.css";
import { cx } from "./cx";

interface ProgressBarProps {
    /** The filled part, in percent. The bar keeps it between 0 and 100. */
    value: number;
    /** An optional mark across the bar, in percent, such as the part of the month that is gone. */
    marker?: number;
    tone?: "accent" | "warn";
    /** "month" is the 4px month progress bar. "row" is the 2px bar in a table row. */
    look?: "month" | "row";
    className?: string;
}

function clamp(percent: number): number {
    return Math.min(100, Math.max(0, percent));
}

/** A thin bar. A text next to it gives the same value, so a screen reader skips the bar. */
export default function ProgressBar({ value, marker, tone = "accent", look = "row", className }: ProgressBarProps) {
    return (
        <div aria-hidden="true" className={cx(styles.track, styles[look], className)}>
            <div className={cx(styles.fill, tone === "warn" && styles.warn)} style={{ width: `${clamp(value)}%` }} />
            {marker !== undefined && <div className={styles.marker} style={{ left: `${clamp(marker)}%` }} />}
        </div>
    );
}
