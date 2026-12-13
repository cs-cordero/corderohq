import { useState } from "react";
import { useAdmin } from "../../admin";
import {
    createIncomeSource,
    fetchAllIncomeSources,
    fetchIncomeMonth,
    fetchProfile,
    replaceIncome,
    updateIncome,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import LockedMonthBanner from "../../components/LockedMonthBanner";
import Money from "../../components/Money";
import MonthStateTag from "../../components/MonthStateTag";
import MonthStepper from "../../components/MonthStepper";
import OwnerTiles from "../../components/OwnerTiles";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { editability } from "../../editability";
import { addMonths, currentYearMonth, formatMonthName, formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useDraftMap } from "@corderohq/shared/hooks/useDraftMap";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useMonthParam } from "../../hooks/useMonthParam";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import Button from "@corderohq/shared/ui/Button";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import Kpi, { KpiRow } from "@corderohq/shared/ui/Kpi";
import TextInput from "@corderohq/shared/ui/TextInput";
import {
    countProblems,
    LABEL_MAX,
    monthTotals,
    NEW_KEY_PREFIX,
    planSave,
    type RecurringDraft,
    sourcesWithCards,
    sourcesWithChanges,
    splitDrafts,
    startNew,
} from "./income.logic";
import styles from "./Income.module.css";
import { CLOSED_UI, type IncomeContext, type IncomeUi, uiDirty } from "./incomeUi";
import OneTimeSection, { OneTimeFormPanel } from "./OneTimeSection";
import SourceCard from "./SourceCard";

async function loadIncome(month: string) {
    const [income, sources, people] = await Promise.all([
        fetchIncomeMonth(month),
        fetchAllIncomeSources(),
        fetchProfile(),
    ]);
    return { income, sources, people };
}

/**
 * Income: the income sources of the household, the recurring incomes of each source in the month, and the
 * one-time incomes of the month. A change of a recurring income is a pending change in the save bar. The
 * sources and the one-time incomes save at once.
 */
