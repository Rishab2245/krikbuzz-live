# build the client
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
COPY server/src/cricket /app/server/src/cricket
RUN npm run build

# runtime: api + websocket hub + simulator, serving the built client
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=client /app/client/dist /app/client/dist
ENV CLIENT_DIST=/app/client/dist PORT=4000
EXPOSE 4000
CMD ["node", "src/index.js"]
