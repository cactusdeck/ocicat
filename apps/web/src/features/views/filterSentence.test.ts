import type { TaskFilter } from "@cactusdeck/pulso-shared";
import { beforeEach, describe, expect, it } from "vitest";
import { activateLocale, t } from "../../i18n";
import { filterSentence, type SentenceLookups } from "./filterSentence";

const lookups: SentenceLookups = {
	statuses: new Map([["s1", { name: "Por hacer" }]]),
	people: new Map([
		["u1", { name: "Ana Pérez" }],
		["u2", { name: "Beto Ruiz" }],
	]),
	labels: new Map([["l1", { name: "Bug" }]]),
	projects: new Map([["p1", { name: "Pulso" }]]),
};
const flat = (filter: TaskFilter) =>
	filterSentence(filter, lookups, t).map((c) => ({
		field: c.field,
		label: c.label,
		op: c.op,
		values: c.values.map((v) => v.label),
	}));

describe("filterSentence", () => {
	beforeEach(async () => {
		await activateLocale("es");
	});

	it("is empty without conditions", () => {
		expect(flat({ conditions: [] })).toEqual([]);
	});

	it("names fields, operators and values in Spanish", () => {
		expect(
			flat({
				conditions: [
					{ field: "assignee", op: "is", values: ["me", "u2"] },
					{ field: "priority", op: "is_not", values: ["low"] },
					{ field: "due", op: "is", values: ["overdue", "none"] },
					{ field: "statusCategory", op: "is", values: ["started"] },
					{ field: "status", op: "is", values: ["s1"] },
					{ field: "label", op: "is", values: ["none", "l1"] },
					{ field: "project", op: "is", values: ["p1"] },
				],
			}),
		).toEqual([
			{
				field: "assignee",
				label: "asignada a",
				op: "is",
				values: ["yo", "Beto Ruiz"],
			},
			{ field: "priority", label: "prioridad", op: "is_not", values: ["Baja"] },
			{
				field: "due",
				label: "fecha límite",
				op: "is",
				values: ["vencida", "ninguna"],
			},
			{
				field: "statusCategory",
				label: "categoría del estado",
				op: "is",
				values: ["En curso"],
			},
			{ field: "status", label: "estado", op: "is", values: ["Por hacer"] },
			{
				field: "label",
				label: "etiqueta",
				op: "is",
				values: ["sin etiqueta", "Bug"],
			},
			{ field: "project", label: "proyecto", op: "is", values: ["Pulso"] },
		]);
	});

	it("speaks English with the same shape", async () => {
		await activateLocale("en");
		expect(
			flat({
				conditions: [
					{ field: "assignee", op: "is", values: ["me", "none"] },
					{ field: "priority", op: "is_not", values: ["low"] },
				],
			}),
		).toEqual([
			{
				field: "assignee",
				label: "assigned to",
				op: "is",
				values: ["me", "unassigned"],
			},
			{ field: "priority", label: "priority", op: "is_not", values: ["Low"] },
		]);
	});

	it("marks a value that no longer exists as missing, never as an id", () => {
		const [assignee] = filterSentence(
			{ conditions: [{ field: "assignee", op: "is", values: ["u1", "gone"] }] },
			lookups,
			t,
		);
		expect(assignee?.values).toEqual([
			{ id: "u1", label: "Ana Pérez", missing: false },
			{ id: "gone", label: "(no disponible)", missing: true },
		]);
	});

	it("takes 'me' and 'none' as special only where they mean something", () => {
		const sentence = filterSentence(
			{
				conditions: [
					{ field: "status", op: "is", values: ["me"] },
					{ field: "project", op: "is", values: ["none"] },
				],
			},
			lookups,
			t,
		);
		expect(sentence.map((c) => c.values[0]?.missing)).toEqual([true, true]);
	});

	it("shows '…' for names of a lookup that could not load, and '(no disponible)' only for one that did", () => {
		const down: SentenceLookups = {
			...lookups,
			people: new Map(),
			unavailable: new Set(["assignee"]),
		};
		const [a, b] = filterSentence(
			{
				conditions: [
					{ field: "assignee", op: "is", values: ["me", "u1"] },
					{ field: "label", op: "is", values: ["gone"] },
				],
			},
			down,
			t,
		);
		expect(a?.values).toEqual([
			{ id: "me", label: "yo", missing: false },
			{ id: "u1", label: "…", missing: false },
		]);
		expect(b?.values[0]).toMatchObject({
			label: "(no disponible)",
			missing: true,
		});
	});
});
