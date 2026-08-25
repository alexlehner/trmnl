FROM node:20-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY sync.js ./

CMD ["node", "sync.js"]
