import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The internal names are safe against the public registry only while every internal
// package is private and every reference to one is a workspace link: these pin that.

const root = fileURLToPath(new URL("..", import.meta.url));
const folders = ["apps", "packages"].flatMap((group) =>
	readdirSync(join(root, group)).map((name) => join(group, name)),
);
const manifests = [".", ...folders]
	.map((folder) => join(folder, "package.json"))
	.filter((path) => existsSync(join(root, path)))
	.map((path) => ({
		path,
		json: JSON.parse(readFileSync(join(root, path), "utf8")),
	}));
const dependencies = ({ json }) =>
	[
		"dependencies",
		"devDependencies",
		"peerDependencies",
		"optionalDependencies",
	].flatMap((field) => Object.entries(json[field] ?? {}));

test("every workspace package is named ocicat, @ocicat/<x> or ocicat-mcp", () => {
	assert.ok(manifests.length >= 7, "the workspace manifests were found");
	for (const { path, json } of manifests)
		assert.match(json.name, /^(ocicat|ocicat-mcp|@ocicat\/[a-z]+)$/, path);
});

// ocicat-mcp is the one package published to npm (by hand, at the launch): it is the
// only one without private: true, and it depends on no internal package.
test("every one but ocicat-mcp is private: true", () => {
	for (const { path, json } of manifests)
		if (json.name !== "ocicat-mcp") assert.equal(json.private, true, path);
});

test("ocicat-mcp is publishable and depends on no internal package", () => {
	const bridge = manifests.find(({ json }) => json.name === "ocicat-mcp");
	assert.ok(bridge, "the bridge manifest was found");
	assert.equal(bridge.json.private, undefined);
	for (const [name] of dependencies(bridge))
		assert.ok(!name.startsWith("@ocicat/"), name);
});

test("every dependency on an @ocicat/ package uses workspace:", () => {
	let found = 0;
	for (const manifest of manifests)
		for (const [name, range] of dependencies(manifest)) {
			if (!name.startsWith("@ocicat/")) continue;
			found++;
			assert.match(range, /^workspace:/, `${manifest.path}: ${name}`);
		}
	assert.ok(found > 0, "the internal dependencies were found");
});

test("ocicat-mcp has no @ocicat/ dependency and its bin is ocicat-mcp", () => {
	const bridge = manifests.find(({ json }) => json.name === "ocicat-mcp");
	assert.ok(bridge, "ocicat-mcp is a workspace package");
	assert.deepEqual(
		dependencies(bridge).filter(([name]) => name.startsWith("@ocicat/")),
		[],
	);
	assert.deepEqual(Object.keys(bridge.json.bin), ["ocicat-mcp"]);
});

test("nothing depends on a package of the cactusdeck scope", () => {
	for (const manifest of manifests)
		assert.deepEqual(
			dependencies(manifest).filter(([name]) => /^@cactusdeck\b/.test(name)),
			[],
			manifest.path,
		);
});
