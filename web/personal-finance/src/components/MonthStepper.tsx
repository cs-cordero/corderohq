import { currentYearMonth, nextYearMonth, prevYearMonth } from "../format";
import Icon from "@corderohq/shared/ui/Icon";
import styles from "./MonthStepper.module.css";

interface MonthStepperProps {
    /** The month that shows, as YYYY-MM. */
    value: string;
    onChange: (month: string) => void;
    /** The first month that the user can go to. */
    min?: string;
    /** The last month that the user can go to. */
    max?: string;
}

/** Previous month, "This month", and next month. */
export default function MonthStepper({ value, onChange, min, max }: MonthStepperProps) {
    const go = (month: string) => {
        if (month !== value) onChange(month);
    };
    return (
        <div role="group" aria-label="Month" className={styles.stepper}>
            <button
                type="button"
                aria-label="Previous month"
                title="Previous month"
                disabled={min !== undefined && value <= min}
                onClick={() => go(prevYearMonth(value))}
                className={styles.arrow}
            >
                <Icon name="chevronLeft" />
            </button>
            <button type="button" onClick={() => go(currentYearMonth())} className={styles.today}>
                This month
            </button>
            <button
                type="button"
                aria-label="Next month"
                title="Next month"
                disabled={max !== undefined && value >= max}
                onClick={() => go(nextYearMonth(value))}
                className={styles.arrow}
            >
                <Icon name="chevronRight" />
            </button>
        </div>
    );
}
