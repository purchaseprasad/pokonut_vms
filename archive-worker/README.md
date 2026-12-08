# POKONUT VMS archive worker (hard-disk PC, Windows)

Moves videos from Cloudflare R2 to this PC's hard disk so R2 stays under its free 10 GB, and plays them back later.

    R2 (videos older than 24 h)  ->  copy to disk  ->  check size + SHA-256  ->  tell backend  ->  delete from R2

A video is deleted from R2 only after the file is on disk with the right size AND the backend has recorded it.
If any step fails, the video stays in R2 and is retried on the next run (every 4 hours). Nothing is ever overwritten.

## Set up (once)
1. Install Node.js 20 or newer on the PC. Copy this `archive-worker` folder to the PC (e.g. `C:\pokonut-archive-worker`).
2. In that folder run `npm install`.
3. Copy `.env.example` to `.env` and fill it in (R2 token needs read + delete on the bucket). Set `ARCHIVE_ROOT` to the big drive, e.g. `D:\POKONUT_ARCHIVE`.
4. On the backend (Render) set `ARCHIVE_API_KEY` and `ARCHIVE_PLAY_SECRET` (long random strings, same values as in this `.env`).
5. Try it by hand: `npm run archive`. Look in `ARCHIVE_ROOT\logs`.
6. In PowerShell as administrator: `powershell -ExecutionPolicy Bypass -File .\register-tasks.ps1`
   (archive every 4 hours + playback server at boot).

Where files go: `D:\POKONUT_ARCHIVE\BANGALORE\2026\12\07\RM1001_<AWB>_<time>_v1.mp4`.

## Playing archived videos
`npm run player` starts a small server on `127.0.0.1:8787` (the scheduled task does this at boot). It only answers links the backend signed
(valid 10 minutes, one video each). To reach it from the web app, put a Cloudflare Tunnel in front of it:

    cloudflared tunnel login
    cloudflared tunnel create pokonut-archive
    cloudflared tunnel route dns pokonut-archive archive.yourdomain.com
    cloudflared tunnel run --url http://127.0.0.1:8787 pokonut-archive

Then set `ARCHIVE_PLAY_BASE_URL=https://archive.yourdomain.com` on the backend. If the PC is off, only archived videos are unavailable; new ones still work from R2.

## 60-day clean-up
Videos older than 60 days (counted from the archive date) are NOT deleted automatically.
`npm run prune` lists them (dry run). `node src/archive.js prune --delete` removes them from disk. Do this only after you are sure you want them gone.

## Safety checks built in
- The archive drive needs `MIN_FREE_GB` (default 20 GB) free, otherwise the run stops and deletes nothing.
- File paths from the database are checked so nothing can be written outside `ARCHIVE_ROOT`.
- Only one run at a time (lock file). A crashed run is picked up again next time.

## Backups
This disk is the only long-term copy once R2 is cleared. Use a second drive or a regular copy (e.g. Windows File History, robocopy to another disk, or a cloud backup).

## Tests
`npm test` (no R2 or backend needed).
