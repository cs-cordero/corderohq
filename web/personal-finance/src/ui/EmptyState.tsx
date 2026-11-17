import type { ReactNode } from "react";
import styles from "./EmptyState.module.css";

interface EmptyStateProps {
    title: string;
    /** One line of text. */
    text: ReactNode;
    /** One or two buttons or links. */
    actions?: ReactNode;
}

/** The block that a page shows when it has no data. */
export default function EmptyState({ title, text, actions }: EmptyStateProps) {
    return (
        <section className={styles.empty}>
            <h2 className={styles.title}>{title}</h2>
            <div className={styles.text}>{text}</div>
            {actions && <div className={styles.actions}>{actions}</div>}
        </section>
    );
}
