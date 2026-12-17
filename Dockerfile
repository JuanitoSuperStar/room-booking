FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci

FROM dependencies AS migrations
COPY apps/api/migrations ./apps/api/migrations
COPY apps/api/src/database/migrate.ts ./apps/api/src/database/migrate.ts
USER node
CMD ["node", "--import", "tsx", "apps/api/src/database/migrate.ts"]

FROM dependencies AS build
COPY apps apps
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
