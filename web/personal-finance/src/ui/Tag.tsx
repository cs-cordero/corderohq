import type { ReactNode } from "react";
import typeStyles from "../styles/type.module.css";
import styles from "./Tag.module.css";
import { cx } from "./cx";

interface TagProps {
    tone?: "neutral" | "accent" | "warn";
    /** "page" is the tag next to the page title. "small" is a tag in a row, such as "Unsaved". */
    size?: "page" | "small";
    /** A soft background, as on the "Locked" tag. */
    filled?: boolean;
    className?: string;
    children: ReactNode;
}

/** A short state text in a thin border, such as "Current", "New", or "Inactive". */
export default function Tag({ tone = "neutral", size = "small", filled = false, className, children }: TagProps) {
    return (
        <span
            className={cx(typeStyles.label, styles.tag, styles[tone], styles[size], filled && styles.filled, className)}
        >
            {children}
        </span>
    );
}
