// The e2e against a built image (the owner's release gate, G3): with OCICAT_E2E_IMAGE=<image>
// every Ocicat server of `pnpm e2e` but the license spec's is a container of that image instead
// of the server built from these sources. The image trusts only the keys it was built with, so
// the license spec, which needs the run's throwaway keys, keeps the e2e entry built from these
// sources (`IMAGE_EXCLUDED_SPECS`, pinned by scripts/e2e-image.test.mjs). Nothing is pulled:
// the image must be on this machine, and it must say (label `org.opencontainers.image.revision`,
// which release.yml sets) that it was built from the commit these sources are at, e2e/ aside.
// Containers and volumes carry the run's label and go with it (`docker rm -f -v`).
//
// How a container is reached and reaches back (the mail, webhook and MCP specs run receivers
// on this machine's loopback): Docker Desktop publishes the server's port on 127.0.0.1 and the
// server reaches the loopback as `host.docker.internal`; a Linux engine runs it on the host's
// network, where the loopback is the same. OCICAT_E2E_IMAGE_NETWORK=bridge|host overrides it.
import { spawnSync } from "node:child_process";
import { PRODUCT } from "../scripts/product.mjs";

/** What a spec run on the image cannot do, and why each is left to the e2e entry. */
export const IMAGE_EXCLUDED_SPECS = Object.freeze([
	// Activates a module and a license key signed with the run's throwaway pairs; the image
	// trusts only its own (production) keys, and no trust variable ever goes into it.
	"license.spec.ts",
]);

/** The label of the image's commit (docker/build-push-action in release.yml). */
export const REVISION_LABEL = "org.opencontainers.image.revision";
/** The label every container and volume of a run carries (its value: the run's id). */
export const RUN_LABEL = "ocicat.e2e.run";

/** The image of OCICAT_E2E_IMAGE, or null when the e2e runs the server built here. */
export function imageOf(env = process.env) {
	const image = env.OCICAT_E2E_IMAGE?.trim();
	return image ? image : null;
}

/**
 * The network of the run's containers: `bridge` on Docker Desktop (no host network there by
 * default), `host` on a Linux engine; `asked` (OCICAT_E2E_IMAGE_NETWORK) wins. `serverHost` is
 * the name a server in the container gives this machine's loopback.
 */
export function networkFor({ desktop, asked }) {
	const mode = asked?.trim() || (desktop ? "bridge" : "host");
	if (mode !== "bridge" && mode !== "host")
		throw new Error(
			`OCICAT_E2E_IMAGE_NETWORK=${mode}: use bridge or host (unset: bridge on Docker Desktop, host elsewhere).`,
		);
	return {
		mode,
		serverHost: mode === "bridge" ? "host.docker.internal" : "127.0.0.1",
	};
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `url` as a server in a container reaches it: a loopback host becomes `serverHost`. */
export function fromServer(url, serverHost) {
	const parsed = new URL(url);
	if (!LOOPBACK.has(parsed.hostname)) return url;
	parsed.hostname = serverHost;
	return parsed.toString();
}

/**
 * `docker run` for one Ocicat of the run, detached: on `port` (published on the loopback in
 * `bridge`), its data in `volume` (a named one kept between starts) or else in the image's own
 * anonymous one, and the environment named in `env` (values come from the docker command's own
 * environment, so a database password is never on a command line).
 */
export function containerArgs({
	image,
	name,
	port,
	network,
	run,
	volume,
	env,
}) {
	return [
		"run",
		"-d",
		"--name",
		name,
		"--label",
		`${RUN_LABEL}=${run}`,
		...(network === "host"
			? ["--network", "host"]
			: [
					"-p",
					`127.0.0.1:${port}:${port}`,
					// What Docker Desktop has already; a Linux engine asked for `bridge` needs it.
					"--add-host",
					"host.docker.internal:host-gateway",
				]),
		...(volume ? ["-v", `${volume}:/data`] : []),
		...[...env].sort().flatMap((key) => ["-e", key]),
		image,
	];
}

/** The environment a container of the run gets, besides its image's own. */
export function containerEnv({ port, databaseUrl, serverHost, extra = {} }) {
	return {
		...extra,
		PORT: String(port),
		OCICAT_PUBLIC_URL: `http://localhost:${port}`,
		OCICAT_DATABASE_URL: databaseUrl ? fromServer(databaseUrl, serverHost) : "",
	};
}

function docker(args, options = {}) {
	return spawnSync("docker", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		...options,
	});
}

/** Whether the engine is Docker Desktop's. */
export function onDockerDesktop() {
	const info = docker(["info", "--format", "{{.OperatingSystem}}"]);
	return info.status === 0 && info.stdout.includes("Docker Desktop");
}

/**
 * The release gate runs on the published image only: `ghcr.io/cactusdeck/ocicat@sha256:…`, a
 * reference no later `docker tag` or pull can point elsewhere (and `checkPublished` then finds
 * that digest among the image's registry digests: pulled, not built here). A local rehearsal
 * (`local`, OCICAT_E2E_IMAGE_LOCAL=1) takes a local build by Id, digest or tag, and the run then
 * names the Id it found.
 */
