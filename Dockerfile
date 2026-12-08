# Hosted Study (STUDY_HOSTED=1) for Railway: one always-on Node server with a
# volume mounted at /data. Secrets are set in Railway, never baked in here.
# See docs/hosted-railway.md.

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
	STUDY_BRAND=iim-mumbai \
	ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
	PUPPETEER_SKIP_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# brand:generate + core plugins + next build, then the standalone curation
# (copies public/ and .next/static, refuses leaked keys or data).
RUN npm run build && node scripts/build-server.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
	NEXT_TELEMETRY_DISABLED=1 \
	STUDY_HOSTED=1 \
	STUDY_BRAND=iim-mumbai \
	LH_DATA_DIR=/data \
	HOSTNAME=0.0.0.0 \
	PORT=3000
COPY --from=build /app/.next/standalone ./
EXPOSE 3000
CMD ["node", "server.js"]
