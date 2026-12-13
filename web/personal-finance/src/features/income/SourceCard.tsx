import { ApiError } from "@corderohq/shared/apiError";
import { deactivateIncomeSource, reactivateIncomeSource, reorderIncomeSources, updateIncomeSource } from "../../api";
import Money from "../../components/Money";
import OwnerTiles from "../../components/OwnerTiles";
import { formatMonthShort, formatYearMonth } from "../../format";
import type { IncomeSource } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import Field from "@corderohq/shared/ui/Field";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import MoveButtons from "@corderohq/shared/ui/MoveButtons";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import { ownersText } from "../shared/ownersText";
import { incomeMonthTotals, isNewKey, LABEL_MAX, moveSource } from "./income.logic";
import styles from "./Income.module.css";
import type { IncomeContext } from "./incomeUi";
import RecurringBlock from "./RecurringBlock";

/** The future values of a 409 from a deactivation, or null for another error. */
function futureValuesOf(err: unknown): { yearMonth: string; plannedIncomeId: string }[] | null {
    if (!(err instanceof ApiError) || err.status !== 409) return null;
    try {
        const body: unknown = JSON.parse(err.responseBody);
        if (typeof body !== "object" || body === null || !("futureValues" in body)) return null;
        const values = body.futureValues;
        if (!Array.isArray(values)) return null;
        return values.flatMap((v: unknown) =>
            typeof v === "object" && v !== null && "yearMonth" in v && "plannedIncomeId" in v
                ? [{ yearMonth: String(v.yearMonth), plannedIncomeId: String(v.plannedIncomeId) }]
                : [],
        );
    } catch {
        return null;
    }
}

interface SourceCardProps {
    ctx: IncomeContext;
    source: IncomeSource;
    /** The sources with a card, in order. The move buttons move among them. */
    visibleIds: string[];
}

