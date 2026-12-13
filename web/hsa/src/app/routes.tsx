import { Navigate, type RouteObject } from "react-router";
import { SIGN_IN_PATH } from "@corderohq/shared/auth";
import CallbackPage from "@corderohq/shared/pages/CallbackPage";
import RequireAuth from "@corderohq/shared/pages/RequireAuth";
import SignInPage from "@corderohq/shared/pages/SignInPage";
import AppShell from "@corderohq/shared/shell/AppShell";
import type { NavSection } from "@corderohq/shared/shell/SidebarNav";
import DriftPage from "../features/drift/DriftPage";
import LedgerPage from "../features/ledger/LedgerPage";
import UploadPage from "../features/upload/UploadPage";

const _SECTIONS: NavSection[] = [
    {
        items: [
            { label: "Ledger", to: "/", end: true },
            { label: "Upload Receipt", to: "/upload" },
            { label: "Drift Detector", to: "/drift" },
        ],
    },
];

export const ROUTES: RouteObject[] = [
    // The sign-in page and the callback of the Cognito hosted page are outside the app shell.
    { path: SIGN_IN_PATH, element: <SignInPage /> },
    { path: "/callback", element: <CallbackPage /> },
    {
        element: <RequireAuth />,
        children: [
            {
                element: <AppShell appId="hsa" sections={_SECTIONS} />,
                children: [
                    { index: true, element: <LedgerPage /> },
                    { path: "upload", element: <UploadPage /> },
                    { path: "drift", element: <DriftPage /> },
                    { path: "*", element: <Navigate to="/" replace /> },
                ],
            },
        ],
    },
];
