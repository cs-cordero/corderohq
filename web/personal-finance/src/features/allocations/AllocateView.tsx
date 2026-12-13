import CarryMarker from "../../components/CarryMarker";
import LockedMonthBanner from "../../components/LockedMonthBanner";
import Money from "../../components/Money";
import ScopeChoice from "../../components/ScopeChoice";
import { formatMonthName, formatMonthShort, formatYearMonth, prevYearMonth } from "../../format";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import Field from "@corderohq/shared/ui/Field";
import Kpi, { KpiRow } from "@corderohq/shared/ui/Kpi";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import SegmentedControl from "@corderohq/shared/ui/SegmentedControl";
import TextInput from "@corderohq/shared/ui/TextInput";
import { carryMarker } from "../shared/carryMarker";
import { groupCategories } from "../shared/groupCategories";
import {
    type AllocDraft,
    type AllocRow,
    currentAmount,
    firstLaterChange,
    isChange,
    newAmount,
    totals,
    undoKind,
} from "./allocate.logic";
import type { AllocationsData } from "./AllocationsPage";
import styles from "./Allocations.module.css";

const _MAX_EXPLANATION = 1000;

interface AllocateViewProps {
    month: string;
    data: AllocationsData;
    rows: AllocRow[];
    drafts: ReadonlyMap<string, AllocDraft>;
    /** False for a locked month without the override, and while a save runs. */
    editable: boolean;
    onDraft: (categoryId: string, draft: AllocDraft) => void;
    onRevert: (categoryId: string) => void;
    /** Go to Arrange mode, with the form for a new group or a new category open. */
    onArrange: (form: "group" | "category") => void;
}

/** Allocate mode: the KPIs and a table with a new amount for each category. */
export default function AllocateView({
    month,
    data,
    rows,
    drafts,
    editable,
    onDraft,
    onRevert,
    onArrange,
}: AllocateViewProps) {
    if (data.categories.length === 0) {
        return (
            <EmptyState
                title="No categories yet"
                text="Start with a few groups, like Fixed and Variable, then add categories to them."
                actions={
                    <>
                        <Button variant="primary" size="page" onClick={() => onArrange("group")}>
                            New group
                        </Button>
                        <Button size="page" onClick={() => onArrange("category")}>
                            New category
                        </Button>
                    </>
                }
            />
        );
    }

    const income = data.income.plannedNetIncome;
    const total = totals(rows, drafts);
    const left = income - total.next;
    const buckets = groupCategories(rows, data.categories, data.groups);
    const previous = prevYearMonth(month);
    const spentBefore = new Map(data.previousSummary.categories.map((c) => [c.categoryId, c.actual]));
    // For a locked month, the summary holds the name that each category had in that month.
    const oldNames = new Map(
        (data.summary?.categories ?? []).flatMap((c): [string, string][] =>
            c.historicalName ? [[c.categoryId, c.historicalName]] : [],
        ),
    );
    const targetById = new Map(data.targets.map((t) => [t.categoryId, t]));
    const previousById = new Map(data.previousTargets.map((t) => [t.categoryId, t]));

    return (
        <>
            <KpiRow label="Top line">
                <Kpi label="Planned net income" value={<Money value={income} />} />
                <Kpi label="Budgeted" value={<Money value={total.next} />} />
                <Kpi label="Left to assign" value={<Money value={left} />} tone={left === 0 ? "normal" : "warn"} />
            </KpiRow>

            <LockedMonthBanner
                month={month}
                message={`${formatMonthName(month)} is locked. Amounts can only change with the admin override.`}
            />

            <section aria-label="Budget by category" className={table.scroll}>
                <table className={cx(table.table, table.stack, styles.table)}>
                    <colgroup>
                        <col />
                        <col className={styles.numColumn} />
                        <col className={styles.numColumn} />
                        <col className={styles.inputColumn} />
                        <col className={styles.actionsColumn} />
                    </colgroup>
                    <thead>
                        <tr>
                            <th scope="col" className={table.head}>
                                Category
                            </th>
                            <th scope="col" className={cx(table.head, table.num)}>
                                Spent in {formatMonthShort(previous).slice(0, 3)}
                            </th>
                            <th scope="col" className={cx(table.head, table.num)}>
                                Budgeted
                            </th>
                            <th scope="col" className={cx(table.head, table.num)}>
                                New amount
                            </th>
                            <th scope="col" className={table.head}>
                                <span className={typeStyles.srOnly}>Actions</span>
                            </th>
                        </tr>
                    </thead>
                    {buckets.map(({ group, rows: groupRows }) => {
                        const groupTotal = totals(groupRows, drafts);
                        return (
                            <tbody key={group?.groupId ?? "ungrouped"}>
                                <tr className={cx(table.group, styles.groupRow)}>
                                    <th scope="rowgroup" colSpan={2} className={styles.nameCell}>
                                        {group?.name ?? "Ungrouped"}
                                    </th>
                                    <TotalCells now={groupTotal.now} next={groupTotal.next} />
                                </tr>
                                {groupRows.map((row) => (
                                    <CategoryRows
                                        key={row.categoryId}
                                        month={month}
                                        data={data}
                                        row={row}
                                        draft={drafts.get(row.categoryId)}
                                        spentBefore={spentBefore.get(row.categoryId)}
                                        oldName={oldNames.get(row.categoryId)}
                                        marker={carryMarker(
                                            targetById.get(row.categoryId),
                                            previousById.get(row.categoryId),
                                            data.kind === "future",
                                        )}
                                        editable={editable}
                                        onDraft={onDraft}
                                        onRevert={onRevert}
                                    />
                                ))}
                            </tbody>
                        );
                    })}
                    <tbody>
                        <tr className={cx(table.total, styles.totalRow)}>
                            <th scope="row" colSpan={2} className={styles.nameCell}>
                                Total
                            </th>
                            <TotalCells now={total.now} next={total.next} />
                        </tr>
                    </tbody>
                </table>
            </section>
        </>
    );
}

