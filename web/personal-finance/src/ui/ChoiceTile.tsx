import type { ReactNode } from "react";
import styles from "./ChoiceTile.module.css";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";

interface ChoiceTileProps {
    type: "radio" | "checkbox";
    /** The name of the radio group. */
    name?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
    /** An icon at the right end of the tile, such as the pin of "This month only". */
    icon?: IconName;
    className?: string;
    children: ReactNode;
}

/** A bordered label with a square mark. One tile is one radio button or one check box. */
export default function ChoiceTile({
    type,
    name,
    checked,
    onChange,
    disabled,
    icon,
    className,
    children,
}: ChoiceTileProps) {
    return (
        <label className={cx(styles.tile, checked && styles.checked, disabled && styles.disabled, className)}>
            <input
                type={type}
                name={name}
                checked={checked}
                disabled={disabled}
                onChange={(e) => onChange(e.target.checked)}
                className={styles.mark}
            />
            <span className={styles.text}>{children}</span>
            {icon && <Icon name={icon} size={12} className={styles.icon} />}
        </label>
    );
}
