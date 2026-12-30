// npm run test-copy:build — writes supabase/test-copy/setup.sql and check.sql from the migrations.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { TEST_COPY_DIR, buildCheckSql, buildSetupSql, migrations } from "./testCopy.mjs";

const list = migrations();
writeFileSync(resolve(TEST_COPY_DIR, "setup.sql"), buildSetupSql(list));
writeFileSync(resolve(TEST_COPY_DIR, "check.sql"), buildCheckSql(list));
console.log(`Wrote supabase/test-copy/setup.sql and check.sql from ${list.length} migrations (last ${list.at(-1).name}).`);
