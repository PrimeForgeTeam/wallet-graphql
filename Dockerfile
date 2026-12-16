# syntax=docker/dockerfile:1

# Dependencies, including the Prisma CLI. postinstall generates the client.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# One-off migration job: `docker compose` runs it once before the app starts.
FROM deps AS migrate
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# Compile, then drop dev dependencies (Nest CLI, ESLint, type packages).
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN node_modules/.bin/prisma generate \
 && npm run build \
 && npm prune --omit=dev --no-audit --no-fund

# Runtime: compiled code and production dependencies only, read-only for the
# unprivileged user that runs it.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    NO_COLOR=1 \
    PORT=3000
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health > /dev/null || exit 1
CMD ["node", "dist/main.js"]
