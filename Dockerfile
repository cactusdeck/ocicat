# Ocicat: one image with the server, the web app and the `ocicat` command line.
# Build:  docker build -t ocicat --build-arg OCICAT_VERSION=<version> .
# Run:    deploy/docker-compose.yml (with Caddy) or deploy/docker-compose.platform.yml.

# Base images by digest (the multi-platform index): a tag can move, a digest cannot.
ARG NODE_IMAGE=node:22.22.2-bookworm-slim@sha256:9f6d5975c7dca860947d3915877f85607946403fc55349f39b4bc3688448bb6e

# ---- assets: install everything and build every package, on the builder's own platform. What
# it makes is plain JavaScript (the server bundle, the web app), the same for every platform, so
# a multi-platform build makes it once instead of once per platform under emulation (QEMU), where
# the web bundle alone took over an hour.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS assets
ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
# pnpm at the version of `packageManager` in package.json.
RUN corepack enable
# Manifests first: the install layer is reused while only sources change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-bridge/package.json packages/mcp-bridge/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build && find apps/server/dist -name '*.map' -delete

# ---- build: on the image's platform, the dependencies the server runs with (some are native,
# built or downloaded for this platform), the built assets beside them, and the notices
FROM ${NODE_IMAGE} AS build
ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-bridge/package.json packages/mcp-bridge/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
COPY --from=assets /src/apps/server/dist apps/server/dist
COPY --from=assets /src/apps/web/dist apps/web/dist
# The notices of every third-party package that ships; the build fails on a license that is
# not on the list or a package with no license text. Here, not in assets: the server's
# dependencies are the ones installed for this platform.
RUN node scripts/third-party.mjs --web apps/web/dist --server apps/server/node_modules
# Only node_modules is taken from here: dist/ is git-ignored and a deploy may leave it out.
# Then what the bundle never loads goes: core and shared are inlined in dist/,
# type packages are for the editor, and the image is glibc (Debian), not musl.
# PGlite (core's test database, 26 MB) rides in through drizzle-orm's optional peer: it goes
# with every link to it, and the build fails if it is still there.
RUN pnpm --filter @ocicat/server deploy --prod --legacy /out \
	&& cd /out/node_modules \
	&& rm -rf @ocicat .pnpm/@ocicat+* .pnpm/@types+* .pnpm/@libsql+linux-*-musl@* \
	&& find . \( -name '@electric-sql' -o -name '@electric-sql+*' \) -prune -exec rm -rf {} + \
	&& if ls -d .pnpm/@electric-sql+pglite@* 2>/dev/null; then echo 'PGlite is left in the image' >&2; exit 1; fi

# ---- runtime
FROM ${NODE_IMAGE}
# No default: an image always says which version it is (the last RUN fails without it).
ARG OCICAT_VERSION
LABEL org.opencontainers.image.title="Ocicat" \
	org.opencontainers.image.description="Work boards with MCP, self-hosted" \
	org.opencontainers.image.licenses="AGPL-3.0-only" \
	org.opencontainers.image.version="${OCICAT_VERSION}" \
	org.opencontainers.image.vendor="Cactus Deck" \
	org.opencontainers.image.source="https://github.com/cactusdeck/ocicat"
# Fixed ids, so a host folder can be prepared with `chown -R 10001:10001`.
RUN groupadd --system --gid 10001 ocicat \
	&& useradd --system --uid 10001 --gid 10001 --home-dir /app --no-create-home --shell /usr/sbin/nologin ocicat \
	&& mkdir -p /data \
	&& chown ocicat:ocicat /data
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/THIRD-PARTY.txt ./THIRD-PARTY.txt
# The program's own license (AGPL-3.0) goes with it, beside the notices of what it bundles.
COPY --from=build /src/LICENSE ./LICENSE
# `ocicat backup` / `ocicat restore` (dist/cli.js has a shebang and the executable bit).
RUN test -n "${OCICAT_VERSION}" || { echo 'Build with --build-arg OCICAT_VERSION=<version>' >&2; exit 1; } \
	&& ln -s /app/dist/cli.js /usr/local/bin/ocicat
# In the environment (not only in CMD): `docker compose exec|run ocicat ocicat …` needs them too.
# glibc's allocator: two arenas instead of eight per core, and blocks of 64 KB or more (file
# chunks, exports, uploads) mapped on their own so they return to the system once freed. Without
# them the server keeps 80–100 MB more resident (`pnpm check:rss --docker`).
# V8's old space capped at 512 MB: its heap then grows by ~1.4x the live data between full
# collections. Without it, on a host with lots of memory V8 lets garbage pile up to ~4x the live
# data first; a PostgreSQL import (rows kept across round trips get promoted) reached ~300 MB.
ENV NODE_ENV=production \
	OCICAT_DATA_DIR=/data \
	OCICAT_WEB_DIR=/app/web \
	PORT=3000 \
	OCICAT_IN_DOCKER=1 \
	MALLOC_ARENA_MAX=2 \
	MALLOC_MMAP_THRESHOLD_=65536 \
	NODE_OPTIONS=--max-old-space-size=512
USER ocicat
# One volume for everything: restore swaps files/ inside it by renaming.
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# No ENTRYPOINT: `docker compose run --rm --no-deps ocicat ocicat restore …` replaces this command.
CMD ["node", "dist/main.js"]
