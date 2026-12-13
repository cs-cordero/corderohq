import "@fontsource-variable/fraunces";
import "@fontsource-variable/instrument-sans";
// Load the shared text styles before `App` loads each component style, so that a component rule wins over them.
import "@corderohq/shared/styles/type.module.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ConfigError from "@corderohq/shared/pages/ConfigError";
import { applyStoredTheme } from "@corderohq/shared/theme";
import { loadConfig } from "@corderohq/shared/config";
import "@corderohq/shared/styles/tokens.css";
import "@corderohq/shared/styles/fonts.css";
import "@corderohq/shared/styles/base.css";
import { installPressRelease } from "@corderohq/shared/ui/pressRelease";

// Set the theme before React renders, so the page does not flash in the wrong theme.
applyStoredTheme();
installPressRelease();

const root = createRoot(document.getElementById("root")!);

loadConfig()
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
