ARG NODE_IMAGE=node:22-alpine

# Stage 1: build TypeScript
FROM ${NODE_IMAGE} AS builder
ARG NPM_REGISTRY=
WORKDIR /app

COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi && npm ci

COPY tsconfig.json ./
COPY src ./src
COPY tests ./tests
RUN npm run build

# Stage 2: minimal zero-dependency runtime image
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    BIND_HOST=0.0.0.0 \
    HTTP_PORT=8080 \
    TCP_PORT=3010 \
    KCP_PORT=3020 \
    DB_PATH=/app/data/gado.db

RUN mkdir -p /app/data && chown -R node:node /app
USER node

COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/dist/src ./dist/src

VOLUME ["/app/data"]
EXPOSE 8080/tcp 3010/tcp 3020/udp

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.HTTP_PORT || 8080) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/src/index.js"]
