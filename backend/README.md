# POKONUT VMS backend

Node.js (Fastify) + PostgreSQL. Also serves the web app from the parent folder.

## What it does now
- Login (username + password, JWT, roles: packer / admin / viewer)
- `GET /api/orders/lookup/:code` - finds an order by AWB or Order ID in KwikShip
  (`/orders?search=` then `/orders/:order_id`), caches it in Postgres, returns only SKUs (no customer data)
- `POST /api/recordings/start` / `POST /api/recordings/:id/stop` - scan the AWB to start, scan it again to stop
- `GET /api/recordings?q=&status=&warehouse=&employee=&from=&to=&offset=` - search by Order ID or AWB (the `#` is optional) with filters; packers see only their own, admin and viewer see all
- `GET /api/recordings/summary` (admin, viewer) - dashboard numbers; `GET /api/recordings/export.csv` (admin) - CSV of the records

- Video upload: after the second scan the phone uploads the video straight to Cloudflare R2
  (`POST /:id/upload-url` gives a 15-minute signed link, `POST /:id/uploaded` makes the server check the file
  exists with the right size). The phone retries until it succeeds and frees its own copy 2 days after.
- `GET /api/recordings/:id/play` gives a 10-minute signed link to watch a video (every view is logged).
- Files are stored as `videos/<WAREHOUSE>/<YYYY>/<MM>/<DD>/<ORDERID>_<AWB>_<time>_v<n>.mp4` and the path is saved in Postgres (`r2_key`).

- Hard-disk archive: `/api/archive/*` (key-protected) is used by `archive-worker/` on the Windows PC. A video older than 24 h is copied to disk, checked, then removed from R2. `GET /api/recordings/stats` (admin) shows how full R2 is. Archived videos play through a signed link to the PC's playback server.

Web pages: **Pack** (record), **Find video** (search and play, `recordings.html?q=RM488174` opens a search directly), **Dashboard** (admin and viewer: totals, per-employee, per-day, stuck uploads, cloud usage).

Roles: `packer` (own videos), `viewer` (search, play, dashboard; cannot export), `admin` (everything). Create users with `npm run create-user`.

## Cloudflare R2 setup (one time, you do this)
1. Cloudflare dashboard > R2 > create a **private** bucket. Put its name in `R2_BUCKET`.
2. R2 > Manage API tokens > create a token with **Object Read & Write** for that bucket.
   Put the Account ID, Access Key ID and Secret in `.env` (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`).
3. Bucket > Settings > **CORS policy**, so phones may upload and the browser may play videos:
        [{ "AllowedOrigins": ["https://YOUR-SITE-ADDRESS"],
           "AllowedMethods": ["GET", "PUT", "HEAD"],
           "AllowedHeaders": ["Content-Type"],
           "MaxAgeSeconds": 3600 }]
   Use the exact address people open the app on (for local tests also add `http://localhost:8080`).
4. Do not turn on public access for the bucket.

## Admin login
Put ADMIN_USERNAME (default dmin) and ADMIN_PASSWORD (your own, 8+ characters) in .env (or the Render dashboard). The admin account is created at start-up and kept in sync: change the password in the setting and restart to reset it. Only a hash is stored. Other users: 
pm run create-user.

## Secrets
Copy `.env.example` to `.env` and fill it in yourself. Never commit `.env`.

## Run locally (needs a Postgres database)
    cd backend
    npm install
    npm run migrate
    npm run create-user ravi "Ravi Kumar" packer BANGALORE     # asks for a password
    npm run create-user admin "Admin" admin BANGALORE
    npm start                                                  # http://localhost:8080

## Tests
    npm test      # uses an in-memory Postgres, no database or KwikShip keys needed

## Deploy on Render
1. Create a Postgres database in Render. Copy its Internal Database URL.
2. New > Blueprint, pick this repo (uses `render.yaml`).
3. Set DATABASE_URL, KWIKSHIP_APP_ID, KWIKSHIP_APP_SECRET in the dashboard (JWT_SECRET is generated).
4. Open the service Shell and run the two `create-user` commands above.
