import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { themedQueries } from "../testing/themedQueries";
import { OCICAT_CAT } from "./BrandMark";
import { LOADING_PIECES, LOADING_SEAL, LoadingMark } from "./LoadingMark";

beforeAll(() => activateLocale("es"));

type Point = readonly [number, number];

function parse(points: string): Point[] {
	return points
		.trim()
		.split(/\s+/)
		.map((pair) => {
			const [x, y] = pair.split(",").map(Number);
			return [x ?? Number.NaN, y ?? Number.NaN] as const;
		});
}

/** Even-odd ray casting. */
function inside(polygon: Point[], [x, y]: Point): boolean {
	let result = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [xi, yi] = polygon[i] as Point;
		const [xj, yj] = polygon[j] as Point;
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
			result = !result;
	}
	return result;
}

function distanceToSegment([px, py]: Point, [ax, ay]: Point, [bx, by]: Point) {
	const dx = bx - ax;
	const dy = by - ay;
	const lengthSquared = dx * dx + dy * dy;
	const t =
		lengthSquared === 0
			? 0
			: Math.max(
					0,
					Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared),
				);
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function nearAnEdge(polygons: Point[][], p: Point, tolerance: number) {
	return polygons.some((polygon) =>
		polygon.some(
			(a, i) =>
				distanceToSegment(p, a, polygon[(i + 1) % polygon.length] as Point) <
				tolerance,
		),
	);
}

/** How far each cheek reaches past the middle of the muzzle, under the other one. */
const MUZZLE_OVERLAP = 0.3;

const mark = OCICAT_CAT.map(parse);
const pieces = LOADING_PIECES.map(parse);

describe("LoadingMark", () => {
	it("its five pieces cover exactly the cat of the brand mark", () => {
		expect(pieces).toHaveLength(5);
		let checked = 0;
		for (let xi = 0; xi <= 240; xi++) {
			for (let yi = 0; yi <= 240; yi++) {
				const p: Point = [xi / 10, yi / 10];
				if (nearAnEdge([...mark, ...pieces], p, 0.02)) continue;
				const inMark = mark.some((polygon) => inside(polygon, p));
				const holders = pieces.filter((polygon) => inside(polygon, p));
				// The two cheeks overlap on purpose in a band down the middle of the muzzle.
				const inBand = Math.abs(p[0] - 12) < MUZZLE_OVERLAP;
				if (inBand && holders.length === 2)
					expect(holders, `point ${p}`).toEqual([pieces[3], pieces[4]]);
				else expect(holders.length, `point ${p}`).toBeLessThanOrEqual(1);
				expect(holders.length > 0, `point ${p}`).toBe(inMark);
				checked++;
			}
		}
		expect(checked).toBeGreaterThan(50_000);
	});

	it("the cheeks overlap down the middle of the muzzle, so no gap shows while the second lands", () => {
		const [, , , left, right] = pieces as [
			Point[],
			Point[],
			Point[],
			Point[],
			Point[],
		];
		for (let y = 12.7; y < 19.9; y += 0.1) {
			expect(inside(left, [12 + MUZZLE_OVERLAP - 0.02, y]), `left ${y}`).toBe(
				true,
			);
			expect(inside(right, [12 - MUZZLE_OVERLAP + 0.02, y]), `right ${y}`).toBe(
				true,
			);
		}
	});

	it("every corner of the mark is a corner of a piece", () => {
		const corners = new Set(pieces.flat().map(([x, y]) => `${x},${y}`));
		for (const [x, y] of mark.flat()) expect(corners).toContain(`${x},${y}`);
	});

	it("draws the tile and the five pieces in the accent colors", () => {
		const { container } = render(<LoadingMark />, {
			wrapper: themedQueries().wrapper,
		});
		const rects = container.querySelectorAll("rect");
		expect(rects).toHaveLength(1);
		const tile = rects[0] as SVGRectElement;
		expect(tile).toHaveAttribute("fill", "currentColor");
		const colored = tile.closest<HTMLElement | SVGElement>("[style]");
		expect(colored?.style.color).toBe("var(--accent)");
		const polygons = [...container.querySelectorAll("polygon")];
		expect(polygons.map((p) => p.getAttribute("points"))).toEqual([
			...LOADING_PIECES,
		]);
		for (const p of polygons)
			expect(p).toHaveAttribute("fill", "var(--accent-contrast)");
	});

	it("seals the finished mark with the brand mark in one shape, over the pieces", () => {
		expect(LOADING_SEAL).toBe(
			OCICAT_CAT.map((points) => `M${points}Z`).join(""),
		);
		const { container } = render(<LoadingMark />, {
			wrapper: themedQueries().wrapper,
		});
		const svg = container.querySelector("svg") as SVGSVGElement;
		const seal = svg.lastElementChild;
		expect(seal?.tagName).toBe("path");
		expect(seal).toHaveAttribute("d", LOADING_SEAL);
		expect(seal).toHaveAttribute("fill", "var(--accent-contrast)");
	});

	it("starts at the moment of the loop the boot mark of index.html is at", () => {
		const root = document.createElement("div");
		root.innerHTML = "<svg data-boot-mark></svg>";
		const boot = root.firstElementChild as Element;
		// 300 ms of delay, then 2 loops and 500 ms.
		Object.assign(boot, {
			getAnimations: () => [{ currentTime: 300 + 3600 + 500 }],
		});
		document.body.append(root);
		const { container } = render(<LoadingMark />, {
			wrapper: themedQueries().wrapper,
		});
		root.remove();
		const svg = container.querySelector("svg") as SVGSVGElement;
		expect(svg.style.getPropertyValue("--loading-offset")).toBe("-500ms");
		const { container: later } = render(<LoadingMark />, {
			wrapper: themedQueries().wrapper,
		});
		const fresh = later.querySelector("svg") as SVGSVGElement;
		expect(fresh.style.getPropertyValue("--loading-offset")).toBe("");
	});

	it("says it is loading, once", () => {
		const { unmount } = render(<LoadingMark />, {
			wrapper: themedQueries().wrapper,
		});
		expect(screen.getAllByRole("status")).toHaveLength(1);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
		unmount();
		const { container } = render(<LoadingMark decorative />, {
			wrapper: themedQueries().wrapper,
		});
		expect(screen.queryByRole("status")).toBeNull();
		expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
	});
});
