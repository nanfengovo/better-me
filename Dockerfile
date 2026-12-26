# Override only with a trusted registry and the same digest when a local mirror is unavailable.
ARG NODE_IMAGE=node:24.15.0-bookworm-slim@sha256:4e6b70dd6cbfc88c8157ba19aa3d9f9cce6ba4703576d55459e45efcbc9c5f5d
FROM ${NODE_IMAGE} AS build
ARG INCLUDE_NONCOMMERCIAL_SIWC=0
WORKDIR /workspace
ENV CI=true \
    TURBO_TELEMETRY_DISABLED=1

# SQLite's stable Node-API package invokes node-gyp to check its prebuild even
# when no compilation is needed. Keep its toolchain in this build stage only.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.9.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY vendor/better-me-ui/better-me-ui-0.1.0-alpha.1-c37d95b.tgz ./vendor/better-me-ui/
COPY apps/web/package.json ./apps/web/package.json
COPY apps/job-service/package.json ./apps/job-service/package.json
COPY apps/agent-host/package.json ./apps/agent-host/package.json
COPY packages/agent-contracts/package.json ./packages/agent-contracts/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/storage/package.json ./packages/storage/package.json
COPY packages/opportunities/package.json ./packages/opportunities/package.json
COPY packages/source-adapters/package.json ./packages/source-adapters/package.json
COPY extensions/siwc-local/package.json ./extensions/siwc-local/package.json
COPY extensions/siwc-react/package.json ./extensions/siwc-react/package.json
RUN pnpm install --frozen-lockfile

COPY apps/web ./apps/web
COPY apps/job-service ./apps/job-service
COPY apps/agent-host ./apps/agent-host
COPY packages/agent-contracts ./packages/agent-contracts
COPY packages/core ./packages/core
COPY packages/storage ./packages/storage
COPY packages/opportunities ./packages/opportunities
COPY packages/source-adapters ./packages/source-adapters
COPY extensions/siwc-local ./extensions/siwc-local
COPY extensions/siwc-react ./extensions/siwc-react
# Exclude optional noncommercial @siwc/* extensions by default for pure Apache-2.0 images.
RUN if [ "$INCLUDE_NONCOMMERCIAL_SIWC" != "1" ]; then rm -rf extensions/siwc-local extensions/siwc-react; fi
COPY config/geography/countries.json ./config/geography/countries.json
COPY config/geography ./config/geography
COPY config/sources/catalog.json ./config/sources/catalog.json
COPY config/geography/china-administrative/catalog.json config/geography/china-administrative/source-manifest.json config/geography/china-administrative/text-aliases.json ./config/geography/china-administrative/
COPY docker/collect-licenses.mjs ./docker/collect-licenses.mjs
COPY docker/license-overrides ./docker/license-overrides
# The container is served at /; Pages has its own /better-me/ build in CI.
# Vite chunk rendering exceeds Node's default 2 GiB heap in the build image.
RUN pnpm build --filter='!@better-me/web' \
    && NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter @better-me/web build \
    && test -s apps/web/dist/legal/geography/NOTICE.md \
    && test -s apps/web/dist/legal/geography/NATURAL-EARTH-LICENSE.md \
    && test -s apps/web/dist/legal/geography/manifest.json \
    && test -s apps/web/dist/legal/geography/dots-manifest.json \
    && node docker/collect-licenses.mjs /tmp/better-me-dependency-licenses

FROM nginx:1.30.6-alpine@sha256:970364228b1e4f932abc22d321932816782cca8a20b85a77552a7cfe9acfb3b5 AS static
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="BetterMe static workspace" \
    org.opencontainers.image.description="Local-first resume workspace; job/browser APIs require the local development service." \
    org.opencontainers.image.source="https://github.com/nanfengovo/better-me" \
    org.opencontainers.image.revision=$VCS_REF

RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/default.conf
COPY docker/nginx.conf /etc/nginx/nginx.conf
COPY docker/mime.types /etc/nginx/better-me.mime.types
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
COPY templates/licenses /usr/share/nginx/html/legal/templates/licenses
COPY templates/README.md templates/CATALOG.md templates/catalog.json /usr/share/nginx/html/legal/templates/
COPY --from=build /workspace/apps/web/src/components/templates /usr/share/nginx/html/legal/adapted-source/templates
COPY --from=build /tmp/better-me-dependency-licenses /usr/share/nginx/html/legal/dependencies
COPY docker/legal.html /usr/share/nginx/html/legal/index.html

USER nginx
EXPOSE 8080
STOPSIGNAL SIGQUIT
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:8080/healthz || exit 1

# Skip the upstream entrypoint's configuration rewrites on a read-only filesystem.
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]

# Default distribution: one local entry point for the app, Agent Host and job API.
FROM ${NODE_IMAGE} AS runtime
ARG VCS_REF=unknown
WORKDIR /workspace
ENV NODE_ENV=production BETTER_ME_DATA_DIR=/data
LABEL org.opencontainers.image.title="BetterMe local workspace" \
    org.opencontainers.image.description="Resume workspace, Agent Host and persistent job index. Local use only." \
    org.opencontainers.image.source="https://github.com/nanfengovo/better-me" \
    org.opencontainers.image.revision=$VCS_REF
COPY --chown=node:node --from=build /workspace /workspace
COPY --chown=node:node --from=build /tmp/better-me-dependency-licenses /workspace/apps/web/dist/legal/dependencies
COPY --chown=node:node templates/licenses /workspace/apps/web/dist/legal/templates/licenses
COPY --chown=node:node templates/README.md templates/CATALOG.md templates/catalog.json /workspace/apps/web/dist/legal/templates/
COPY --chown=node:node --from=build /workspace/apps/web/src/components/templates /workspace/apps/web/dist/legal/adapted-source/templates
COPY --chown=node:node docker/legal.html /workspace/apps/web/dist/legal/index.html
RUN mkdir -m 700 /data && chown node:node /data
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=10s --timeout=6s --start-period=40s --retries=3 \
    CMD node -e "const r=require('node:http').get('http://127.0.0.1:8080/healthz',{headers:{Host:'127.0.0.1:'+(process.env.BETTER_ME_PORT||8080)}},s=>{s.resume();process.exit(s.statusCode===200?0:1)});r.setTimeout(5000,()=>r.destroy());r.on('error',()=>process.exit(1))"
CMD ["node", "--import", "tsx", "apps/web/server/runtime-server.ts"]
