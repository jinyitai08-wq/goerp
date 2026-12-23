#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 台灣彩券刮刮樂雲端進銷存系統 — Go Core API 部署腳本 (Cloud Run asia-east1 台灣區)
# 預設啟用 min-instances=1 與 cpu-boost，確保 POS 結帳與批次入庫穩定 < 150ms
# ==============================================================================

PROJECT_ID="${FIRESTORE_PROJECT_ID:-gen-lang-client-0932776254}"
DATABASE_ID="${FIRESTORE_DATABASE_ID:-ai-studio-remix-d28b2433-5186-4659-9e52-4365fe44598c}"
SERVICE_NAME="${SERVICE_NAME:-cloudinventory-go-api}"
REGION="${REGION:-asia-east1}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-}"

if [[ -z "${SESSION_SECRET:-}" ]]; then
  echo "錯誤: 部署正式環境前請先設定環境變數 SESSION_SECRET (需與前端/舊閘道簽章金鑰一致)" >&2
  exit 1
fi

echo "正在部署 ${SERVICE_NAME} 至 Google Cloud Run (${REGION})..."
gcloud run deploy "${SERVICE_NAME}" \
  --source . \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --platform managed \
  --min-instances 1 \
  --max-instances 20 \
  --cpu 1 \
  --memory 256Mi \
  --concurrency 100 \
  --cpu-boost \
  --allow-unauthenticated \
  --set-env-vars "FIRESTORE_PROJECT_ID=${PROJECT_ID},FIRESTORE_DATABASE_ID=${DATABASE_ID},REQUIRE_API_AUTH=true,ALLOWED_ORIGINS=${ALLOWED_ORIGINS},SESSION_SECRET=${SESSION_SECRET}"

echo "✅ 部署完成！請將取得的 Cloud Run URL 設定至前端 VITE_GO_API_BASE_URL 或閘道 GO_CORE_API_URL 以完成絞殺者模式切換。"
