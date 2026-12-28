# Database backups

`scripts/ops/daily-backup.sh` makes one encrypted copy of the production database a day, reads it back, and keeps the
last three. Once a week it restores the copy into a throwaway container and counts the rows. `scripts/ops/pull-backup.ps1`
copies the newest file to the owner's computer, so a broken server disk does not take the copies with it.

The same run then packs the settings of the GymBeam bots on that server: `/srv/GymbeamShifts` (`.env`, `Caddyfile`,
`instances` without logs, `runtime/caddy-dynamic`) and the data of the bot admin panel. The file is
`gymbeam-<time>.tar.gz.enc`, encrypted with the same key; the last 14 stay on the server.

## What the owner is told

The script writes its result to the `OperationsSignal` table. The site sends the owner a letter when a backup fails or
when the last good one is older than 36 hours. The letter goes to the account behind profile 1.

## How long a copy may live

The privacy notice (`src/modules/account/privacy-notice.ts`) promises that a deleted account is gone from every backup
within 90 days. The daily copies and the encrypted copies of the release workflows expire in time by themselves. A dump
made by hand does not: delete it once the release it was made for works.

## Setup on the server

Needs the owner's order: it changes the server.

1. Deploy a release that has the `20261224200000_operations_signal` migration.
2. Check the key file: `/root/.bodycast-release-backup-key`, mode 600. **Save the same key in a password manager.** Without
   it no copy can be opened, on any machine.
3. Run it once by hand: `bash /srv/bodycast/scripts/ops/daily-backup.sh --restore-check`.
4. Add the daily run:

   ```
   # /etc/cron.d/bodycast-backup
   17 3 * * * root bash /srv/bodycast/scripts/ops/daily-backup.sh >>/var/log/bodycast-backup.log 2>&1
   ```

## Setup on the owner's computer

Run `scripts/ops/pull-backup.ps1` once by hand, then once with `-Register`: it adds a daily task at 12:00. The computer
need not be on every day. A missed run starts when the computer is on again and takes the newest copy; the server makes its
own copy every night either way. The script uses the existing `bodycast` SSH alias, checks the SHA-256 of the copy, and keeps the
last seven copies and one per week for four weeks.

## Restoring

1. Take the newest file that restored cleanly.
2. Decrypt it: `PRODUCTION_BACKUP_ENCRYPTION_KEY=... node scripts/production-backup-envelope.mjs decrypt --input <file> > bodycast.dump`.
3. Restore into an **empty** database: `pg_restore --exit-on-error --no-owner --no-privileges --dbname <database> bodycast.dump`.
4. Repeat the grants of the site's role ("Database role of the site" in `docs/development/production-deploy.md`).
5. Delete the decrypted file. Restoring over the live database is a production operation and needs its own order.

Bot settings: decrypt a `gymbeam-*.tar.gz.enc` file the same way, look inside with `tar -tzf`, and unpack only the needed
folder. The paths in it start from `/`.
