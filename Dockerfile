FROM node:22-alpine

WORKDIR /app
COPY . .

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 8080

CMD ["node", "server.js"]
