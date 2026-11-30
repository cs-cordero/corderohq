import type { ComponentProps, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import styles from "./Button.module.css";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";
import press from "./press.module.css";

export type ButtonVariant = "primary" | "strong" | "secondary" | "quiet" | "warn" | "save";

/** The height of a control: 36px in a table row, 40px in a form or a filter bar, 44px in the page header. */
export type ControlSize = "row" | "form" | "page";

interface LookProps {
    variant?: ButtonVariant;
    size?: ControlSize;
    /** An icon before the text. */
    icon?: IconName;
}

function lookClass({ variant = "secondary", size }: LookProps, className?: string): string {
    // The primary and the save buttons are 44px high, unless the caller gives a size.
    const height = size ?? (variant === "primary" || variant === "save" || variant === "strong" ? "page" : "form");
    return cx(press.surface, styles.button, styles[variant], styles[height], className);
}

// `ComponentProps<"button">` also has `ref`, which React 19 passes as a normal prop.
interface ButtonProps extends LookProps, ComponentProps<"button"> {
    /** True while the request of this button runs. The button is then disabled and shows `busyLabel`. */
    busy?: boolean;
    /** A short text, such as "Saving…". */
    busyLabel?: string;
    children: ReactNode;
}

export default function Button({
    variant,
    size,
    icon,
    busy = false,
    busyLabel,
    disabled,
    className,
    type = "button",
    children,
    ...rest
}: ButtonProps) {
    return (
        <button
            {...rest}
            type={type}
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            className={lookClass({ variant, size }, className)}
        >
            {icon && <Icon name={icon} size={14} />}
            {busy && busyLabel ? busyLabel : children}
        </button>
    );
}

interface LinkButtonProps extends LookProps, Omit<LinkProps, "className"> {
    className?: string;
}

/** A link that looks like a button, such as "Record November" or an empty state action. */
export function LinkButton({ variant, size, icon, className, children, ...rest }: LinkButtonProps) {
    return (
        <Link {...rest} className={lookClass({ variant, size }, className)}>
            {icon && <Icon name={icon} size={14} />}
            {children}
        </Link>
    );
}
