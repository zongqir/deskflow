FROM node:22-alpine AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY shared ./shared
COPY src ./src
RUN npm run build:web && find dist/assets -name '*.map' -delete

FROM golang:1.25-alpine AS go-builder
WORKDIR /src
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}

COPY backend/go.mod backend/go.sum ./
RUN go mod download

COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/desk-flow ./cmd/desk-flow

FROM alpine:3.21
LABEL org.opencontainers.image.source="https://github.com/zongqir/deskflow" \
      org.opencontainers.image.description="Mind-map keyboard flow meets freeform whiteboard — zero forms, 2x4 optical orbs, single-binary Go self-hosting." \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0"
RUN apk add --no-cache ca-certificates tzdata \
  && addgroup -g 1000 deskflow \
  && adduser -D -u 1000 -G deskflow deskflow \
  && mkdir -p /app /data \
  && chown -R 1000:1000 /app /data

WORKDIR /app
COPY --from=go-builder --chown=1000:1000 /out/desk-flow /usr/local/bin/desk-flow
COPY --from=web-builder --chown=1000:1000 /app/dist /app/dist

ENV HOST=0.0.0.0 \
    PORT=4321 \
    DESKFLOW_DATA_DIR=/data \
    DESKFLOW_DIST_DIR=/app/dist \
    DESKFLOW_ENV_FILE=/data/desk-flow.env \
    DESKFLOW_NO_SYSTEMCTL=1

USER 1000:1000
VOLUME ["/data"]
EXPOSE 4321

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["desk-flow", "healthcheck"]

ENTRYPOINT ["desk-flow"]
CMD ["serve"]
