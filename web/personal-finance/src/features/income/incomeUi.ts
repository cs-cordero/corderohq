import type { Deduction, IncomeMonth, IncomeSource, Person } from "../../types";
import type { RecurringDraft } from "./income.logic";

/** The one-time income form: a new income (`plannedIncomeId` null), or the edit of one. */
export interface OneTimeForm {
    plannedIncomeId: string | null;
    label: string;
    /** "" for no source. */
    incomeSourceId: string;
    gross: number;
    deductions: Deduction[];
    explanation: string;
}

/** The forms and the confirmations of the immediate actions. */
export interface IncomeUi {
    newSource: { name: string; owners: string[] } | null;
    editSource: { id: string; name: string; owners: string[] } | null;
    /** `futureValues` is null before the first call, and the list of the 409 after it. */
    deactivate: { id: string; futureValues: { yearMonth: string; plannedIncomeId: string }[] | null } | null;
    oneTime: OneTimeForm | null;
    /** The plannedIncomeId of the one-time income in the "Remove" confirmation. */
    removeOneTime: string | null;
}

export const CLOSED_UI: IncomeUi = {
    newSource: null,
    editSource: null,
    deactivate: null,
    oneTime: null,
    removeOneTime: null,
};

/** True when leaving would lose work in a form: text, an owner, or an amount. An open source edit counts too. */
export function uiDirty(ui: IncomeUi): boolean {
    const source = ui.newSource;
    if (source !== null && (source.name.trim() !== "" || source.owners.length > 0)) return true;
    if (ui.editSource !== null) return true;
    const form = ui.oneTime;
    return (
        form !== null &&
        (form.label.trim() !== "" || form.gross !== 0 || form.deductions.length > 0 || form.explanation.trim() !== "")
    );
}

/** What each part of the page needs from the page. */
export interface IncomeContext {
    month: string;
    future: boolean;
    currentMonth: string;
    /** False for a locked month without the override. */
    editable: boolean;
    override: boolean;
    people: Person[];
    sources: IncomeSource[];
    income: IncomeMonth;
    drafts: ReadonlyMap<string, RecurringDraft>;
    setDraft: (key: string, draft: RecurringDraft) => void;
    removeDraft: (key: string) => void;
    addRecurring: (incomeSourceId: string) => void;
    ui: IncomeUi;
    setUi: (update: (ui: IncomeUi) => IncomeUi) => void;
    /** True while an immediate action or a save runs. */
    busy: boolean;
    run: (action: () => Promise<unknown>, after?: (ui: IncomeUi) => IncomeUi) => Promise<void>;
    /** The sources that cannot be deactivated now, because their incomes have pending changes. */
    blocked: ReadonlySet<string>;
}
