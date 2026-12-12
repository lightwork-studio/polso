# syntax=docker/dockerfile:1
# The Polso server as a container image. Build it from the repository root:
#
#   docker build -f apps/server/Dockerfile -t polso-server .
#
# The first stage bundles the server into one file with the esbuild version in the lockfile; the
# image holds that file and Node, nothing else. Bundling runs on the build machine's own platform
# and produces plain JavaScript, so one build serves every platform the base image has.

ARG NODE_IMAGE=node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
RUN corepack enable pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY packages/mcp ./packages/mcp
COPY apps/server ./apps/server
# Only the server's own dependencies, and no install scripts.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @polso/server \
  && pnpm --filter @polso/server bundle \
  && mkdir /data

FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Polso server" \
      org.opencontainers.image.description="Self-hosted Polso server: a copy of your Apple Health data for your agents, over MCP" \
      org.opencontainers.image.source="https://github.com/lightwork-studio/polso" \
      org.opencontainers.image.licenses="AGPL-3.0-only AND MPL-2.0"
COPY --from=build --chmod=0755 /src/apps/server/dist/polso-server.mjs /usr/local/bin/polso-server
# The server is AGPL-3.0-only; the bundled shared package (packages/mcp) is MPL-2.0.
COPY LICENSE.md /usr/share/doc/polso-server/
COPY LICENSES/AGPL-3.0-only.txt LICENSES/MPL-2.0.txt /usr/share/doc/polso-server/LICENSES/
# The data directory belongs to the image's unprivileged node user, and the server makes it private
# (0700) when it starts. A named volume mounted here
# takes that owner; a host directory needs it too (uid 1000).
COPY --from=build --chown=node:node /data /data
# SQLite spills big sorts and index builds (a migration, say) to temporary files. Keep them on the
# data volume, so they work and stay private when the container's own files are read-only.
ENV POLSO_DATA=/data \
    POLSO_HOST=0.0.0.0 \
    POLSO_PORT=8788 \
    SQLITE_TMPDIR=/data
USER node
VOLUME /data
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.POLSO_PORT}/pair`,{method:'HEAD'}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["polso-server"]
CMD ["serve"]
