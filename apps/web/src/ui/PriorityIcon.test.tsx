import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../app/providers";
import { makeTheme } from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import { FlameIcon, PriorityHighIcon, PriorityUrgentIcon } from "./icons";
import { PriorityIcon } from "./PriorityIcon";

const markup = (node: React.ReactElement) =>
	render(node).container.querySelector("svg")?.innerHTML;

function shown(priority: "urgent" | "high") {
	return (
		<Providers>
			<span data-testid="host">
				<PriorityIcon priority={priority} size={14} />
			</span>
		</Providers>
	);
}

describe("PriorityIcon", () => {
	it("draws today's icons in the secondary text color until the theme says otherwise", async () => {
		installFakeApi();
		const expected = markup(<PriorityUrgentIcon />);
		const { container } = render(shown("urgent"));
		const svg = container.querySelector("svg");
		expect(svg?.innerHTML).toBe(expected);
		expect(svg).toHaveAttribute("aria-hidden", "true");
		expect(svg?.style.getPropertyValue("--priority-color")).toBe("");
	});

	it("draws the icon and the palette color the installation configured", async () => {
		installFakeApi({
			theme: makeTheme({
				priorities: {
					urgent: { color: "red", icon: "flame" },
					high: { color: null, icon: "bars-3" },
					medium: { color: null, icon: "bars-2" },
					low: { color: null, icon: "bars-1" },
					none: { color: null, icon: "dash" },
				},
			}),
		});
		const flame = markup(<FlameIcon />);
		const { container } = render(shown("urgent"));
		await waitFor(() =>
			expect(container.querySelector("svg")?.innerHTML).toBe(flame),
		);
		expect(
			container
				.querySelector("svg")
				?.style.getPropertyValue("--priority-color"),
		).toBe("var(--color-red)");
		expect(screen.getByTestId("host").querySelectorAll("svg")).toHaveLength(1);
	});

	it("keeps the other priorities as they were", async () => {
		installFakeApi({
			theme: makeTheme({
				priorities: {
					urgent: { color: "red", icon: "flame" },
					high: { color: "amber", icon: "bars-3" },
					medium: { color: null, icon: "bars-2" },
					low: { color: null, icon: "bars-1" },
					none: { color: null, icon: "dash" },
				},
			}),
		});
		const high = markup(<PriorityHighIcon />);
		const { container } = render(shown("high"));
		await waitFor(() =>
			expect(
				container
					.querySelector("svg")
					?.style.getPropertyValue("--priority-color"),
			).toBe("var(--color-amber)"),
		);
		expect(container.querySelector("svg")?.innerHTML).toBe(high);
	});
});
