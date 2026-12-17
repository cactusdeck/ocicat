import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { Providers } from "../../app/providers";
import { activateLocale, t } from "../../i18n";
import { makeStatus } from "../../testing/fixtures";
import { installFakeApi } from "../../testing/server";
import {
	PriorityHighIcon,
	PriorityLowIcon,
	PriorityMediumIcon,
	PriorityNoneIcon,
	PriorityUrgentIcon,
} from "../../ui/icons";
import { priorityOptions, statusOptions } from "./selectOptions";

const markup = (node: React.ReactElement) =>
	render(node).container.querySelector("svg")?.innerHTML;

describe("select options", () => {
	beforeEach(async () => {
		await activateLocale("es");
	});

	it("a status option carries a dot in the status's color", () => {
		const [option] = statusOptions([
			makeStatus({ id: "s9", name: "En curso", color: "amber" }),
		]);
		expect(option).toMatchObject({ value: "s9", label: "En curso" });
		const { container } = render(<div>{option?.icon}</div>);
		const dot = container.querySelector("span") as HTMLElement;
		expect(dot).toHaveAttribute("aria-hidden", "true");
		expect(dot.style.getPropertyValue("--c")).toBe("var(--color-amber)");
	});

	it("priority options carry their icons in the usual order", () => {
		installFakeApi();
		const options = priorityOptions(t);
		expect(options.map((o) => [o.value, o.label])).toEqual([
			["none", "Sin prioridad"],
			["urgent", "Urgente"],
			["high", "Alta"],
			["medium", "Media"],
			["low", "Baja"],
		]);
		const expected = [
			PriorityNoneIcon,
			PriorityUrgentIcon,
			PriorityHighIcon,
			PriorityMediumIcon,
			PriorityLowIcon,
		].map((Glyph) => markup(<Glyph />));
		const drawn = options.map(
			(o) =>
				render(<Providers>{o.icon}</Providers>).container.querySelector("svg")
					?.innerHTML,
		);
		expect(drawn).toEqual(expected);
	});
});
