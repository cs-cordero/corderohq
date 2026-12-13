import { useEffect, useId, useRef, useState } from "react";
import { currentYearMonth, formatMonthName, formatMonthShort } from "../format";
import type { ControlSize } from "@corderohq/shared/ui/Button";
import Button from "@corderohq/shared/ui/Button";
import control from "@corderohq/shared/ui/control.module.css";
import { cx } from "@corderohq/shared/ui/cx";
import { useFieldControl } from "@corderohq/shared/ui/Field";
import Icon from "@corderohq/shared/ui/Icon";
import IconButton from "@corderohq/shared/ui/IconButton";
import styles from "./MonthPicker.module.css";
import { clampMonth, inRange, monthOf, stepMonth, yearInRange, yearOf } from "./monthMath";

const _MONTH_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

interface MonthPickerProps {
    /** The month as "YYYY-MM", or "" for no month. */
    value: string;
    onChange: (value: string) => void;
    /** The first month that the user can choose, as "YYYY-MM". */
    min?: string;
    /** The last month that the user can choose, as "YYYY-MM". */
    max?: string;
    /** True to show a Clear button, so that the user can go back to no month. */
    allowBlank?: boolean;
    /** The text of the button when there is no month. */
    placeholder?: string;
    /** The side where the panel lines up with the button. Use "right" near the right edge of the page. */
    align?: "left" | "right";
    size?: ControlSize;
    /** The value differs from the saved value. The button then has an accent border. */
    changed?: boolean;
    /** The value has a problem. The button then has a warn border. */
    invalid?: boolean;
    id?: string;
    disabled?: boolean;
    className?: string;
    "aria-label"?: string;
}

/**
 * A button that shows a month, such as "Nov 2026". It opens a panel with the year and a grid of the 12
 * months. The arrow keys move between the months, Page Up and Page Down change the year, Enter chooses,
 * and Escape closes the panel.
 */
export default function MonthPicker({
    value,
    onChange,
    min,
    max,
    allowBlank = false,
    placeholder = "Choose a month",
    align = "left",
    size = "form",
    changed = false,
    invalid,
    id,
    disabled,
    className,
    "aria-label": ariaLabel,
}: MonthPickerProps) {
    const field = useFieldControl(id, invalid);
    const panelId = useId();
    const rootRef = useRef<HTMLSpanElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    // The month that has the focus in the grid. Its year is the year that the panel shows.
    const [active, setActive] = useState(() => clampMonth(value || currentYearMonth(), min, max));
    const year = yearOf(active);
    const today = currentYearMonth();

    const openPanel = () => {
        setActive(clampMonth(value || today, min, max));
        setOpen(true);
    };

    const close = (focusTrigger: boolean) => {
        setOpen(false);
        if (focusTrigger) triggerRef.current?.focus();
    };

    const choose = (month: string) => {
        onChange(month);
        close(true);
    };

    // Put the focus on the active month when the panel opens, and when the active month changes.
    useEffect(() => {
        if (!open) return;
        gridRef.current?.querySelector<HTMLButtonElement>(`[data-month="${active}"]`)?.focus();
    }, [open, active]);

    // Close the panel on a click outside it.
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (e: PointerEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown);
        return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [open]);

    // Change the year and keep the same month, inside the range.
    const changeYear = (step: number) => {
        setActive(clampMonth(monthOf(year + step, Number(active.slice(5, 7))), min, max));
    };

    return (
        <span
            ref={rootRef}
            className={cx(styles.picker, className)}
            onKeyDown={(e) => {
                if (e.key === "Escape" && open) {
                    e.stopPropagation();
                    close(true);
                }
            }}
            onBlur={(e) => {
                // Close the panel when Tab moves the focus out of the picker. Safari does not give the focus
                // to a button on a click, so a blur with no new target is not a reason to close.
                const next = e.relatedTarget as Node | null;
                if (open && next !== null && !e.currentTarget.contains(next)) setOpen(false);
            }}
        >
            <button
                {...field}
                ref={triggerRef}
                type="button"
                disabled={disabled}
                aria-label={ariaLabel}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                className={cx(control.control, control[size], changed && control.changed, styles.trigger)}
                onClick={() => (open ? close(false) : openPanel())}
            >
                <span className={value ? undefined : styles.placeholder}>
                    {value ? formatMonthShort(value) : placeholder}
                </span>
                <Icon name="chevronDown" size={12} />
            </button>
            {open && (
                <div id={panelId} role="dialog" aria-label="Choose a month" className={cx(styles.panel, styles[align])}>
                    <div className={styles.yearRow}>
                        <IconButton
                            icon="chevronLeft"
                            label="Previous year"
                            look="bare"
                            disabled={!yearInRange(year - 1, min, max)}
                            onClick={() => changeYear(-1)}
                        />
                        <span className={styles.year} aria-live="polite">
                            {year}
                        </span>
                        <IconButton
                            icon="chevronRight"
                            label="Next year"
                            look="bare"
                            disabled={!yearInRange(year + 1, min, max)}
                            onClick={() => changeYear(1)}
                        />
                    </div>
                    <div
                        ref={gridRef}
                        role="group"
                        aria-label={String(year)}
                        className={styles.grid}
                        onKeyDown={(e) => {
                            const next = stepMonth(active, e.key, min, max);
                            if (next === null) return;
                            e.preventDefault();
                            setActive(next);
                        }}
                    >
                        {_MONTH_NUMBERS.map((n) => {
                            const month = monthOf(year, n);
                            return (
                                <button
                                    key={month}
                                    type="button"
                                    data-month={month}
                                    tabIndex={month === active ? 0 : -1}
                                    disabled={!inRange(month, min, max)}
                                    aria-label={`${formatMonthName(month)} ${year}`}
                                    aria-current={month === value ? "true" : undefined}
                                    className={cx(
                                        styles.month,
                                        month === value && styles.chosen,
                                        month === today && styles.today,
                                    )}
                                    onClick={() => choose(month)}
                                >
                                    {formatMonthShort(month).slice(0, 3)}
                                </button>
                            );
                        })}
                    </div>
                    {allowBlank && value !== "" && (
                        <div className={styles.footer}>
                            <Button variant="quiet" size="row" onClick={() => choose("")}>
                                Clear
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </span>
    );
}
