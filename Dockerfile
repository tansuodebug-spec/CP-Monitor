# LLM 用量监控 · 零依赖镜像（无需 npm install）
FROM node:24-alpine

WORKDIR /app

# 仅复制运行所需文件：server/ 后端 + web/ 静态页 + package.json
COPY package.json ./
COPY server ./server
COPY web ./web

ENV HOST=0.0.0.0 \
    PORT=5590 \
    NODE_ENV=production

# 数据库落在 /app/data/monitor.db，请把它挂载到宿主机以便持久化
VOLUME ["/app/data"]

EXPOSE 5590

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5590/api/state >/dev/null || exit 1

CMD ["node", "server/index.js"]
