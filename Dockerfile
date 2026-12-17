# syntax=docker/dockerfile:1

# One image for the whole panel: API, worker and the built web panel.
# The server is bundled into a single file, so the runtime only installs native modules.

FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/site/package.json apps/site/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @nocap/web build && pnpm --filter @nocap/server build

# Install only the native modules the bundle leaves external, at the exact locked version.
WORKDIR /out
RUN ARGON2_VERSION="$(node -p "require('/repo/apps/server/node_modules/@node-rs/argon2/package.json').version")" \
 && echo '{"name":"nocap","private":true,"type":"module"}' > package.json \
 && npm install --omit=dev --no-audit --no-fund "@node-rs/argon2@${ARGON2_VERSION}"

# Alpine's docker-cli-buildx 0.39.1 is built with Go 1.27.4 and golang.org/x/net 0.62.0, both with
# known high severity issues. Build the same buildx release here with a fixed Go and x/net instead.
# Drop this stage once Alpine ships a rebuilt docker-cli-buildx.
# Cross compiled on the build machine, so the arm64 release does not compile under emulation.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine AS buildx
ARG BUILDX_VERSION=v0.39.1
ARG TARGETOS
ARG TARGETARCH
ADD https://github.com/docker/buildx.git#${BUILDX_VERSION} /src
WORKDIR /src
ENV CGO_ENABLED=0 GOFLAGS=-mod=mod
RUN go get golang.org/x/net@v0.64.0 \
 && go mod tidy \
 && go mod vendor \
 && GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -mod=vendor -trimpath \
      -ldflags "-s -w -X github.com/docker/buildx/version.Version=${BUILDX_VERSION} -X github.com/docker/buildx/version.Package=github.com/docker/buildx" \
      -o /out/docker-buildx ./cmd/buildx

FROM node:22-alpine AS runtime
ARG NOCAP_VERSION=dev
ENV NODE_ENV=production \
    PORT=3000 \
    PUBLIC_DIR=/app/public \
    DATA_DIR=/app/data \
    NOCAP_VERSION=${NOCAP_VERSION}
# git clones apps; the Docker CLI (with BuildKit) builds and runs them through the Docker guard.
# Versions follow the pinned node:22-alpine base; pinning apk versions breaks on every Alpine update.
# The panel only needs node itself. npm and yarn would add hundreds of packages to keep safe.
# apk upgrade picks up Alpine fixes (such as busybox) that are newer than the node base image.
# hadolint ignore=DL3017,DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache git docker-cli \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /app/data /run/nocap-guard/panel /run/nocap-guard/proxy \
      /run/nocap-routes \
 && chown -R 1000:1000 /app/data /run/nocap-guard /run/nocap-routes
WORKDIR /app
COPY --from=buildx /out/docker-buildx /usr/libexec/docker/cli-plugins/docker-buildx
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/server/dist ./dist
COPY --from=build /repo/packages/db/drizzle ./drizzle
COPY --from=build /repo/apps/web/dist ./public

# Runs as the unprivileged node user (uid 1000).
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:3000/api/health"]
CMD ["node", "--enable-source-maps", "dist/index.js"]
