import type { ReactNode } from "react";

// Wrap an old page in `.legacy-page`, so the old rules apply to it and cannot touch the new shell. The
// checkpoint that replaces a page removes its wrapper.
export default function LegacyPage({ children }: { children: ReactNode }) {
    return <div className="legacy-page">{children}</div>;
}
