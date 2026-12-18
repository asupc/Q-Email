# Stage 1: Build React + Tailwind frontend
FROM node:20-bookworm-slim AS web-builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts tailwind.config.js postcss.config.js ./
COPY src ./src
RUN npm run build

# Stage 2: Build pure-Rust q-email-server (zero OpenSSL C deps)
FROM rust:1.83-bookworm AS server-builder
WORKDIR /app
COPY crates ./crates
RUN cargo build --release --manifest-path crates/q-email-server/Cargo.toml

# Stage 3: Minimal runtime image (non-root)
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 qemail
WORKDIR /app
COPY --from=server-builder /app/crates/q-email-server/target/release/q-email-server /usr/local/bin/q-email-server
COPY --from=web-builder /app/dist /app/dist
RUN mkdir -p /data && chown -R qemail:qemail /app /data

USER qemail
ENV Q_EMAIL_BIND=0.0.0.0:8787 \
    Q_EMAIL_DATA_DIR=/data \
    Q_EMAIL_STATIC_DIR=/app/dist \
    Q_EMAIL_POLL_SECS=300
EXPOSE 8787
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/q-email-server"]
