FROM node:22-bookworm-slim
# ffmpeg decodes non-WAV uploads for the continuous-language-id path (Auto and two-language boards); WAV needs nothing.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NODE_ENV=production
ENV KRITT_DB=/data/kritt.sqlite
ENV KRITT_SEED_DEMO=0
# Public host defaults: Secure cookie, no self-registration, recordings on the /data volume,
# rollback-journal SQLite (safer than WAL on a network file share).
ENV KRITT_COOKIE_SECURE=1
ENV KRITT_REGISTRATION=closed
ENV KRITT_AUDIO_DIR=/data/audio
ENV KRITT_SQLITE_JOURNAL=DELETE
VOLUME ["/data"]
EXPOSE 8787
CMD ["npm", "start"]
