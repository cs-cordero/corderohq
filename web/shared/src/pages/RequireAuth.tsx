import { Navigate, Outlet, useLocation } from "react-router";
import { hasSession, SIGN_IN_PATH } from "../auth";

/** Show the app only with a session. Without one, go to the sign-in page, and come back here after it. */
export default function RequireAuth() {
    const { pathname, search } = useLocation();
    if (hasSession()) return <Outlet />;
    const params = new URLSearchParams({ next: pathname + search });
    return <Navigate to={`${SIGN_IN_PATH}?${params}`} replace />;
}
