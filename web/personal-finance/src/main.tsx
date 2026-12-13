import "@fontsource-variable/fraunces";
import "@fontsource-variable/instrument-sans";
// Load the shared text styles before `App` loads each component style, so that a component rule wins over them.
import "@corderohq/shared/styles/type.module.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ConfigError from "@corderohq/shared/pages/ConfigError";
import { applyStoredTheme } from "@corderohq/shared/theme";
import { restoreSession } from "@corderohq/shared/auth";
import { loadConfig } from "@corderohq/shared/config";
import "@corderohq/shared/styles/tokens.css";
import "@corderohq/shared/styles/fonts.css";
import "@corderohq/shared/styles/base.css";
import { installPressRelease } from "@corderohq/shared/ui/pressRelease";

// Set the theme before React renders, so the page does not flash in the wrong theme.
applyStoredTheme();
installPressRelease();

const root = createRoot(document.getElementById("root")!);

// The tokens live in memory only. Before the first render, get them again from the refresh cookie, so that a
// reload or a visit from another site of the stage needs no new sign-in.
loadConfig()
    .then(restoreSession)
    .then(() => {
        root.render(
            <StrictMode>
                <App />
            </StrictMode>,
        );
    })
    .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        root.render(<ConfigError message={message} />);
    });
