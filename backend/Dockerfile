FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY contracts/package.json contracts/package-lock.json contracts/
RUN npm --prefix contracts ci
COPY contracts/ contracts/
RUN npm --prefix contracts run build

COPY backend/package.json backend/package-lock.json backend/
RUN npm --prefix backend ci
COPY backend/ backend/
RUN npm --prefix backend run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git python3 ripgrep zip unzip \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g @openai/codex@0.173.0 \
  && codex --version

COPY --from=builder /app/contracts/package.json /app/contracts/package.json
COPY --from=builder /app/contracts/dist /app/contracts/dist

COPY --from=builder /app/backend/package.json /app/backend/package-lock.json /app/backend/
RUN npm --prefix /app/backend ci --omit=dev
COPY --from=builder /app/backend/dist /app/backend/dist

RUN mkdir -p /data && chown -R node:node /data /app

USER node

ENV NODE_ENV=production \
    BACKEND_HOST=0.0.0.0 \
    BACKEND_PORT=3001 \
    DATA_DIR=/data

EXPOSE 3001

HEALTHCHECK --interval=10s --timeout=5s --start-period=8s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/backend/dist/main.js"]
