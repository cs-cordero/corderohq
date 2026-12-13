import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { ROUTES } from "./app/routes";

// A data router, because the leave guard needs `useBlocker`.
const router = createBrowserRouter(ROUTES);

export default function App() {
    return <RouterProvider router={router} />;
}
