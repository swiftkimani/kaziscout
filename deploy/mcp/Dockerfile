# The hosted KaziScout MCP server. Build from the repository root:
#   docker build -f deploy/mcp/Dockerfile -t kaziscout-mcp .
# Everything a person stores lives in the /data volume; the image itself is read-only at run time.
FROM node:24-slim

WORKDIR /app
RUN corepack enable

# Dependencies first, so code changes do not reinstall them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter @kaziscout/server

COPY server/tsconfig.json server/tsconfig.build.json server/
COPY server/scripts server/scripts
COPY server/data server/data
COPY server/src server/src
COPY server/assets server/assets
# The sign-in page reuses the web app's design tokens and brand mark.
COPY web/src/styles/tokens.css web/src/styles/tokens.css
COPY web/public/favicon.svg web/public/favicon.svg
RUN pnpm --filter @kaziscout/server build

ENV NODE_ENV=production \
    CLERK_TELEMETRY_DISABLED=1 \
    MCP_HOST=0.0.0.0 \
    MCP_PORT=8790 \
    MCP_DATA_DIR=/data
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8790

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8790/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server/dist/mcp-main.js"]
