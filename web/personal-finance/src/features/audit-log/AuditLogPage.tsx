import { useState } from "react";
import { fetchAllCategories, fetchAllIncomeSources, fetchAuditLog } from "../../api";
import PageHeader from "@corderohq/shared/components/PageHeader";
import { formatMonthShort } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { AuditEntry, Category, IncomeSource } from "../../types";
import { cx } from "@corderohq/shared/ui/cx";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import { changesText, DEFAULT_LIMIT, incomeLabelOf, MAX_LIMIT, parseLimit, userLabel } from "./auditLog.logic";
import styles from "./AuditLog.module.css";

async function loadLog(limit: number) {
    const [entries, categories, sources] = await Promise.all([
        fetchAuditLog(limit),
        fetchAllCategories(),
        fetchAllIncomeSources(),
    ]);
    return { entries, categories, sources };
}

/**
 * What an entry changed: a category, or an income. A category that a hard delete removed shows the name
 * that the entry keeps. An income can be removed later, so the entry keeps the label of the income.
 */
function Subject({
    entry,
    categories,
    sources,
}: {
    entry: AuditEntry;
    categories: readonly Category[];
    sources: readonly IncomeSource[];
}) {
    if (entry.categoryId === undefined) {
        const source = sources.find((s) => s.incomeSourceId === entry.incomeSourceId);
        const label = incomeLabelOf(entry);
        const kind = entry.plannedIncomeId?.startsWith("ONE#") ? "One-time income" : "Income";
        const parts = [source?.label, label].filter((part): part is string => typeof part === "string");
        return (
            <span title={entry.plannedIncomeId}>
                {kind}
                {parts.length > 0 ? `: ${parts.join(" — ")}` : ""}
            </span>
        );
    }
    const category = categories.find((c) => c.categoryId === entry.categoryId);
    if (category) return <span>{category.name}</span>;
    const name = entry.changes.name;
    return (
        <span title={entry.categoryId} className={styles.deleted}>
            {typeof name === "string" ? `Deleted: ${name}` : "Deleted category"}
        </span>
    );
}

/** The newest entries of the audit log: each budget change and each income change, with its explanation. */
export default function AuditLogPage() {
    const [limit, setLimit] = useState(DEFAULT_LIMIT);
    const [limitText, setLimitText] = useState(String(DEFAULT_LIMIT));
    const { data, error, reload } = useAsyncData(limit, () => loadLog(limit));

    const applyLimit = () => {
        const parsed = parseLimit(limitText);
        if (parsed === null) {
            setLimitText(String(limit));
            return;
        }
        setLimitText(String(parsed));
        setLimit(parsed);
    };

    return (
        <div className={styles.page}>
            <PageHeader
                title="Audit log"
                actions={
                    <Field label={`Show the last (at most ${MAX_LIMIT})`} className={styles.limitField}>
                        <TextInput
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_LIMIT}
                            value={limitText}
                            onChange={(e) => setLimitText(e.target.value)}
                            onBlur={applyLimit}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") applyLimit();
                            }}
                        />
                    </Field>
                }
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.muted}>Loading…</p>}

            {data !== null && data.entries.length === 0 && <p className={styles.muted}>No audit entries yet.</p>}
            {data !== null && data.entries.length > 0 && (
                <div className={table.scroll}>
                    <table className={cx(table.table, table.stack, styles.table)}>
                        <thead>
                            <tr>
                                <th scope="col" className={table.head}>
                                    When
                                </th>
                                <th scope="col" className={table.head}>
                                    Action
                                </th>
                                <th scope="col" className={table.head}>
                                    Month
                                </th>
                                <th scope="col" className={table.head}>
                                    Category or income
                                </th>
                                <th scope="col" className={table.head}>
                                    Changes
                                </th>
                                <th scope="col" className={table.head}>
                                    Explanation
                                </th>
                                <th scope="col" className={table.head}>
                                    User
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.entries.map((entry) => (
                                <tr
                                    key={entry.sortId}
                                    className={cx(table.row, styles.entry, entry.override && styles.overrideRow)}
                                >
                                    <td className={cx(typeStyles.num, styles.when, styles.cWhen)}>
                                        {new Date(entry.changedAt).toLocaleString()}
                                    </td>
                                    <td className={styles.cAction}>
                                        <span className={styles.tags}>
                                            <Tag tone={entry.action === "CATEGORY_HARD_DELETE" ? "warn" : "neutral"}>
                                                {entry.action}
                                            </Tag>
                                            {entry.override && (
                                                <Tag tone="warn" filled>
                                                    Override
                                                </Tag>
                                            )}
                                        </span>
                                    </td>
                                    <td className={cx(styles.month, styles.cWide)} data-label="Month">
                                        {entry.effectiveYearMonth ? formatMonthShort(entry.effectiveYearMonth) : "—"}
                                    </td>
                                    <td className={styles.cWide} data-label="Subject">
                                        <Subject entry={entry} categories={data.categories} sources={data.sources} />
                                    </td>
                                    <td className={cx(styles.changes, styles.cWide)} data-label="Changes">
                                        {changesText(entry)}
                                    </td>
                                    <td className={styles.cWide} data-label="Explanation">
                                        {entry.explanation}
                                    </td>
                                    <td
                                        className={styles.cWide}
                                        data-label="User"
                                        title={`sub: ${entry.user.sub}\nusername: ${entry.user.username}`}
                                    >
                                        {userLabel(entry.user)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
