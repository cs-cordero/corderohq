import type { InputHTMLAttributes } from "react";
import type { ControlSize } from "./Button";
import styles from "./control.module.css";
import { cx } from "./cx";
import { useFieldControl } from "./Field";

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
    size?: ControlSize;
    /** The value differs from the saved value. The input then has an accent border. */
    changed?: boolean;
    /** The value has a problem. The input then has a warn border. */
    invalid?: boolean;
}

export default function TextInput({
    size = "form",
    changed = false,
    invalid,
    className,
    id,
    type = "text",
    ...rest
}: TextInputProps) {
    const field = useFieldControl(id, invalid);
    return (
        <input
            {...rest}
            {...field}
            type={type}
            className={cx(styles.control, styles[size], changed && styles.changed, className)}
        />
    );
}
