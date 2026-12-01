# taty.com.au

Website for Taty Premium Services. Static pages live in `public/`; `src/worker.js` serves them and handles the contact form (messages are stored in the `taty-messages` KV namespace).

Cloudflare deploys automatically on every push to `main` (`npx wrangler deploy`).
