# Container for Hugging Face Spaces (Docker SDK) or any container host.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Hugging Face Spaces run containers as user 1000.
RUN useradd -m -u 1000 user || true
WORKDIR /app
COPY --chown=1000:1000 package.json server.js ./
RUN chown 1000:1000 /app
USER 1000

ENV NODE_ENV=production \
    DEMO_PORT=7860 \
    FFMPEG_PATH=ffmpeg \
    ALLOW_CUSTOM_API_BASE=false

EXPOSE 7860
CMD ["node", "server.js"]
