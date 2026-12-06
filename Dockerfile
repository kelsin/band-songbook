# Band Songbook: Node server + built PWA + LilyPond in one image.
# Listens on port 3000; all data (song files, renders, SQLite) lives in the /data volume.

FROM node:24-bookworm-slim AS build
# python3/make/g++ build better-sqlite3 if no prebuilt binary matches.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@11.12.0 --activate
WORKDIR /src
COPY . .
RUN CI=1 pnpm install --frozen-lockfile
RUN pnpm --filter @songbook/web build && pnpm --filter @songbook/server build
# Production node_modules for the server bundle (its npm dependencies stay external).
RUN CI=1 pnpm --filter @songbook/server deploy --legacy --prod /out

FROM node:24-bookworm-slim
# lilypond: Debian bookworm ships 2.24. util-linux provides /usr/bin/prlimit, which
# LILYPOND_REQUIRE_LIMITS=1 needs. tini reaps LilyPond processes killed on timeout.
RUN apt-get update && apt-get install -y --no-install-recommends lilypond util-linux tini \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    LILYPOND_REQUIRE_LIMITS=1 \
    LILYPOND_CONCURRENCY=2 \
    SONGBOOK_DATA_DIR=/data \
    SONGBOOK_WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/packages/server/dist ./dist
COPY --from=build /src/packages/web/build ./web
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.mjs"]
