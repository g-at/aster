# Aster on Node 24. The image holds the app and its production packages.
FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

ENV PORT=3000
ENV DATA_DIR=/data
EXPOSE 3000

CMD ["node", "--require", "./instrumentation.js", "server.js"]
