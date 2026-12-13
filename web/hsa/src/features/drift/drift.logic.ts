import type { DriftReport } from "../../types";

function countText(count: number, one: string, many: string): string {
    return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** The line above the results, such as "Checked 214 stored receipts against 212 ledger rows." */
export function summaryText(report: Pick<DriftReport, "receiptCount" | "rowCount">): string {
    const receipts = countText(report.receiptCount, "stored receipt", "stored receipts");
    const rows = countText(report.rowCount, "ledger row", "ledger rows");
    return `Checked ${receipts} against ${rows}.`;
}
