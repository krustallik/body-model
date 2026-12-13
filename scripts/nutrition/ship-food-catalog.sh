#!/usr/bin/env bash
# One-time: copy the cleaned food catalog from the local test database to the server's database.
#
# Run AFTER the app's schema migrations are deployed there, so every column exists. The two catalog tables are
# replaced as a whole (user corrections on the server, if any, are replaced too); nothing else is touched.
#
# Usage (all values are yours to fill in):
#   SRC_CONTAINER=bodycast-forecastui-pg SRC_USER=bodycast_forecastui_test SRC_DB=bodycast_forecastui_test \
#   DST_HOST=user@server DST_CONTAINER=bodycast-db DST_USER=postgres DST_DB=bodycast \
#   bash scripts/nutrition/ship-food-catalog.sh
set -euo pipefail
: "${SRC_CONTAINER:?}" "${SRC_USER:?}" "${SRC_DB:?}" "${DST_HOST:?}" "${DST_CONTAINER:?}" "${DST_USER:?}" "${DST_DB:?}"
DUMP="food-catalog.dump"
REMOTE="/tmp/$DUMP"

echo "1/4 dump the catalog tables from $SRC_DB"
docker exec "$SRC_CONTAINER" pg_dump -U "$SRC_USER" -d "$SRC_DB" -Fc --data-only -t food_catalog_products -t food_catalog_portions > "$DUMP"

echo "2/4 copy $(du -h "$DUMP" | cut -f1) to $DST_HOST"
scp "$DUMP" "$DST_HOST:$REMOTE"

echo "3/4 replace the catalog in $DST_DB"
ssh "$DST_HOST" "docker cp $REMOTE $DST_CONTAINER:$REMOTE && docker exec $DST_CONTAINER sh -c 'set -e; psql -U $DST_USER -d $DST_DB -v ON_ERROR_STOP=1 -c \"TRUNCATE food_catalog_products CASCADE\"; pg_restore -U $DST_USER -d $DST_DB --data-only --disable-triggers $REMOTE; rm -f $REMOTE'; rm -f $REMOTE"

echo "4/4 check the counts"
ssh "$DST_HOST" "docker exec $DST_CONTAINER psql -U $DST_USER -d $DST_DB -t -A -c 'SELECT count(*), count(*) FILTER (WHERE duplicate_of IS NULL) FROM food_catalog_products' -c 'SELECT count(*) FROM food_catalog_portions'"
