# Reconfiguration Requirements

This file lists deployment inputs required to restore the project. It intentionally contains no secret values.

## Local Node.js development server

- `HOST`: use `127.0.0.1` by default; LAN binding is not permitted for ordinary production-local use.
- `PORT`: local development port.
- `CLOUD_SYNC`: whether the local development server synchronizes with the Cloudflare Worker.
- `CLOUD_BASE`: approved HTTPS Cloudflare Worker URL.
- `SAWT_USER`: dedicated synchronization account username.
- `SAWT_PASS`: dedicated synchronization account password; provide through a secret store only.
- `CLOUD_INTERVAL`: optional synchronization interval.
- `CLOUD_MAX_INTERVAL`: optional maximum synchronization interval.
- `MAX_COMPLAINTS_PER_YEAR`: optional local quota override.

## Cloudflare Worker

- `AUTH_SECRET`: long random signing secret, supplied through Cloudflare secrets.
- `DEMO_MODE`: set only for an explicitly isolated demo deployment.
- `DEMO_RESET_TOKEN`: required only for an isolated demo deployment; store as a secret.
- `GOOGLE_CLIENT_ID`: optional Google Identity client identifier.
- `VAPID_KEYS`: optional Web Push key material; store as a secret.
- `TELEGRAM_BOT_TOKEN`: optional Telegram bot token; store as a secret.
- `TELEGRAM_CHAT_ID`: optional Telegram destination identifier; configure through protected deployment settings.
- `DB`: Cloudflare D1 binding for application data.
- `FILES`: Cloudflare R2 binding for attachments and profile media.
- `ASSETS`: Cloudflare Workers static-assets binding.

## Restore controls

- Recreate secrets outside the source tree and never commit them.
- Verify the approved Cloudflare Worker URL before enabling synchronization.
- Keep production and demo credentials separate.
- Re-run backup checksums after restoration.