/** One income source: its header and actions, the edit panel, and its recurring incomes. */
export default function SourceCard({ ctx, source, visibleIds }: SourceCardProps) {
    const { month, editable, people, sources, income, drafts, ui, setUi, busy, run, blocked, currentMonth } = ctx;
    const id = source.incomeSourceId;
    const incomes = income.recurring.filter((r) => r.incomeSourceId === id);
    const newKeys = [...drafts].flatMap(([key, d]) =>
        isNewKey(key) && d.kind === "new" && d.incomeSourceId === id ? [key] : [],
    );
    const pending = incomes.some((r) => drafts.has(r.plannedIncomeId)) || newKeys.length > 0;
    const net =
        incomes.reduce((sum, r) => sum + incomeMonthTotals(r, drafts.get(r.plannedIncomeId)).net, 0) +
        newKeys.reduce((sum, key) => sum + incomeMonthTotals(undefined, drafts.get(key)).net, 0);
    const index = visibleIds.indexOf(id);
    const editing = ui.editSource?.id === id ? ui.editSource : null;
    const confirm = ui.deactivate?.id === id ? ui.deactivate : null;
    const canAct = editable && !busy;

    const labelOf = (plannedIncomeId: string) =>
        incomes.find((r) => r.plannedIncomeId === plannedIncomeId)?.label ?? "an income";

    // The first call ends the incomes when no later month has its own value. Else the server answers 409
    // with those values, and the confirm lists them. Its button then sends `confirm: true`.
    const deactivate = (explanation: string) =>
        void run(async () => {
            try {
                await deactivateIncomeSource(id, {
                    explanation,
                    confirm: confirm !== null && confirm.futureValues !== null,
                });
                setUi((u) => ({ ...u, deactivate: null, editSource: null }));
            } catch (err) {
                const futureValues = futureValuesOf(err);
                if (futureValues === null) throw err;
                setUi((u) => ({ ...u, deactivate: { id, futureValues } }));
            }
        });

    return (
        <section aria-label={source.label} className={styles.card}>
            <div className={styles.cardHeader}>
                <h2 className={styles.cardName}>{source.label}</h2>
                <span className={styles.owners}>{ownersText(source.owners, people)}</span>
                {!source.active && <Tag>Deactivated</Tag>}
                {pending && <Tag tone="accent">Unsaved</Tag>}
                <span className={styles.cardNet}>
                    <Money value={net} /> net in {formatMonthShort(month)}
                </span>
                <div className={styles.cardActions}>
                    <MoveButtons
                        name={source.label}
                        upDisabled={!canAct || index <= 0}
                        downDisabled={!canAct || index >= visibleIds.length - 1}
                        onUp={() => void run(() => reorderIncomeSources(moveSource(sources, visibleIds, id, -1)))}
                        onDown={() => void run(() => reorderIncomeSources(moveSource(sources, visibleIds, id, 1)))}
                    />
                    {source.active ? (
                        <>
                            <Button size="row" disabled={!canAct} onClick={() => ctx.addRecurring(id)}>
                                Add recurring income
                            </Button>
                            <Button
                                size="row"
                                disabled={!canAct}
                                onClick={() =>
                                    setUi((u) => ({
                                        ...u,
                                        editSource: { id, name: source.label, owners: [...source.owners] },
                                        deactivate: null,
                                    }))
                                }
                            >
                                Edit source
                            </Button>
                        </>
                    ) : (
                        <Button
                            size="row"
                            disabled={!canAct}
                            onClick={() => void run(() => reactivateIncomeSource(id))}
                        >
                            Reactivate
                        </Button>
                    )}
                </div>
            </div>

            {editing && (
                <div className={styles.sourcePanel}>
                    <div className={styles.formFields}>
                        <Field label="Source name" className={styles.wide}>
                            <TextInput
                                maxLength={LABEL_MAX}
                                value={editing.name}
                                onChange={(e) =>
                                    setUi((u) => ({ ...u, editSource: { ...editing, name: e.target.value } }))
                                }
                            />
                        </Field>
                        <OwnerTiles
                            people={people}
                            owners={editing.owners}
                            onChange={(owners) => setUi((u) => ({ ...u, editSource: { ...editing, owners } }))}
                        />
                        <div className={styles.formButtons}>
                            <Button
                                variant="warn"
                                disabled={busy || blocked.has(id)}
                                title={blocked.has(id) ? "Save or discard the changes of its incomes first" : undefined}
                                onClick={() => setUi((u) => ({ ...u, deactivate: { id, futureValues: null } }))}
                            >
                                Deactivate source
                            </Button>
                            <Button
                                onClick={() => setUi((u) => ({ ...u, editSource: null, deactivate: null }))}
                                disabled={busy}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={editing.name.trim() === "" || editing.owners.length === 0}
                                busy={busy}
                                busyLabel="Saving…"
                                onClick={() =>
                                    void run(
                                        () =>
                                            updateIncomeSource(id, {
                                                label: editing.name.trim(),
                                                owners: editing.owners,
                                            }),
                                        (u) => ({ ...u, editSource: null }),
                                    )
                                }
                            >
                                Done
                            </Button>
                        </div>
                    </div>
                    {editing.owners.length === 0 && <p className={styles.problem}>Choose at least one owner.</p>}
                    {confirm && (
                        <InlineConfirm
                            key={confirm.futureValues === null ? "ask" : "values"}
                            label={`Deactivate ${source.label}`}
                            text={
                                <>
                                    Deactivating ends each of its recurring incomes in {formatYearMonth(currentMonth)}.
                                    Earlier months keep their history.
                                    {confirm.futureValues !== null && confirm.futureValues.length > 0 && (
                                        <>
                                            {" "}
                                            It also deletes the amounts that later months hold:{" "}
                                            {confirm.futureValues
                                                .map(
                                                    (v) =>
                                                        `${labelOf(v.plannedIncomeId)} in ${formatYearMonth(v.yearMonth)}`,
                                                )
                                                .join(", ")}
                                            .
                                        </>
                                    )}
                                </>
                            }
                            actionLabel="Deactivate"
                            explanation
                            busy={busy}
                            busyLabel="Deactivating…"
                            onCancel={() => setUi((u) => ({ ...u, deactivate: null }))}
                            onConfirm={deactivate}
                        />
                    )}
                </div>
            )}

            {!source.active && (
                <p className={styles.cardNote}>
                    This source is deactivated. Its recurring incomes ended when it was deactivated. Earlier months keep
                    their history.
                </p>
            )}
            {source.active && incomes.length === 0 && newKeys.length === 0 && (
                <p className={styles.cardNote}>No recurring incomes yet. Use “Add recurring income” to add one.</p>
            )}

            <div className={styles.incomes}>
                {incomes.map((r) => (
                    <RecurringBlock key={r.plannedIncomeId} ctx={ctx} draftKey={r.plannedIncomeId} income={r} />
                ))}
                {newKeys.map((key) => (
                    <RecurringBlock key={key} ctx={ctx} draftKey={key} income={undefined} />
                ))}
            </div>
        </section>
    );
}
