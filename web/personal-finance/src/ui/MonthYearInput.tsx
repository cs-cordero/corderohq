import { useEffect, useId, useState } from "react";
import type { ControlSize } from "./Button";
import styles from "./control.module.css";
import Select from "./Select";

// A month and year input that reads and writes a "YYYY-MM" string. It uses two selects, because Firefox
// and Safari show `<input type="month">` as a plain text box.
//
// The user picks the two parts one at a time, so the component keeps the two parts in its own state. It
// sends a value only when both parts are set. Until then the parent gets "". Without the local state, a
// pick of only the month sends "", and the two selects go back to their placeholders.

const MONTH_LABELS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

// Return [year, month], or ["", ""] for a blank or bad value.
function parse(value: string): [string, string] {
    return value && /^\d{4}-\d{2}$/.test(value) ? (value.split("-") as [string, string]) : ["", ""];
}

interface MonthYearInputProps {
    value: string; // "YYYY-MM", or "" when the value is not set or not complete
    onChange: (value: string) => void;
    id?: string;
    minYear?: number;
    maxYear?: number;
    size?: ControlSize;
    changed?: boolean;
    invalid?: boolean;
}

export default function MonthYearInput({
    value,
    onChange,
    id,
    minYear,
    maxYear,
    size = "form",
    changed,
    invalid,
}: MonthYearInputProps) {
    const yearId = useId();
    const [initYear, initMonth] = parse(value);
    const [year, setYear] = useState(initYear);
    const [month, setMonth] = useState(initMonth);

    // Read the value of the parent again only when it truly changes, such as for a form reset. A part
    // selection sends "", and the parent sends that "" back. That must not clear the part selection.
    useEffect(() => {
        const emitted = year && month ? `${year}-${month}` : "";
        if (value !== emitted) {
            const [y, m] = parse(value);
            setYear(y);
            setMonth(m);
        }
    }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

    const currentYear = new Date().getFullYear();
    const lo = minYear ?? 1920;
    const hi = maxYear ?? currentYear + 60;
    const years: number[] = [];
    for (let y = hi; y >= lo; y--) years.push(y);

    const update = (y: string, m: string) => {
        setYear(y);
        setMonth(m);
        onChange(y && m ? `${y}-${m}` : "");
    };

    return (
        <span className={styles.monthYear}>
            <Select
                id={id}
                aria-label="Month"
                size={size}
                changed={changed}
                invalid={invalid}
                value={month}
                onChange={(e) => update(year, e.target.value)}
            >
                <option value="">Month</option>
                {MONTH_LABELS.map((label, i) => {
                    const mm = String(i + 1).padStart(2, "0");
                    return (
                        <option key={mm} value={mm}>
                            {label}
                        </option>
                    );
                })}
            </Select>
            {/* Its own id, so that it does not take the id of the field. The field label is for the month. */}
            <Select
                id={yearId}
                aria-label="Year"
                size={size}
                changed={changed}
                invalid={invalid}
                value={year}
                onChange={(e) => update(e.target.value, month)}
            >
                <option value="">Year</option>
                {years.map((y) => (
                    <option key={y} value={String(y)}>
                        {y}
                    </option>
                ))}
            </Select>
        </span>
    );
}
