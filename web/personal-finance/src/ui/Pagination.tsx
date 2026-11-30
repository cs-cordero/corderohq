import typeStyles from "../styles/type.module.css";
import { cx } from "./cx";
import IconButton from "./IconButton";
import styles from "./Pagination.module.css";

interface PaginationProps {
    /** The page that shows, from 0. */
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (page: number) => void;
    /** The name of the list for a screen reader, such as "For review". */
    label: string;
}

/** The range that shows, such as "1–6 of 16", and the buttons for the previous and the next page. */
export default function Pagination({ page, pageSize, total, onPageChange, label }: PaginationProps) {
    const first = total === 0 ? 0 : page * pageSize + 1;
    const last = Math.min(total, (page + 1) * pageSize);
    return (
        <div className={styles.pagination}>
            <span className={cx(typeStyles.num, styles.range)}>
                {first}–{last} of {total}
            </span>
            <div className={styles.buttons}>
                <IconButton
                    icon="chevronLeft"
                    label={`Previous page of ${label}`}
                    disabled={page === 0}
                    onClick={() => onPageChange(page - 1)}
                />
                <IconButton
                    icon="chevronRight"
                    label={`Next page of ${label}`}
                    disabled={last >= total}
                    onClick={() => onPageChange(page + 1)}
                />
            </div>
        </div>
    );
}
