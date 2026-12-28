# The station's image. The build context is the repo root.
FROM node:22.23.3-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# Another folder of games can take this one's place: docker build --build-context games=FOLDER
FROM scratch AS games
COPY puzzles/puzzles.json puzzles/exercises.json /

FROM node:22.23.3-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY package.json server.js limits.js ./
COPY src ./src
COPY --from=games puzzles.json exercises.json ./puzzles/
COPY deploy/keys.js deploy/roster.js ./deploy/
# A new volume mounted here takes this owner.
RUN mkdir data && chown node:node data
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