/** The current total and the new total. The new total has the accent colour when it differs. */
function TotalCells({ now, next }: { now: number; next: number }) {
    return (
        <>
            <td className={cx(table.num, styles.nowTotal)}>
                <Money value={now} />
            </td>
            <td className={cx(table.num, styles.nextTotal, next !== now && styles.newTotal)}>
                <Money value={next} />
            </td>
            <td className={table.phoneHide} />
        </>
    );
}

interface CategoryRowsProps {
    month: string;
    data: AllocationsData;
    row: AllocRow;
    draft: AllocDraft | undefined;
    spentBefore: number | undefined;
    /** The name of the category in a locked month, when it has a new name now. */
    oldName: string | undefined;
    marker: ReturnType<typeof carryMarker>;
    editable: boolean;
    onDraft: (categoryId: string, draft: AllocDraft) => void;
    onRevert: (categoryId: string) => void;
}

/** One category: its row, and a second row with the scope and the explanation when it has a change. */
function CategoryRows({
    month,
    data,
    row,
    draft,
    spentBefore,
    oldName,
    marker,
    editable,
    onDraft,
    onRevert,
}: CategoryRowsProps) {
    const { categoryId, name } = row;
    const changed = isChange(row, draft);
    const current = currentAmount(row);
    const undo = undoKind(row, data.kind);

    const setAmount = (amount: number) => {
        if (draft?.kind === "amount") {
            onDraft(categoryId, { ...draft, amount });
            return;
        }
        // A row with a pinned amount most likely changes this month again.
        const scope = row.pinned !== undefined ? "THIS_MONTH" : "FORWARD";
        onDraft(categoryId, { kind: "amount", amount, scope, explanation: "", clearLater: false });
    };

    return (
        <>
            <tr className={cx(table.row, styles.categoryRow, changed && table.selected, !row.active && table.muted)}>
                <th scope="row" className={styles.nameCell}>
                    {oldName ?? name}
                    {oldName && <span className={styles.renamed}>(renamed to: {name})</span>}
                    {!oldName && !row.active && <span className={styles.nameNote}> (deactivated)</span>}
                </th>
                <td
                    className={cx(table.num, styles.spentCell, spentBefore === undefined && table.muted)}
                    data-label={`Spent in ${formatMonthShort(prevYearMonth(month)).slice(0, 3)}`}
                >
                    {spentBefore === undefined ? "—" : <Money value={spentBefore} />}
                </td>
                <td className={cx(table.num, styles.currentCell, (changed || current === null) && table.muted)}>
                    {marker && <CarryMarker kind={marker} />}
                    {current === null ? "—" : <Money value={current} />}
                </td>
                <td className={cx(table.num, styles.inputCell)}>
                    {row.active && (
                        <MoneyInput
                            size="row"
                            aria-label={`New amount for ${name}`}
                            value={draft?.kind === "amount" ? draft.amount : changed ? newAmount(row, draft) : current}
                            onChange={(value) => setAmount(value ?? 0)}
                            disabled={!editable || draft?.kind === "undo"}
                            changed={changed}
                            className={styles.amountInput}
                        />
                    )}
                </td>
                <td className={styles.actionsCell}>
                    {changed ? (
                        <Button size="row" icon="revert" onClick={() => onRevert(categoryId)} disabled={!editable}>
                            Revert
                        </Button>
                    ) : (
                        editable &&
                        undo && (
                            <Button
                                size="row"
                                icon="revert"
                                onClick={() =>
                                    onDraft(categoryId, { kind: "undo", explanation: `Undo the change of ${name}` })
                                }
                            >
                                {undo === "pin" ? "Remove this-month amount" : "Undo change"}
                            </Button>
                        )
                    )}
                </td>
            </tr>
            {isChange(row, draft) && (
                <tr className={cx(table.selected, styles.editRow)}>
                    <td colSpan={5}>
                        <EditDetails
                            month={month}
                            data={data}
                            row={row}
                            draft={draft}
                            editable={editable}
                            onDraft={onDraft}
                        />
                    </td>
                </tr>
            )}
        </>
    );
}

