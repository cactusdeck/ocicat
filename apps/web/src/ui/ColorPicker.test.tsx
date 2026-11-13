import { COLOR_NAMES, type ColorName } from "@cactusdeck/pulso-shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { ColorPicker } from "./ColorPicker";

function Harness({ start = "green" as ColorName }) {
	const [value, setValue] = useState<ColorName>(start);
	return <ColorPicker value={value} onChange={setValue} aria-label="Color" />;
}

beforeEach(async () => {
	await activateLocale("es");
});

describe("ColorPicker", () => {
	it("is a radiogroup with one named radio per palette color", () => {
		render(<Harness />);
		const group = screen.getByRole("radiogroup", { name: "Color" });
		expect(group).toBeInTheDocument();
		expect(screen.getAllByRole("radio")).toHaveLength(COLOR_NAMES.length);
		expect(screen.getByRole("radio", { name: "Verde" })).toBeChecked();
		expect(
			screen.getByRole("radio", { name: "Verde azulado" }),
		).not.toBeChecked();
	});

	it("only the chosen swatch is in the tab order", () => {
		render(<Harness />);
		const tabbable = screen
			.getAllByRole("radio")
			.filter((r) => r.getAttribute("tabindex") === "0");
		expect(tabbable.map((r) => r.getAttribute("aria-label"))).toEqual([
			"Verde",
		]);
	});

	it("moves and selects with the arrow keys, announcing the new color", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.tab();
		expect(screen.getByRole("radio", { name: "Verde" })).toHaveFocus();
		await user.keyboard("{ArrowRight}");
		const teal = screen.getByRole("radio", { name: "Verde azulado" });
		expect(teal).toBeChecked();
		expect(teal).toHaveFocus();
		await user.keyboard("{ArrowLeft}{ArrowLeft}");
		expect(screen.getByRole("radio", { name: "Ámbar" })).toBeChecked();
	});

	it("wraps around at both ends", async () => {
		const user = userEvent.setup();
		render(<Harness start="gray" />);
		await user.tab();
		await user.keyboard("{ArrowLeft}");
		expect(screen.getByRole("radio", { name: "Marrón" })).toBeChecked();
		await user.keyboard("{ArrowRight}");
		expect(screen.getByRole("radio", { name: "Gris" })).toBeChecked();
	});

	it("selects by click", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.click(screen.getByRole("radio", { name: "Rosa" }));
		expect(screen.getByRole("radio", { name: "Rosa" })).toBeChecked();
	});
});
