# Multi-stage build for efficient container size
FROM node:26.12.1-alpine@sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797 AS builder

# Build arguments
ARG VERSION="unknown"
ARG COMMIT_SHA="unknown"
ARG BUILD_DATE="unknown"

# Set working directory
WORKDIR /app

# Copy package files, the fail-closed .npmrc and the vendored @wyre-* tarballs
# (vendor/wyre/), so npm ci needs no registry access or token.
# (--ignore-scripts prevents 'prepare' from running before source is copied)
COPY package*.json .npmrc ./
COPY vendor/ ./vendor/
RUN npm ci --ignore-scripts && \n    npm audit signatures --@wyre-technology:registry=https://registry.npmjs.org/ --@wyre-ai:registry=https://registry.npmjs.org/

# Copy source code
COPY . .

# Build the application
RUN npm run build

# Prune dev dependencies
RUN npm prune --omit=dev && npm cache clean --force

# Production stage
FROM node:26.12.1-alpine@sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797 AS production
# Pick up Alpine security fixes published after the pinned base image was built.
RUN apk -U upgrade --no-cache

# Create a non-root user for security
RUN addgroup -g 1001 -S rocketcyber && \
    adduser -S rocketcyber -u 1001 -G rocketcyber

# Set working directory
WORKDIR /app

# Copy built application and production node_modules from builder
COPY --from=builder /app/package.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules

# Create logs directory
RUN mkdir -p /app/logs && chown -R rocketcyber:rocketcyber /app

# Switch to non-root user
USER rocketcyber

# Expose port
EXPOSE 8080

# Health check against the actual HTTP endpoint
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1

# 0.0.0.0 is the in-container bind. Startup still refuses to listen without a
# real CONDUIT_S2S_SECRET. MCP_ALLOW_INSECURE_DEV=1 forces 127.0.0.1 even if
# this host is set.
ENV NODE_ENV=production
ENV LOG_LEVEL=info
ENV LOG_FORMAT=json
ENV MCP_TRANSPORT=http
ENV MCP_HTTP_PORT=8080
ENV MCP_HTTP_HOST=0.0.0.0
# Kept at env (the fork's existing default). Deployments set AUTH_MODE explicitly.
ENV AUTH_MODE=env

# Define volume for logs
VOLUME ["/app/logs"]

# Start the application directly (HTTP transport doesn't need the stdio wrapper)
CMD ["node", "dist/index.js"]

# Build arguments for runtime
ARG VERSION="unknown"
ARG COMMIT_SHA="unknown"
ARG BUILD_DATE="unknown"

# Labels for metadata
LABEL maintainer="engineering@wyre.ai"
LABEL version="${VERSION}"
LABEL description="RocketCyber MCP Server - Model Context Protocol server for RocketCyber Managed SOC"
LABEL org.opencontainers.image.title="rocketcyber-mcp"
LABEL org.opencontainers.image.description="Model Context Protocol server for RocketCyber Managed SOC integration"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.revision="${COMMIT_SHA}"
LABEL org.opencontainers.image.source="https://github.com/WYRE-AI/rocketcyber-mcp"
LABEL org.opencontainers.image.documentation="https://github.com/WYRE-AI/rocketcyber-mcp/blob/main/README.md"
LABEL org.opencontainers.image.url="https://github.com/WYRE-AI/rocketcyber-mcp/pkgs/container/rocketcyber-mcp"
LABEL org.opencontainers.image.vendor="Wyre Technology"
LABEL org.opencontainers.image.licenses="Apache-2.0"
LABEL io.modelcontextprotocol.server.name="io.github.WYRE-AI/rocketcyber-mcp"
