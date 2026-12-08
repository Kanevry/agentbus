FROM node:22-alpine

WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
	&& pnpm --filter agentbus build

EXPOSE 3000
CMD ["pnpm", "--filter", "@agentbus/example-full-setup", "start"]
