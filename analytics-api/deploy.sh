#!/usr/bin/env bash
# Deploy the DISTINCT analytics ingest API. Never targets Cloud Run service `analytics` (SPA).
set -euo pipefail

PROJECT="${PROJECT:-node-server-apis}"
REGION="${REGION:-us-east1}"
SERVICE="${SERVICE:-pulzivo-analytics-api}"
# Prod settings (keep in sync with the live revision): project node-server-apis, region us-east1,
# --cpu 2 --memory 1Gi --min-instances 1 --max-instances 5 --concurrency 80 --cpu-boost
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ "${SERVICE}" == "analytics" ]]; then
  echo "Refusing to deploy over Cloud Run service 'analytics' (Pulzivo marketing SPA)." >&2
  exit 1
fi

gcloud config set project "${PROJECT}"

JWT_SECRET_NAME="${JWT_SECRET_NAME:-JWT_SECRET}"
if ! gcloud secrets describe "${JWT_SECRET_NAME}" --project "${PROJECT}" >/dev/null 2>&1; then
  echo "Secret ${JWT_SECRET_NAME} is missing in project ${PROJECT}." >&2
  echo "Create it with App Engine's existing analytics JWT value after the owner approves, and grant the Cloud Run service account access. Refusing to deploy." >&2
  exit 1
fi

DEPLOY_ARGS=(
  run deploy "${SERVICE}"
  --source "${SOURCE_DIR}"
  --project "${PROJECT}"
  --region "${REGION}"
  --allow-unauthenticated
  --port 8080
  --cpu 2
  --memory 1Gi
  --concurrency 80
  --timeout 60s
  --min-instances 1
  --max-instances 5
  --cpu-boost
  --update-env-vars "NODE_ENV=production,MONGODB_DB=analytics,API_KEYS_COLLECTION=api_keys,EVENTS_COLLECTION=events"
)

if [[ -n "${MONGODB_URI_SECRET:-analytics-mongodb-uri}" ]]; then
  DEPLOY_ARGS+=(--update-secrets "MONGODB_URI=${MONGODB_URI_SECRET:-analytics-mongodb-uri}:latest,JWT_SECRET=${JWT_SECRET_NAME}:latest")
fi

gcloud "${DEPLOY_ARGS[@]}"

gcloud run services describe "${SERVICE}" \
  --project "${PROJECT}" \
  --region "${REGION}" \
  --format='value(status.url)'
