import "@cactusdeck/pulso-shared/src/zodConfig";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-ext-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-ext-400.css";
import "./styles/tokens.css";
import "./styles/global.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { activateInitialLocale } from "./i18n";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

// The dictionary must be ready before the first paint so no key ever shows.
activateInitialLocale().then((ok) => {
	if (!ok) {
		// Nothing can be translated: a static bilingual line beats a blank page.
		root.textContent =
			"No se pudo cargar la aplicación. Recarga la página. / The app could not be loaded. Reload the page.";
		return;
	}
	createRoot(root).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
});
