import { Navigate, useSearchParams, type RouteObject } from "react-router";
import { IS_DEV } from "../dev";
import AccountsPage from "../features/accounts/AccountsPage";
import AllocationsPage from "../features/allocations/AllocationsPage";
import ImportPage from "../features/import/ImportPage";
import HouseholdPage from "../features/household/HouseholdPage";
import IncomePage from "../features/income/IncomePage";
import NetWorthPage from "../features/networth/NetWorthPage";
import SummaryPage from "../features/summary/SummaryPage";
import TransactionsPage from "../features/transactions/TransactionsPage";
import AdminToolsPage from "../pages/AdminToolsPage";
import AuditLogPage from "../pages/AuditLogPage";
import NetWorthEntryPage from "../pages/NetWorthEntryPage";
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
            { path: "income", element: <IncomePage /> },
            { path: "transactions", element: <TransactionsPage /> },
            { path: "transactions/import", element: <ImportPage /> },
            { path: "net-worth", element: <NetWorthPage /> },
            // CP12 makes the new Record month page. Until then the old entry page is here.
            {
                path: "net-worth/record",
                element: (
                    <LegacyPage>
                        <NetWorthEntryPage />
                    </LegacyPage>
                ),
            },
            { path: "accounts", element: <AccountsPage /> },
            { path: "household", element: <HouseholdPage /> },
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
