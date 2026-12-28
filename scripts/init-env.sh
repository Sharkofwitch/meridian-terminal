#!/bin/sh
set -euC

if [ -e .env ] || [ -L .env ]; then
  echo "Keeping the existing .env. Edit it directly to change settings." >&2
  exit 1
fi

umask 077
secret=$(openssl rand -hex 32)
while IFS= read -r line; do
  if [ "$line" = 'API_SHARED_SECRET=' ]; then
    line="API_SHARED_SECRET=$secret"
  fi
  printf '%s\n' "$line"
done < .env.example > .env
