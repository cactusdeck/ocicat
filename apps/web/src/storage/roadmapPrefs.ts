import { ZOOMS, type Zoom } from "../features/roadmap/roadmapModel";

export type RoadmapView = "timeline" | "table";

const VIEW_KEY = "ocicat.roadmap.view";
const ZOOM_KEY = "ocicat.roadmap.zoom";

/** The view (timeline or table) the person last chose, if the browser remembered it. */
export function readRoadmapView(): RoadmapView {
	try {
		return localStorage.getItem(VIEW_KEY) === "table" ? "table" : "timeline";
	} catch {
		return "timeline";
	}
}

export function writeRoadmapView(view: RoadmapView): void {
	try {
		localStorage.setItem(VIEW_KEY, view);
	} catch {
		// the choice just will not be remembered
	}
}

export function readRoadmapZoom(): Zoom {
	try {
		const value = localStorage.getItem(ZOOM_KEY);
		return ZOOMS.find((z) => z === value) ?? "month";
	} catch {
		return "month";
	}
}

export function writeRoadmapZoom(zoom: Zoom): void {
	try {
		localStorage.setItem(ZOOM_KEY, zoom);
	} catch {
		// the choice just will not be remembered
	}
}
