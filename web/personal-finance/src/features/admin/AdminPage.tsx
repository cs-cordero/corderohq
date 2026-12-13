import { useState } from "react";
import { useAdmin } from "../../admin";
import { fetchAllCategories, fetchCategoryDeletionPreview, hardDeleteCategory } from "../../api";
import PageHeader from "@corderohq/shared/components/PageHeader";
import { formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import Button from "@corderohq/shared/ui/Button";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import Select from "@corderohq/shared/ui/Select";
import TextInput from "@corderohq/shared/ui/TextInput";
import styles from "./Admin.module.css";

function plural(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
}

/** The admin tools. Only a member of the admin group sees them. */
export default function AdminPage() {
    const { isAdminUser } = useAdmin();
    return (
        <div className={styles.page}>
            <PageHeader title="Admin" />
            {isAdminUser ? (
                <HardDeleteCategory />
            ) : (
                <EmptyState title="Admin only" text="Only an admin can open this page." />
            )}
        </div>
    );
}

/** Delete a category and every Budget row and transaction that names it, for ever. */
function HardDeleteCategory() {
    const categories = useAsyncData("admin-categories", fetchAllCategories);
    const [selectedId, setSelectedId] = useState("");
    const preview = useAsyncData(`preview-${selectedId}`, () =>
        selectedId === "" ? Promise.resolve(null) : fetchCategoryDeletionPreview(selectedId),
    );
    const [confirmName, setConfirmName] = useState("");
    const [explanation, setExplanation] = useState("");
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<unknown>(null);
    const [done, setDone] = useState<string | null>(null);

    // A new selection clears the fields, so that the user cannot send the values of an earlier selection.
    const select = (categoryId: string) => {
        setSelectedId(categoryId);
        setConfirmName("");
        setExplanation("");
        setConfirming(false);
        setActionError(null);
        setDone(null);
    };

    const data = preview.data;
    const nameMatches = data !== null && confirmName === data.category.name;
    const ready = nameMatches && explanation.trim() !== "";

    const remove = async () => {
        if (!data) return;
        setBusy(true);
        setActionError(null);
        try {
            const result = await hardDeleteCategory(data.category.categoryId, {
                confirm: true,
                confirmName,
                explanation: explanation.trim(),
            });
            select("");
            setDone(
                `Deleted ${result.name}: ${plural(result.budgetRowsDeleted, "budget row", "budget rows")}, ` +
                    `${plural(result.transactionsDeleted, "transaction", "transactions")}.`,
            );
            await categories.reload();
        } catch (err) {
            setActionError(err);
            setConfirming(false);
        } finally {
            setBusy(false);
        }
    };

    return (
        <section aria-label="Hard delete category" className={styles.section}>
            <h2 className={styles.sectionTitle}>Hard delete category</h2>
            <p className={styles.hint}>
                This removes a category and every Budget row and transaction that names it, for ever. Use Deactivate in
                Allocations, Arrange mode, unless you must erase the history.
            </p>

            {categories.error !== null && (
                <ErrorNotice error={categories.error} onRetry={() => void categories.reload()} />
            )}
            {done && (
                <p role="status" className={styles.done}>
                    {done}
                </p>
            )}

            <Field label="Category" className={styles.field}>
                <Select value={selectedId} onChange={(e) => select(e.target.value)} disabled={busy}>
                    <option value="">{categories.data === null ? "Loading…" : "Choose a category…"}</option>
                    {(categories.data ?? []).map((c) => (
                        <option key={c.categoryId} value={c.categoryId}>
                            {c.active ? c.name : `${c.name} (deactivated)`}
                        </option>
                    ))}
                </Select>
            </Field>

            {preview.error !== null && <ErrorNotice error={preview.error} onRetry={() => void preview.reload()} />}
            {selectedId !== "" && data === null && preview.error === null && (
                <p className={styles.hint}>Loading the deletion preview…</p>
            )}

            {data !== null && (
                <>
                    <div className={styles.preview}>
                        <p className={styles.previewTitle}>
                            <strong>{data.category.name}</strong> and these rows go for ever:
                        </p>
                        <ul className={styles.previewList}>
                            <li>{plural(data.deletionPreview.budgetRows, "Budget row", "Budget rows")}</li>
                            <li>{plural(data.deletionPreview.transactions, "transaction", "transactions")}</li>
                            {data.deletionPreview.lockedMonthsAffected.length > 0 && (
                                <li className={styles.warn}>
                                    It also changes locked months, which no other change can touch:{" "}
                                    {data.deletionPreview.lockedMonthsAffected.map(formatYearMonth).join(", ")}
                                </li>
                            )}
                        </ul>
                    </div>

                    <Field label="Type the category name exactly to confirm" className={styles.field}>
                        <TextInput
                            value={confirmName}
                            placeholder={data.category.name}
                            disabled={busy}
                            onChange={(e) => setConfirmName(e.target.value)}
                        />
                    </Field>
                    <Field label="Explanation (the audit log records it)" className={styles.field}>
                        <TextInput
                            value={explanation}
                            maxLength={1000}
                            disabled={busy}
                            onChange={(e) => setExplanation(e.target.value)}
                        />
                    </Field>

                    {actionError !== null && <ErrorNotice error={actionError} />}

                    {confirming ? (
                        <InlineConfirm
                            label={`Permanently delete ${data.category.name}`}
                            text={
                                `Permanently delete ${data.category.name} and ` +
                                `${plural(data.deletionPreview.budgetRows + data.deletionPreview.transactions, "row", "rows")}? ` +
                                "This can't be undone."
                            }
                            actionLabel="Permanently delete"
                            busy={busy}
                            busyLabel="Deleting…"
                            onCancel={() => setConfirming(false)}
                            onConfirm={() => void remove()}
                        />
                    ) : (
                        <div>
                            <Button variant="warn" disabled={!ready} onClick={() => setConfirming(true)}>
                                Permanently delete
                            </Button>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
