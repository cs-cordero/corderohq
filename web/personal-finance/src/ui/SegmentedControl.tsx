import type { ControlSize } from "./Button";
import styles from "./SegmentedControl.module.css";
import { cx } from "./cx";

export interface SegmentOption<T extends string> {
    value: T;
    label: string;
}

interface SegmentedControlProps<T extends string> {
    /** The name of the group for a screen reader, such as "Mode" or "Range". */
    label: string;
    options: readonly SegmentOption<T>[];
    value: T;
    onChange: (value: T) => void;
    /** "tiles" has a space between the buttons (Allocate / Arrange). "joined" has one border (12M / 3Y / All). */
    look?: "tiles" | "joined";
    size?: ControlSize;
    className?: string;
}

/** A row of buttons. One button is pressed at a time. */
export default function SegmentedControl<T extends string>({
    label,
    options,
    value,
    onChange,
    look = "tiles",
    size = "form",
    className,
}: SegmentedControlProps<T>) {
    // The tiles share the width in equal parts.
    const columns =
        look === "tiles" ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined;
    return (
        <div role="group" aria-label={label} className={cx(styles[look], className)} style={columns}>
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    aria-pressed={option.value === value}
                    onClick={() => onChange(option.value)}
                    className={cx(styles.segment, styles[size])}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}
