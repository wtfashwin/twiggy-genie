# syntax=docker/dockerfile:1
# Debian-based (glibc) so the prebuilt native modules (@node-rs/argon2, PGlite's WASM, sharp) install without a compiler.
FROM node:24-bookworm-slim AS base
# COREPACK_HOME sits outside root's home. pnpm 12 downloads its binary on first run, so that
# happens here at build time and not as the non-root user.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate && pnpm --version && chmod -R a+rX /opt/corepack
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The build reads no secrets and does not open the database.
RUN pnpm build

FROM base AS run
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app /app
# The dataset cache: /app itself stays root's, so the non-root user gets this one writable folder.
RUN install -d -o node -g node /app/.data
USER node
EXPOSE 3000
# Each start migrates the database, upserts the catalogue and fills missing H3 cells (all idempotent), then serves.
# A failed setup stops the container instead of serving on an old schema.
CMD ["sh", "-c", "pnpm -s db:setup && exec pnpm start"]
