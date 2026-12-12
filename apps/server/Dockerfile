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
  && mkdir -m 0700 /data

FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Polso server" \
      org.opencontainers.image.description="Self-hosted Polso server: a copy of your Apple Health data for your agents, over MCP" \
      org.opencontainers.image.source="https://github.com/lightwork-studio/polso" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build --chmod=0755 /src/apps/server/dist/polso-server.mjs /usr/local/bin/polso-server
# The data directory belongs to the image's unprivileged node user. A named volume mounted here
# takes that owner; a host directory needs it too (uid 1000).
COPY --from=build --chown=node:node /data /data
ENV POLSO_DATA=/data \
    POLSO_HOST=0.0.0.0 \
    POLSO_PORT=8788 \
    NODE_ENV=production
USER node
VOLUME /data
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.POLSO_PORT}/pair`,{method:'HEAD'}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["polso-server"]
CMD ["serve"]
