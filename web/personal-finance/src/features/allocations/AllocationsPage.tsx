import { useState } from "react";
import { useSearchParams } from "react-router";
import { useAdmin } from "../../admin";
import {
    fetchAllCategories,
    fetchBudget,
    fetchCategoryGroups,
    fetchIncomeMonth,
    fetchLaterBudgetChanges,
    fetchSummary,
    replaceBudget,
    updateBudget,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import MonthStateTag from "../../components/MonthStateTag";
import MonthStepper from "../../components/MonthStepper";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { editability } from "../../editability";
import { addMonths, currentYearMonth, formatYearMonth, prevYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useDraftMap } from "@corderohq/shared/hooks/useDraftMap";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useMonthParam } from "../../hooks/useMonthParam";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import { describeError } from "@corderohq/shared/ui/describeError";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import SegmentedControl from "@corderohq/shared/ui/SegmentedControl";
import { type AllocDraft, buildRows, monthKind, pendingChanges, planSave } from "./allocate.logic";
import AllocateView from "./AllocateView";
import { type ArrangeUi, arrangeDirty, CLOSED_UI } from "./arrange.logic";
import ArrangeView from "./ArrangeView";
import styles from "./Allocations.module.css";

async function loadAllocations(month: string) {
    const previous = prevYearMonth(month);
    const kind = monthKind(month, currentYearMonth());
    const [categories, groups, targets, previousTargets, income, summary, previousSummary, later] = await Promise.all([
        fetchAllCategories(),
        fetchCategoryGroups(),
        fetchBudget(month),
        fetchBudget(previous),
        fetchIncomeMonth(month),
        // A dense month also lists each category with a transaction and no row. The summary names them.
        kind === "future" ? null : fetchSummary(month),
        fetchSummary(previous),
        // A change in a past month cannot carry on, so it needs no later changes.
        kind === "past" ? [] : fetchLaterBudgetChanges(month),
    ]);
    return { kind, categories, groups, targets, previousTargets, income, summary, previousSummary, later };
}

export type AllocationsData = Awaited<ReturnType<typeof loadAllocations>>;

const _MODES = [
    { value: "allocate", label: "Allocate" },
    { value: "arrange", label: "Arrange" },
] as const;

/**
 * Allocations: one page with two modes. Allocate sets the amount of each category for the month, and
 * Arrange edits the groups and the categories. The page holds the drafts, so a mode change keeps them.
 */
export default function AllocationsPage() {
    const [month, setMonth] = useMonthParam();
    const [params, setParams] = useSearchParams();
    const arrange = params.get("view") === "arrange";

    const { data, error, reload } = useAsyncData(month, () => loadAllocations(month));
    const { drafts, set, remove, removeWhere, clear } = useDraftMap<AllocDraft>();
    // The drafts belong to one month. The leave guard asks before a month change, so a new month starts
    // with no drafts.
    const [draftMonth, setDraftMonth] = useState(month);
    if (draftMonth !== month) {
        setDraftMonth(month);
        clear();
    }

    const { isAdminUser, adminModeOn } = useAdmin();
    const override = isAdminUser && adminModeOn;
    const locked = editability(month) === "LOCKED";
    const editable = !locked || override;

    const rows = data
        ? buildRows(data.kind, data.categories, data.targets, data.summary?.categories.map((c) => c.categoryId) ?? [])
        : [];
    const pending = pendingChanges(rows, drafts);
    const missing = pending.filter(({ draft }) => draft.explanation.trim() === "").length;

    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<unknown>(null);
    const saved = useSavedFlash();
    // The forms and the renames of Arrange mode live here too, so that the leave guard sees them, and a
    // mode change keeps them.
    const [arrangeUi, setArrangeUi] = useState<ArrangeUi>(CLOSED_UI);
    const guard = useLeaveGuard(pending.length > 0 || arrangeDirty(arrangeUi));

    const setMode = (mode: "allocate" | "arrange") => {
        setParams((previous) => {
            const next = new URLSearchParams(previous);
            if (mode === "arrange") next.set("view", "arrange");
            else next.delete("view");
            return next;
        });
        // Arrange can add, rename, or deactivate a category. Load the month again when the user comes back.
        if (mode === "allocate" && arrange) void reload();
    };

    // Run the steps in order. Each step that passes ends the drafts that it settles. On the first failure
    // the page stops, and the changes that did not save stay pending.
    const save = async () => {
        if (!data) return;
        const steps = planSave({ month, kind: data.kind, rows, drafts, override, later: data.later });
        const count = pending.length;
        setSaving(true);
        setSaveError(null);
        try {
            for (const step of steps) {
                if (step.kind === "replace") await replaceBudget(step.month, step.targets, step.override);
                else await updateBudget(step.month, step.targets);
                const settled = new Set(step.settles);
                removeWhere((categoryId) => settled.has(categoryId));
            }
            saved.show(`Saved ${count} ${count === 1 ? "change" : "changes"} to ${formatYearMonth(month)}.`);
        } catch (err) {
            setSaveError(err);
        } finally {
            setSaving(false);
            await reload();
        }
    };

    let status: string;
    if (saveError !== null) status = describeError(saveError);
    else if (missing > 0)
        status = `${missing} ${missing === 1 ? "change still needs" : "changes still need"} an explanation.`;
    else status = "Ready to save";

    return (
        <div className={styles.page}>
            <PageHeader
                title={arrange ? "Categories" : formatYearMonth(month)}
                tag={arrange ? undefined : <MonthStateTag month={month} />}
                actions={
                    <>
                        <SegmentedControl
                            label="Mode"
                            size="page"
                            options={_MODES}
                            value={arrange ? "arrange" : "allocate"}
                            onChange={setMode}
                            className={styles.modes}
                        />
                        {!arrange && (
                            <MonthStepper value={month} onChange={setMonth} max={addMonths(currentYearMonth(), 12)} />
                        )}
                    </>
                }
            />

            {arrange ? (
                <ArrangeView ui={arrangeUi} setUi={setArrangeUi} />
            ) : (
                <>
                    {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
                    {data === null ? (
                        error === null && <p className={styles.loading}>Loading…</p>
                    ) : (
                        <AllocateView
                            month={month}
                            data={data}
                            rows={rows}
                            drafts={drafts}
                            editable={editable && !saving}
                            onDraft={set}
                            onRevert={remove}
                            onArrange={(form) => {
                                setArrangeUi((u) =>
                                    form === "group"
                                        ? { ...u, newCategory: null, newGroup: u.newGroup ?? "" }
                                        : {
                                              ...u,
                                              newGroup: null,
                                              newCategory: u.newCategory ?? { name: "", groupId: "", amount: null },
                                          },
                                );
                                setMode("arrange");
                            }}
                        />
                    )}
                    <SaveBar
                        count={pending.length}
                        status={status}
                        statusTone={saveError !== null ? "error" : "normal"}
                        onSave={() => void save()}
                        onDiscard={() => {
                            clear();
                            setSaveError(null);
                        }}
                        saving={saving}
                        saveDisabled={missing > 0 || !editable}
                        savedMessage={saved.message}
                        onDismissSaved={saved.dismiss}
                    />
                </>
            )}
            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
