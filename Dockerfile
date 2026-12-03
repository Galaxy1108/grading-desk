FROM node:22-alpine

# PDF 导出需要 Chromium 与中文字体
RUN apk add --no-cache chromium font-noto-cjk

WORKDIR /app
COPY . .

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DESK_CHROME_PATH=/usr/bin/chromium-browser

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 8080

CMD ["node", "server.js"]
