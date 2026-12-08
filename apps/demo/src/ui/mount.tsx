// The demo's own controls, in a root of their own next to the app's: the app
// is not changed to hold them.
import { createRoot } from "react-dom/client";
import { DemoBar } from "./DemoBar";
import "./demo.css";

export function mountDemoUi({ persistent }: { persistent: boolean }): void {
	const host = document.createElement("div");
	host.id = "demo-ui";
	document.body.append(host);
	createRoot(host).render(<DemoBar persistent={persistent} />);
}
