FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json .
RUN npm install
COPY main.cjs .
CMD ["node","main.cjs"]
