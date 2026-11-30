import type { CarryMarkerKind } from "../../components/CarryMarker";
import type { BudgetTarget } from "../../types";

/**
 * The marker of a category in a month. The API has no flag that tells if a month is dense, so the rule
 * uses the target of the month before:
 * - a pinned amount: the pin;
 * - a future month that holds its own carried amount: the arrow;
 * - a past or current month whose carried amount differs from the month before: the arrow;
 * - else no marker.
 */
export function carryMarker(
    target: BudgetTarget | undefined,
    previous: BudgetTarget | undefined,
    future: boolean,
): CarryMarkerKind | null {
    if (target === undefined) return null;
    if (target.pinnedAmount !== undefined) return "pin";
    if (future) return target.inherited === false ? "arrow" : null;
    if (previous !== undefined && previous.carriedAmount !== target.carriedAmount) return "arrow";
    return null;
}
