FROM oven/bun:1
WORKDIR /app
COPY server.ts .
CMD ["bun", "server.ts"]
