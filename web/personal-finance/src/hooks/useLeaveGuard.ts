import { useCallback, useEffect } from "react";
import { type BlockerFunction, useBlocker } from "react-router";

// A change of only this parameter keeps the page. Allocations uses it for its two modes, and a mode
// change keeps the drafts.
const VIEW_PARAM = "view";

function withoutView(search: string): string {
    const params = new URLSearchParams(search);
    params.delete(VIEW_PARAM);
    params.sort();
    return params.toString();
}

export interface LeaveGuard {
    /** True while a navigation waits for the answer of the user. Show `<LeaveDialog>` when it is true. */
    open: boolean;
    stay: () => void;
    leave: () => void;
}

/**
 * Stop a navigation away from a page with unsaved work, and ask the user first. A change of the month
 * is also a navigation, because the month is in the URL. The hook also asks before a reload or a
 * close of the browser tab. The browser shows its own text for that question.
 */
export function useLeaveGuard(dirty: boolean): LeaveGuard {
    const shouldBlock = useCallback<BlockerFunction>(
        ({ currentLocation, nextLocation }) =>
            dirty &&
            (currentLocation.pathname !== nextLocation.pathname ||
                withoutView(currentLocation.search) !== withoutView(nextLocation.search)),
        [dirty],
    );
    const blocker = useBlocker(shouldBlock);

    useEffect(() => {
        if (!dirty) return;
        const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", onBeforeUnload);
        return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }, [dirty]);

    return {
        open: blocker.state === "blocked",
        stay: () => blocker.reset?.(),
        leave: () => blocker.proceed?.(),
    };
}
