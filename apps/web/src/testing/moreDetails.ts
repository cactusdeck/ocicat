/**
 * Has the task sheet open with «Más detalles» shown, as a person who left it open would: type,
 * epic, parent, cycle, milestone, estimate, labels and custom fields are then on screen.
 */
export function keepMoreDetailsOpen() {
	localStorage.setItem("ocicat.taskMoreDetails", "open");
}
