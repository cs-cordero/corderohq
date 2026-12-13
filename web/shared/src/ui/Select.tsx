import type { SelectHTMLAttributes } from "react";
import type { ControlSize } from "./Button";
import styles from "./control.module.css";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import Icon from "./Icon";

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
    size?: ControlSize;
    changed?: boolean;
    invalid?: boolean;
    /** A class for the outer element, for example to set a width. */
    className?: string;
}

export default function Select({
    size = "form",
    changed = false,
    invalid,
    className,
    id,
    children,
    ...rest
}: SelectProps) {
    const field = useFieldControl(id, invalid);
    return (
        <span className={cx(styles.selectWrap, className)}>
            <select
                {...rest}
                {...field}
                className={cx(styles.control, styles.select, styles[size], changed && styles.changed)}
            >
                {children}
            </select>
            <Icon name="chevronDown" size={12} className={styles.chevron} />
        </span>
    );
}
