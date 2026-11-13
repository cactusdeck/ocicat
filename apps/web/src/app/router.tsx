import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { Spinner } from "../ui";

const Home = lazy(() => import("./Home"));
// Dev-only: the condition is a build-time constant, so the gallery never reaches production.
const UiGallery = import.meta.env.DEV
	? lazy(() => import("../dev/UiGallery"))
	: null;

function Fallback() {
	return (
		<div style={{ display: "grid", placeItems: "center", minHeight: "100vh" }}>
			<Spinner size={20} />
		</div>
	);
}

export function AppRoutes() {
	return (
		<Suspense fallback={<Fallback />}>
			<Routes>
				<Route path="/" element={<Home />} />
				{UiGallery ? <Route path="/dev/ui" element={<UiGallery />} /> : null}
			</Routes>
		</Suspense>
	);
}
