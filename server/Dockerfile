# Base: node:22-slim (Debian) 사용.
# Alpine(musl)에서 Windows 로컬 lockfile 의 optional binary 불일치 + native build 도구 부재로
# npm install 이 실패했었다(2026-11-28). Debian slim 은 glibc 기반으로 npm prebuilt binary 호환성이 훨씬 좋음.
# 이미지 크기는 Alpine 대비 조금 커지지만 Fly 운영엔 영향 없음.

# ---- deps ----
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --no-audit --fund=false --legacy-peer-deps

# ---- build ----
FROM node:22-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime ----
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm install --omit=dev --no-audit --fund=false --legacy-peer-deps && npm cache clean --force

COPY --from=build /app/dist ./dist

EXPOSE 2567
CMD ["node", "dist/index.js"]
