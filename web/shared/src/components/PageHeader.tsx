import type { ReactNode } from "react";
import { Link } from "react-router";
import Icon from "../ui/Icon";
import styles from "./PageHeader.module.css";

interface PageHeaderProps {
    title: string;
    /** A tag next to the title, such as the `MonthStateTag`. */
    tag?: ReactNode;
    /** A link above the title back to the page before, such as Transactions on Import CSV. */
    back?: { to: string; label: string };
    /** A short muted line under the title, such as "Last recorded: Oct 2026". */
    note?: ReactNode;
    /** The controls at the right, such as the `MonthStepper`. */
    actions?: ReactNode;
}

/** The header of a page: the title on the left and the page controls on the right. */
export default function PageHeader({ title, tag, back, note, actions }: PageHeaderProps) {
    return (
        <header className={styles.header}>
            <div className={styles.titleColumn}>
                {back && (
                    <Link to={back.to} className={styles.back}>
                        <Icon name="back" size={14} />
                        {back.label}
                    </Link>
                )}
                <div className={styles.titleRow}>
                    <h1 className={styles.title}>{title}</h1>
                    {tag}
                </div>
                {note && <div className={styles.note}>{note}</div>}
            </div>
            {actions && <div className={styles.actions}>{actions}</div>}
        </header>
    );
}
