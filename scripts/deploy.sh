#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

: "${IMAGE:?Set IMAGE to the image repository}"
: "${TAG:?Set TAG to the image tag}"
: "${HOME:?HOME must be set}"

COMPOSE_FILE="$APP_DIR/docker-compose.prod.yml"
STATE_FILE="$HOME/.inventory-api-last-deployed-tag"

compose() {
  docker compose --env-file "$APP_DIR/.env" -f "$COMPOSE_FILE" "$@"
}

wait_for_health() {
  local attempt
  for attempt in {1..30}; do
    if curl --fail --silent --max-time 3 http://127.0.0.1:3000/health >/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

previous_tag=""
if [[ -f "$STATE_FILE" ]]; then
  if [[ ! -r "$STATE_FILE" ]]; then
    printf 'Cannot read deployment state: %s\n' "$STATE_FILE" >&2
    exit 1
  fi
  previous_tag="$(<"$STATE_FILE")"
fi

docker pull "$IMAGE:$TAG"
compose run --rm api node src/migrate.js

if compose up -d --no-deps api && wait_for_health; then
  printf '%s\n' "$TAG" > "$STATE_FILE.tmp"
  mv "$STATE_FILE.tmp" "$STATE_FILE"
  printf 'Deployment healthy: %s:%s\n' "$IMAGE" "$TAG"
  exit 0
fi

printf 'Deployment failed health/startup checks for %s:%s\n' "$IMAGE" "$TAG" >&2
if [[ -n "$previous_tag" ]]; then
  printf 'Attempting rollback to %s:%s\n' "$IMAGE" "$previous_tag" >&2
  if docker pull "$IMAGE:$previous_tag"; then
    export TAG="$previous_tag"
    if compose up -d --no-deps api && wait_for_health; then
      printf 'Rollback healthy: %s:%s\n' "$IMAGE" "$previous_tag" >&2
    else
      printf 'Rollback health check also failed for %s:%s\n' "$IMAGE" "$previous_tag" >&2
    fi
  else
    printf 'Could not pull rollback image %s:%s\n' "$IMAGE" "$previous_tag" >&2
  fi
else
  printf 'No previous deployment tag is available for rollback.\n' >&2
fi

exit 1
