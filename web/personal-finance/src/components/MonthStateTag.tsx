import { editability, graceLastDay } from "../editability";
import { formatDayShort, monthTense } from "../format";
import Tag from "@corderohq/shared/ui/Tag";

/** The state of a budget month next to the page title: Locked, Grace period, Current, or Upcoming. */
export default function MonthStateTag({ month }: { month: string }) {
    const state = editability(month);
    if (state === "LOCKED") {
        return (
            <Tag size="page" filled>
                Locked
            </Tag>
        );
    }
    if (state === "GRACE") {
        return (
            <Tag size="page" tone="warn">
                Grace period · locks after {formatDayShort(graceLastDay(month))}
            </Tag>
        );
    }
    return (
        <Tag size="page" tone="accent">
            {monthTense(month) === "current" ? "Current" : "Upcoming"}
        </Tag>
    );
}
