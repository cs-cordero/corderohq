import type { ButtonHTMLAttributes } from "react";
import styles from "./IconButton.module.css";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";
import press from "./press.module.css";

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
    icon: IconName;
    /** The name of the action for a screen reader, such as "Remove deduction". It is also the hover text. */
    label: string;
    /** 36px in a table row, 44px in the page header. */
    size?: "row" | "page";
    look?: "line" | "bare" | "muted";
    iconSize?: number;
}

/** A square button with an icon and no text. */
export default function IconButton({
    icon,
    label,
    size = "row",
    look = "line",
    iconSize = 12,
    className,
    type = "button",
    title,
    ...rest
}: IconButtonProps) {
    return (
        <button
            {...rest}
            type={type}
            aria-label={label}
            title={title ?? label}
            className={cx(
                press.surface,
                look === "bare" && press.flat,
                styles.iconButton,
                styles[size],
                look !== "line" && styles[look],
                className,
            )}
        >
            <Icon name={icon} size={iconSize} />
        </button>
    );
}