export default function IncomePage() {
    const [month, setMonth] = useMonthParam();
    const { data, error, reload } = useAsyncData(month, () => loadIncome(month));
    const { drafts, set, remove, clear } = useDraftMap<RecurringDraft>();
    const [ui, setUi] = useState<IncomeUi>(CLOSED_UI);
    const [laterNotes, setLaterNotes] = useState<string[]>([]);
    const [newCount, setNewCount] = useState(0);

    // The drafts, the open forms, and the notes belong to one month. The leave guard asks before a month
    // change, so a new month starts clean.
    const [draftMonth, setDraftMonth] = useState(month);
    if (draftMonth !== month) {
        setDraftMonth(month);
        clear();
        setUi(CLOSED_UI);
        setLaterNotes([]);
    }

    const { isAdminUser, adminModeOn } = useAdmin();
    const override = isAdminUser && adminModeOn;
    const editable = editability(month) !== "LOCKED" || override;
    const currentMonth = currentYearMonth();
    const future = month > currentMonth;

    const recurring = data?.income.recurring ?? [];
    const { changes, openEdits } = splitDrafts(drafts, recurring);
    const { missing, invalid } = countProblems(changes);

    // An immediate action: a source, or a one-time income. The page loads the data again after it. The
    // drafts of the recurring incomes live in the page state, so they stay.
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<unknown>(null);
    const run = async (action: () => Promise<unknown>, after?: (ui: IncomeUi) => IncomeUi) => {
        setBusy(true);
        setActionError(null);
        try {
            await action();
            if (after) setUi(after);
        } catch (err) {
            setActionError(err);
        } finally {
            setBusy(false);
            await reload();
        }
    };

    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<unknown>(null);
    const saved = useSavedFlash();
    const guard = useLeaveGuard(changes.length > 0 || openEdits > 0 || uiDirty(ui));

    const save = async () => {
        if (!data) return;
        const request = planSave(month, future, data.income, changes, override);
        if (request === null) return;
        const count = changes.length;
        const labels = new Map(changes.map((c) => [c.key, c.income?.label ?? ""]));
        setSaving(true);
        setSaveError(null);
        try {
            if (request.kind === "update") {
                const result = await updateIncome(month, request.changes, request.override);
                // A later month with its own value stops this change. Tell the user where.
                const firstLater = new Map<string, string>();
                for (const { plannedIncomeId, yearMonth } of result.warnings.laterCarriedChanges) {
                    const known = firstLater.get(plannedIncomeId);
                    if (known === undefined || yearMonth < known) firstLater.set(plannedIncomeId, yearMonth);
                }
                setLaterNotes(
                    [...firstLater].map(
                        ([id, later]) =>
                            `Later months have their own amounts for ${labels.get(id) || "this income"}, from ${formatYearMonth(later)}. This change stops there.`,
                    ),
                );
            } else {
                await replaceIncome(month, request.changes, request.override);
                setLaterNotes([]);
            }
            clear();
            saved.show(`Saved ${count} ${count === 1 ? "change" : "changes"} to ${formatYearMonth(month)}.`);
        } catch (err) {
            setSaveError(err);
        } finally {
            setSaving(false);
            await reload();
        }
    };

    const addRecurring = (incomeSourceId: string) => {
        set(`${NEW_KEY_PREFIX}${newCount}`, startNew(incomeSourceId));
        setNewCount((n) => n + 1);
    };

    let status: string;
    if (saveError !== null) status = describeError(saveError);
    else if (invalid > 0) status = `${invalid} ${invalid === 1 ? "change needs" : "changes need"} a fix.`;
    else if (missing > 0)
        status = `${missing} ${missing === 1 ? "change still needs" : "changes still need"} an explanation.`;
    else if (changes.length === 0) status = "No changes yet";
    else status = "Ready to save";

    const canAct = editable && !busy && !saving;
    const openNewSource = () => setUi((u) => ({ ...u, newSource: u.newSource ?? { name: "", owners: [] } }));
    const openOneTime = () =>
        setUi((u) => ({
            ...u,
            oneTime: u.oneTime ?? {
                plannedIncomeId: null,
                label: "",
                incomeSourceId: "",
                gross: 0,
                deductions: [],
                explanation: "",
            },
        }));

    return (
        <div className={styles.page}>
            <PageHeader
                title={formatYearMonth(month)}
                tag={<MonthStateTag month={month} />}
                actions={
                    <>
                        <Button size="page" onClick={openNewSource} disabled={!canAct}>
                            New income source
                        </Button>
                        <Button size="page" onClick={openOneTime} disabled={!canAct}>
                            Add one-time income
                        </Button>
                        <MonthStepper value={month} onChange={setMonth} max={addMonths(currentMonth, 12)} />
                    </>
                }
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null
                ? error === null && <p className={styles.loading}>Loading…</p>
                : (() => {
                      const ctx: IncomeContext = {
                          month,
                          future,
                          currentMonth,
                          editable,
                          override,
                          people: data.people,
                          sources: data.sources,
                          income: data.income,
                          drafts,
                          setDraft: set,
                          removeDraft: remove,
                          addRecurring,
                          ui,
                          setUi,
                          busy: busy || saving,
                          run,
                          blocked: sourcesWithChanges(changes),
                      };
                      const pendingSources = new Set(
                          [...drafts.values()].flatMap((d) => (d.kind === "new" ? [d.incomeSourceId] : [])),
                      );
                      const cards = sourcesWithCards(data.sources, data.income, pendingSources);
                      const totals = monthTotals(data.income, drafts);
                      const empty = cards.length === 0 && data.income.oneTime.length === 0;
                      return (
                          <>
                              <KpiRow label="Top line">
                                  <Kpi label="Gross income" value={<Money value={totals.gross} />} />
                                  <Kpi label="Deductions" value={<Money value={totals.deductions} />} />
                                  <Kpi label="Net income" value={<Money value={totals.net} />} />
                              </KpiRow>

                              <LockedMonthBanner
                                  month={month}
                                  message={`${formatMonthName(month)} is locked. The income plan can only change with the admin override.`}
                              />
                              {actionError !== null && <ErrorNotice error={actionError} />}
                              {laterNotes.map((note) => (
                                  <p key={note} className={styles.note}>
                                      {note}
                                  </p>
                              ))}

                              {ui.newSource && <NewSourceForm ctx={ctx} form={ui.newSource} />}
                              {ui.oneTime && <OneTimeFormPanel ctx={ctx} form={ui.oneTime} />}

                              {empty && !ui.newSource && !ui.oneTime ? (
                                  <EmptyState
                                      title={`No income planned for ${formatMonthName(month)}`}
                                      text="Add who pays you, then its recurring pay and deductions."
                                      actions={
                                          <>
                                              <Button
                                                  variant="primary"
                                                  size="page"
                                                  onClick={openNewSource}
                                                  disabled={!canAct}
                                              >
                                                  New income source
                                              </Button>
                                              <Button size="page" onClick={openOneTime} disabled={!canAct}>
                                                  Add one-time income
                                              </Button>
                                          </>
                                      }
                                  />
                              ) : (
                                  <>
                                      {cards.map((source) => (
                                          <SourceCard
                                              key={source.incomeSourceId}
                                              ctx={ctx}
                                              source={source}
                                              visibleIds={cards.map((s) => s.incomeSourceId)}
                                          />
                                      ))}
                                      <OneTimeSection ctx={ctx} />
                                  </>
                              )}
                          </>
                      );
                  })()}

            <SaveBar
                count={changes.length}
                editing={openEdits > 0}
                status={status}
                statusTone={saveError !== null ? "error" : "normal"}
                onSave={() => void save()}
                onDiscard={() => {
                    clear();
                    setSaveError(null);
                }}
                saving={saving}
                saveDisabled={changes.length === 0 || missing > 0 || invalid > 0 || !editable}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />
            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}

/** The "New income source" form. The source saves at once. */
function NewSourceForm({ ctx, form }: { ctx: IncomeContext; form: NonNullable<IncomeUi["newSource"]> }) {
    const { setUi, busy, run, people } = ctx;
    const update = (change: Partial<typeof form>) =>
        setUi((u) => ({ ...u, newSource: u.newSource && { ...u.newSource, ...change } }));
    return (
        <section aria-label="New income source" className={styles.form}>
            <h2 className={styles.formTitle}>New income source</h2>
            <div className={styles.formFields}>
                <Field label="Name" className={styles.wide}>
                    <TextInput
                        placeholder="e.g. Rental property, Freelance work"
                        maxLength={LABEL_MAX}
                        value={form.name}
                        onChange={(e) => update({ name: e.target.value })}
                    />
                </Field>
                <OwnerTiles people={people} owners={form.owners} onChange={(owners) => update({ owners })} />
                <div className={styles.formButtons}>
                    <Button onClick={() => setUi((u) => ({ ...u, newSource: null }))} disabled={busy}>
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        disabled={form.name.trim() === "" || form.owners.length === 0}
                        busy={busy}
                        busyLabel="Adding…"
                        onClick={() =>
                            void run(
                                () => createIncomeSource({ label: form.name.trim(), owners: form.owners }),
                                (u) => ({ ...u, newSource: null }),
                            )
                        }
                    >
                        Add source
                    </Button>
                </div>
            </div>
        </section>
    );
}
