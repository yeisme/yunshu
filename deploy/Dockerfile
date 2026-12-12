# Multi-stage pure-Go static build for yunshud (Zero-Knowledge E2EE Sync Hub + Optional Web Gateway)
FROM golang:1.27-alpine AS go-builder

WORKDIR /src
COPY internal/go.mod internal/go.sum internal/
COPY server/go.mod server/go.sum server/
WORKDIR /src/server
RUN go mod download

WORKDIR /src
COPY internal/ internal/
COPY server/ server/
WORKDIR /src/server
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/yunshud ./cmd/yunshud

FROM oven/bun:1-alpine AS web-builder

WORKDIR /src/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build:web && test -s /src/web/dist/index.html

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata wget \
    && adduser -D -u 10001 yunshu \
    && mkdir -p /data /opt/yunshu/web/dist \
    && chown -R yunshu:yunshu /data /opt/yunshu

COPY --from=go-builder /out/yunshud /usr/local/bin/yunshud
COPY --from=web-builder /src/web/dist /opt/yunshu/web/dist

USER yunshu
WORKDIR /data

ENV YUNSHU_DATA_DIR=/data \
    YUNSHU_LISTEN=:8787 \
    YUNSHU_ENABLE_WEB=false \
    YUNSHU_WEB_DIST=/opt/yunshu/web/dist

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/v1/healthz >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/yunshud"]
CMD ["serve", "--data-dir", "/data", "--listen", ":8787"]
