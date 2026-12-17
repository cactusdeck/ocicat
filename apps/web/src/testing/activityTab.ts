import { fireEvent, screen } from "@testing-library/react";

/**
 * Brings up the task's «Actividad» tab (comments and history together): the task opens on
 * «Comentarios», which holds comments only.
 */
export async function showActivity() {
	fireEvent.click(
		await screen.findByRole("tab", { name: /^(Actividad|Activity)$/ }),
	);
}
