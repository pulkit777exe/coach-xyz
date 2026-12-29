FROM docker.io/oven/bun:1

WORKDIR /app

COPY --chown=bun:bun package.json bun.lock* ./
RUN bun install --production --frozen-lockfile

COPY --chown=bun:bun tsconfig.json ./
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun migrations ./migrations
COPY --chown=bun:bun scripts/migrate.ts ./scripts/migrate.ts

USER bun

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || '8000') + '/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "run", "start"]
