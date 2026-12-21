# taty.com.au

Website for Taty Premium Services. Static pages live in `public/`; `src/worker.js` serves them and handles the contact form (messages are stored in the `taty-messages` KV namespace).

Cloudflare deploys automatically on every push to `main` (`npx wrangler deploy`).

## Staff app (staff.taty.com.au)

An installable mobile web app for the team, in `src/staff.js` and `src/staff/index.html`. It answers only on `STAFF_HOST`, and only for requests signed by Cloudflare Access (checked again in the Worker), so none of it is reachable through taty.com.au or workers.dev. It stays switched off (503) until `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are set in `wrangler.jsonc`.

- **Office** role: website enquiries with a shared status and note, follow-ups and Google reviews (refreshed daily into KV `staff:feed`), job applicants, and posting team notices.
- **Team** role (default for anyone Access lets in): notices, a link to Connecteam, and the cleaning standard.
- Roles live in KV `staff:people` as `{ "<email>": { "name": "...", "role": "office" | "team" } }`.
- Nothing financial (Xero) is in the staff app.

To switch it on: enable Cloudflare Zero Trust (free up to 50 users), add a self-hosted Access application for `staff.taty.com.au` with a one-time PIN login and an allow list of staff emails, put its team domain and audience tag into `wrangler.jsonc`, then add `staff.taty.com.au` as a custom domain of the Worker.
