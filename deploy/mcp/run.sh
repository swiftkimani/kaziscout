#!/usr/bin/env bash
# Starts (or replaces) the hosted KaziScout MCP container behind the server's Coolify proxy
# (Traefik), which serves HTTPS for MCP_DOMAIN with a Let's Encrypt certificate.
#
# Run on the server after building the image:
#   docker build -f deploy/mcp/Dockerfile -t kaziscout-mcp:latest .
#   MCP_DOMAIN=kazi.example.com ENV_FILE=/opt/kaziscout/mcp.env deploy/mcp/run.sh
#
# ENV_FILE holds CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY; keep it root-only (chmod 600).
set -euo pipefail

: "${MCP_DOMAIN:?Set MCP_DOMAIN, for example kazi.example.com}"
: "${ENV_FILE:?Set ENV_FILE to the file holding the CLERK_* keys}"
NAME="${NAME:-kaziscout-mcp}"
NETWORK="${NETWORK:-coolify}"

docker rm -f "$NAME" >/dev/null 2>&1 || true

# No published ports: only the proxy, on the shared network, can reach the container.
docker run -d --name "$NAME" --restart unless-stopped \
  --network "$NETWORK" \
  --env-file "$ENV_FILE" \
  -e MCP_PUBLIC_URL="https://${MCP_DOMAIN}" \
  -v kaziscout-mcp-data:/data \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 768m --pids-limit 256 \
  -l traefik.enable=true \
  -l "traefik.docker.network=${NETWORK}" \
  -l "traefik.http.routers.${NAME}.rule=Host(\`${MCP_DOMAIN}\`)" \
  -l "traefik.http.routers.${NAME}.entrypoints=https" \
  -l "traefik.http.routers.${NAME}.tls=true" \
  -l "traefik.http.routers.${NAME}.tls.certresolver=letsencrypt" \
  -l "traefik.http.routers.${NAME}-http.rule=Host(\`${MCP_DOMAIN}\`)" \
  -l "traefik.http.routers.${NAME}-http.entrypoints=http" \
  -l "traefik.http.routers.${NAME}-http.middlewares=${NAME}-https" \
  -l "traefik.http.middlewares.${NAME}-https.redirectscheme.scheme=https" \
  -l "traefik.http.services.${NAME}.loadbalancer.server.port=8790" \
  kaziscout-mcp:latest

echo "Started ${NAME} for https://${MCP_DOMAIN}"
