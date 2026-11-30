import { Navigate, useSearchParams, type RouteObject } from "react-router";
import { IS_DEV } from "../dev";
import AllocationsPage from "../features/allocations/AllocationsPage";
import SummaryPage from "../features/summary/SummaryPage";
import AccountsPage from "../pages/AccountsPage";
import AdminToolsPage from "../pages/AdminToolsPage";
import AuditLogPage from "../pages/AuditLogPage";
import IncomePage from "../pages/IncomePage";
import NetWorthEntryPage from "../pages/NetWorthEntryPage";
import TransactionsPage from "../pages/TransactionsPage";
import UploadPage from "../pages/UploadPage";
import AppShell from "./AppShell";
import CallbackPage from "./CallbackPage";
import LegacyPage from "./LegacyPage";

// Keep the query of an old path, so that a link with `?month=` still opens that month.
function RedirectWithQuery({ to }: { to: string }) {
    const [params] = useSearchParams();
    const [path, extra] = to.split("?");
    const merged = new URLSearchParams(extra);
    params.forEach((value, key) => merged.set(key, value));
    const query = merged.toString();
    return <Navigate to={query ? `${path}?${query}` : path} replace />;
}

export const ROUTES: RouteObject[] = [
    {
        path: "/callback",
        element: (
            <LegacyPage>
                <CallbackPage />
            </LegacyPage>
        ),
    },
    {
        element: <AppShell />,
        children: [
            { index: true, element: <SummaryPage /> },
            { path: "allocations", element: <AllocationsPage /> },
            {
                path: "income",
                element: (
                    <LegacyPage adminOverride>
                        <IncomePage />
                    </LegacyPage>
                ),
            },
            {
                path: "transactions",
                element: (
                    <LegacyPage adminOverride links={[{ label: "Import CSV", to: "/transactions/import" }]}>
                        <TransactionsPage />
                    </LegacyPage>
                ),
            },
            {
                path: "transactions/import",
                element: (
                    <LegacyPage adminOverride>
                        <UploadPage />
                    </LegacyPage>
                ),
            },
            {
                path: "net-worth",
                element: (
                    <LegacyPage>
                        <NetWorthEntryPage />
                    </LegacyPage>
                ),
            },
            // CP11 makes the Record month page.
            { path: "net-worth/record", element: <Navigate to="/net-worth" replace /> },
            {
                path: "accounts",
                element: (
                    <LegacyPage>
                        <AccountsPage />
                    </LegacyPage>
                ),
            },
            // CP9 makes the Household page. Until then the people editor is on the Accounts page.
            { path: "household", element: <Navigate to="/accounts" replace /> },
            {
                path: "audit-log",
                element: (
                    <LegacyPage>
                        <AuditLogPage />
                    </LegacyPage>
                ),
            },
            {
                path: "admin",
                element: (
                    <LegacyPage>
                        <AdminToolsPage />
                    </LegacyPage>
                ),
            },

            // The kit gallery, only in dev. It loads in its own chunk.
            ...(IS_DEV
                ? [
                      {
                          path: "kit",
                          lazy: async () => ({ Component: (await import("../features/kit/KitPage")).default }),
                      },
                  ]
                : []),

            // The old paths.
            { path: "budget", element: <RedirectWithQuery to="/allocations" /> },
            { path: "categories", element: <RedirectWithQuery to="/allocations?view=arrange" /> },
            { path: "upload", element: <RedirectWithQuery to="/transactions/import" /> },

            { path: "*", element: <Navigate to="/" replace /> },
        ],
    },
];
