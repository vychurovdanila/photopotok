# --- Dockerfile фронтенда (multi-stage: сборка Vite -> раздача nginx) ---

# --- Стадия 1: сборка ---
FROM node:20-alpine AS build

WORKDIR /app

# Базовый URL API для собранного фронта. Пустое/относительное значение
# заставляет axios обращаться к '/api' на том же хосте, а запросы
# проксирует nginx на backend (см. nginx.conf).
ENV VITE_API_URL=/api

# Зависимости — отдельным слоем (кэш, пока package-lock.json не меняется).
COPY package.json package-lock.json ./
RUN npm ci

# Исходники и сборка прод-бандла в /app/dist.
COPY . .
RUN npm run build

# --- Стадия 2: раздача статики через nginx ---
FROM nginx:alpine

# Конфиг nginx: SPA-fallback + проксирование /api, /docs, /openapi.json на backend.
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Собранная статика из стадии сборки.
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