interface EditDetailsProps {
    month: string;
    data: AllocationsData;
    row: AllocRow;
    draft: AllocDraft;
    editable: boolean;
    onDraft: (categoryId: string, draft: AllocDraft) => void;
}

/** The scope, the explanation, and the note about later months of one change. */
function EditDetails({ month, data, row, draft, editable, onDraft }: EditDetailsProps) {
    const { categoryId } = row;
    const explanation = (
        <Field label="Explanation" className={styles.why}>
            <TextInput
                size="row"
                placeholder="Required"
                maxLength={_MAX_EXPLANATION}
                value={draft.explanation}
                onChange={(e) => onDraft(categoryId, { ...draft, explanation: e.target.value })}
                disabled={!editable}
            />
        </Field>
    );

    if (draft.kind === "undo") {
        return (
            <div className={styles.edit}>
                <p className={styles.note}>
                    {row.pinned !== undefined ? (
                        <>
                            Removes the amount for this month only. {formatMonthName(month)} goes back to{" "}
                            <Money value={row.carried} />.
                        </>
                    ) : (
                        <>
                            Removes the own amount of this month. The month goes back to the amount from earlier months.
                        </>
                    )}
                </p>
                {explanation}
            </div>
        );
    }

    const later =
        draft.scope === "FORWARD" && data.kind !== "past" ? firstLaterChange(data.later, categoryId) : undefined;
    return (
        <>
            <div className={styles.edit}>
                <ScopeChoice
                    value={draft.scope}
                    onChange={(scope) => onDraft(categoryId, { ...draft, scope })}
                    className={styles.scope}
                />
                {explanation}
            </div>
            {draft.scope === "FORWARD" && data.kind === "past" && (
                <p className={styles.note}>
                    Later months have their own amounts. This change applies to {formatYearMonth(month)} only.
                </p>
            )}
            {later && (
                <div className={styles.warning}>
                    <span>
                        This change stops at {formatYearMonth(later.yearMonth)}, which has its own amount of{" "}
                        <Money value={later.carriedAmount} />.
                    </span>
                    <SegmentedControl
                        label="Later months"
                        look="joined"
                        size="row"
                        options={[
                            { value: "keep", label: `Keep ${formatMonthName(later.yearMonth)}’s amount` },
                            { value: "clear", label: "Clear it so this change carries on" },
                        ]}
                        value={draft.clearLater ? "clear" : "keep"}
                        onChange={(choice) => onDraft(categoryId, { ...draft, clearLater: choice === "clear" })}
                    />
                </div>
            )}
        </>
    );
}
