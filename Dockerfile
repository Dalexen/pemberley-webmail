# =============================================================================
# Pemberley WebMail container image. No dependencies beyond Node itself.
# =============================================================================
# Small official Node.js image (Alpine Linux).
FROM node:22-alpine
# Run the app from /app.
WORKDIR /app
# Copy the application code (see .dockerignore for what's left out).
COPY app/ /app/
# Folders for settings, secrets and the tunnel key (mounted as volumes).
RUN mkdir -p /data /secrets /tunnel
# Webmail + admin, and the mail drop-off.
EXPOSE 8080 8081
# Ask the app whether it's healthy every 30 seconds.
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
# Start the server.
CMD ["node", "server.js"]
