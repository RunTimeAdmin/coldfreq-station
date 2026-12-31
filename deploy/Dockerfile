# The station's image. The build context is the repo root.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# Another folder of games can take this one's place: docker build --build-context games=FOLDER
FROM scratch AS games
COPY puzzles/puzzles.json puzzles/exercises.json /

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY package.json server.js pages.js limits.js names.js burns.js finish-burns.js ./
COPY src ./src
COPY --from=games puzzles.json exercises.json ./puzzles/
COPY deploy/keys.js deploy/roster.js deploy/names.js ./deploy/
# A new volume mounted here takes this owner.
RUN mkdir data names-data fee-wallet && chown node:node data names-data fee-wallet
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