export function checkReference(image, { local = false } = {}) {
	if (local) return;
	if (
		new RegExp(
			`^${PRODUCT.image.replaceAll(".", "\\.")}@sha256:[0-9a-f]{64}$`,
		).test(image)
	)
		return;
	throw new Error(
		`OCICAT_E2E_IMAGE=${image}: the release gate runs on the published image, by digest (${PRODUCT.image}@sha256:…, pulled first). A local build (an Id, a tag) is only for a rehearsal: OCICAT_E2E_IMAGE_LOCAL=1.`,
	);
}

/** Refuses (unless `local`) a published reference whose digest is not one the image was pulled by. */
export function checkPublished(image, digests, { local = false } = {}) {
	if (local) return;
	if (!digests.includes(image))
		throw new Error(
			`${image} is not among the image's registry digests (${digests.join(", ") || "none: a local build"}): docker pull it from the registry.`,
		);
}

/**
 * Refuses an image that is not on this machine, says no commit, or was built from other sources
 * than these (`root`, the e2e/ folder aside: a fix to a spec reruns the gate on the same image).
 * Returns its commit, its Id (what the run's containers start from) and its registry digests.
 */
export function checkImage(image, root) {
	const inspected = docker([
		"image",
		"inspect",
		"--format",
		`{{.Id}} {{json .RepoDigests}} {{ index .Config.Labels "${REVISION_LABEL}" }}`,
		image,
	]);
	if (inspected.status !== 0)
		throw new Error(
			`OCICAT_E2E_IMAGE=${image} is not on this machine (nothing is pulled here): docker pull it first.`,
		);
	const [id = "", digestsJson = "null", revision = ""] = inspected.stdout
		.trim()
		.split(" ");
	const digests = JSON.parse(digestsJson) ?? [];
	if (!/^[0-9a-f]{40}$/.test(revision))
		throw new Error(
			`${image} has no ${REVISION_LABEL} label: the e2e cannot tell which sources it was built from (release.yml sets it; a local build: --label ${REVISION_LABEL}=$(git rev-parse HEAD)).`,
		);
	const git = (args) =>
		spawnSync("git", ["-C", root, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
	if (git(["cat-file", "-e", `${revision}^{commit}`]).status !== 0)
		throw new Error(
			`${image} was built from ${revision}, which this repository does not have.`,
		);
	const changed = git([
		"diff",
		"--name-only",
		revision,
		"--",
		".",
		":(exclude)e2e",
	]);
	if (changed.status !== 0)
		throw new Error(`git diff against ${revision} failed.`);
	const files = changed.stdout.split("\n").filter(Boolean);
	if (files.length > 0)
		throw new Error(
			`${image} was built from ${revision}, and these sources differ from it outside e2e/ (${files.length}): ${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""}. Check out that commit.`,
		);
	return { revision, id, digests };
}

/** Refuses a container of the image outside a run of e2e/run.mjs, which checks the image first. */
export function assertRun(env = process.env) {
	if (!env.OCICAT_E2E_RUN)
		throw new Error(
			"OCICAT_E2E_IMAGE is set but this is not a run of e2e/run.mjs: run `node e2e/run.mjs e2e/playwright.config.ts` (or pnpm e2e), which checks the image and removes its containers.",
		);
}

/** Removes every container and volume of run `run` (`docker rm -f -v`); quiet when none. */
export function removeRun(run) {
	const filter = ["--filter", `label=${RUN_LABEL}=${run}`];
	const containers = docker(["ps", "-aq", ...filter]).stdout?.split("\n");
	for (const id of containers?.filter(Boolean) ?? [])
		docker(["rm", "-f", "-v", id]);
	const volumes = docker(["volume", "ls", "-q", ...filter]).stdout?.split("\n");
	for (const name of volumes?.filter(Boolean) ?? [])
		docker(["volume", "rm", "-f", name]);
}

/** Starts a container (`containerArgs`) with `values` as the docker command's environment. */
export function startContainer(args, values) {
	const started = docker(args, { env: { ...process.env, ...values } });
	if (started.status !== 0)
		throw new Error(
			`docker run of the image failed: ${started.stderr.trim().split("\n").at(-1)}`,
		);
}

/** SIGTERM and up to `seconds` to stop (`docker stop`), then the container is removed with its anonymous volumes. */
export function stopContainer(name, seconds = 15) {
	docker(["stop", "--time", String(seconds), name]);
	docker(["rm", "-f", "-v", name]);
}

/** A named volume of the run, labelled so `removeRun` takes it too. */
export function createVolume(name, run) {
	const made = docker([
		"volume",
		"create",
		"--label",
		`${RUN_LABEL}=${run}`,
		name,
	]);
	if (made.status !== 0)
		throw new Error(`docker volume create failed: ${made.stderr.trim()}`);
}

export function removeVolume(name) {
	docker(["volume", "rm", "-f", name]);
}

/** The container's output so far (for a server that did not start). */
export function containerLogs(name) {
	const logs = docker(["logs", "--tail", "40", name]);
	return `${logs.stdout}${logs.stderr}`.trim();
}
