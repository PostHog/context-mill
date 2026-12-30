FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile
COPY migrations ./migrations
COPY src ./src
USER node
# Node runs TypeScript as it is, so there's no build step.
CMD ["node", "src/server.ts"]
