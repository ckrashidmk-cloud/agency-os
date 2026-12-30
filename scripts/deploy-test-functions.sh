#!/bin/sh
# Deploys the Edge Functions the test copy needs, by name, to the TEST project only
# ("AGENCY OS - TEST", isoonryhbsllsliazpli).
#   sh scripts/deploy-test-functions.sh isoonryhbsllsliazpli
# Refuses every other project ID, the live one above all. Never links this folder to a project.
set -eu

LIVE_REF="kpxqjpzilsfsyeusubyb"   # AGENCY OS - LIVE: never
TEST_REF="isoonryhbsllsliazpli"   # AGENCY OS - TEST: the only one allowed
REF="${1:-}"

if [ -z "$REF" ]; then
  echo "STOPPED: give the test project ID: sh scripts/deploy-test-functions.sh $TEST_REF" >&2
  exit 1
fi
if [ "$REF" = "$LIVE_REF" ]; then
  echo "STOPPED: $REF is the LIVE project. This script deploys only to the test project. Nothing was deployed." >&2
  exit 1
fi
if [ "$REF" != "$TEST_REF" ]; then
  echo "STOPPED: \"$REF\" is not the test project (AGENCY OS - TEST, $TEST_REF). Nothing was deployed." >&2
  exit 1
fi

# Needed by the test copy. Left out on purpose: stripe-webhook, create-checkout-session,
# manage-resend-webhook (no payments and no email webhooks on the test copy).
FUNCTIONS="manage-auth-settings manage-staff-invitation manage-customer-invitation manage-email-settings request-link"

for name in $FUNCTIONS; do
  echo "Deploying $name to test project $REF ..."
  if [ -n "${USE_API:-}" ]; then
    npx --yes supabase functions deploy "$name" --project-ref "$REF" --use-api
  else
    npx --yes supabase functions deploy "$name" --project-ref "$REF"
  fi
done
echo "Done: deployed $FUNCTIONS to $REF."
