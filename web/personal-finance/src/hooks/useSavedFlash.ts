import { useCallback, useEffect, useState } from "react";

const SHOW_MS = 4000;

interface Flash {
    text: string;
    // A new object for each `show`, so that the same text twice starts a new timer.
    shownAt: number;
}

export interface SavedFlash {
    message: string | null;
    show: (message: string) => void;
    dismiss: () => void;
}

/** The "Saved …" message of the save bar. It goes away after 4 seconds, or when the user dismisses it. */
export function useSavedFlash(): SavedFlash {
    const [flash, setFlash] = useState<Flash | null>(null);

    useEffect(() => {
        if (!flash) return;
        const timer = window.setTimeout(() => setFlash(null), SHOW_MS);
        return () => window.clearTimeout(timer);
    }, [flash]);

    const show = useCallback((text: string) => setFlash({ text, shownAt: Date.now() }), []);
    const dismiss = useCallback(() => setFlash(null), []);

    return { message: flash?.text ?? null, show, dismiss };
}
