import { PROJECT_ICONS, type ProjectIcon } from "@cactusdeck/pulso-shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { IconPicker } from "./IconPicker";

function Harness({ start = "box" as ProjectIcon }) {
	const [value, setValue] = useState<ProjectIcon>(start);
	return (
		<IconPicker
			value={value}
			color="blue"
			onChange={setValue}
			aria-label="Icono"
		/>
	);
}

beforeEach(async () => {
	await activateLocale("es");
});

describe("IconPicker", () => {
	it("is a radiogroup with one named radio per project icon", () => {
		render(<Harness />);
		expect(
			screen.getByRole("radiogroup", { name: "Icono" }),
		).toBeInTheDocument();
		expect(screen.getAllByRole("radio")).toHaveLength(PROJECT_ICONS.length);
		expect(screen.getByRole("radio", { name: "Caja" })).toBeChecked();
	});

	it("moves and selects with the arrow keys", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.tab();
		await user.keyboard("{ArrowRight}");
		expect(screen.getByRole("radio", { name: "Cohete" })).toBeChecked();
		expect(screen.getByRole("radio", { name: "Cohete" })).toHaveFocus();
		await user.keyboard("{ArrowDown}{ArrowLeft}");
		expect(screen.getByRole("radio", { name: "Cohete" })).toBeChecked();
	});

	it("paints the chosen icon in the given color", () => {
		render(<Harness />);
		const chosen = screen.getByRole("radio", { name: "Caja" });
		expect(chosen.style.getPropertyValue("--c")).toBe("var(--color-blue)");
	});
});
