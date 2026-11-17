import { parseCurrencyInput } from "../format";
import styles from "./control.module.css";
import { cx } from "./cx";
import TextInput, { type TextInputProps } from "./TextInput";

/** The state of a money input. `value` is in millionths of a dollar, or null when the text is blank or bad. */
export interface MoneyValue {
    raw: string;
    value: number | null;
    invalid: boolean;
}

/**
 * Read the text of a money input. A blank text is not invalid: the page decides if it needs a value. A
 * negative value is invalid unless `allowNegative` is true.
 */
export function readMoneyInput(raw: string, allowNegative = false): MoneyValue {
    if (raw.trim() === "") return { raw, value: null, invalid: false };
    const value = parseCurrencyInput(raw);
    if (value === null || (!allowNegative && value < 0)) return { raw, value: null, invalid: true };
    return { raw, value, invalid: false };
}

interface MoneyInputProps extends Omit<TextInputProps, "value" | "onChange" | "type" | "inputMode"> {
    raw: string;
    onChange: (value: MoneyValue) => void;
    allowNegative?: boolean;
}

/** A text input for an amount of money, with right-aligned figures. */
export default function MoneyInput({
    raw,
    onChange,
    allowNegative = false,
    invalid,
    className,
    ...rest
}: MoneyInputProps) {
    return (
        <TextInput
            {...rest}
            inputMode="decimal"
            autoComplete="off"
            value={raw}
            invalid={invalid || readMoneyInput(raw, allowNegative).invalid}
            onChange={(e) => onChange(readMoneyInput(e.target.value, allowNegative))}
            className={cx(styles.money, className)}
        />
    );
}
