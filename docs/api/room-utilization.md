# Room utilization

An office administrator needs the additional `reports:read` permission. No account receives it by default. The application checks the verified session and current grant before capturing report data. The profile from `GET /api/auth/me` or `GET /api/admin/access` includes the permission only while the grant is valid.

## Grant or revoke access

Apply migration 0018 and run the application database initialization script before deploying the API. Use the database owner account for the following steps. The application and mail roles cannot manage grants.

1. Verify the intended administrator's identity and approval. Look up the local employee ID and current access generation using the verified issuer and subject. Confirm the account is an unblocked administrator before granting access.

   ```sql
   SELECT id, access_generation, access_role, access_blocked
   FROM public.employees
   WHERE oidc_issuer = :'issuer' AND oidc_subject = :'subject';
   ```

2. Set the psql variables `employee_id` and `generation` to the values from that row. Run the applicable statement and commit it.

   ```sql
   CALL public.set_report_access(:'employee_id'::uuid, :'generation'::integer, true);
   ```

   ```sql
   CALL public.set_report_access(:'employee_id'::uuid, :'generation'::integer, false);
   ```

3. Refresh the profile and verify the permission. A changed generation invalidates the previous grant. If the procedure returns `INVALID_REPORT_GRANT`, repeat the identity and approval checks before acting on a new generation. A blocked account can still have its grant removed.

## Read aggregates

`GET /api/admin/reports/utilization?from=2026-01-01&to=2026-01-31&roomId=room-andes` returns totals by room and across the selection. Both dates are inclusive in America/La_Paz. Repeat `roomId` for distinct rooms or omit it for all rooms. Limit requests to 366 days, 100 rooms and 10,000 input rows.

The response includes the observation time, elapsed and future buckets, and cancellations by final scheduled start. Each bucket contains open, reserved and retained minutes, plus a utilization fraction or null for incomplete coverage or zero openings. Missing intervals use half-open Unix epoch microseconds encoded as decimal strings. The API sends `Cache-Control: no-store` and returns only aggregates.

An invalid or oversized selection returns 400. A stale session returns 401 and insufficient permissions return 403. Timeout, exhausted retries or a detected clock regression return 503 without partial results. Follow the [clock and recovery requirements](../v2.1/room-availability-history.md#capture-a-consistent-report) when operating this endpoint.

## Deployment safeguards

Before enabling reporting, deploy an operational clock guard that compares database time with a trusted source and suspends report reads and writes on regression. The capture detects a policy timestamp later than observation, but it cannot detect every regression behind an earlier report. The external guard is pending.

Each request verifies access independently. Revocation waits for a capture that already holds the employee lock and prevents the next capture. The client still needs to invalidate any displayed report on identity or permission changes. Screen state and CSV invalidation are pending in #77.
