# Lab order aging worker

The Production Status Work Order Aging table distinguishes the day-15 warning
and day-16 investigation thresholds, based on time since Innovations received
the order, not time in the current stage. The worker scans open Rx and
stock-fulfilled orders, excluding shipped or cancelled orders, regardless of
staging. It reads Innovations only. The website gets exactly the order ID and
received timestamp, never patient, prescription, customer or account fields.
Only aggregate results are logged.

The regular office sync worker runs this check every 15 minutes when enabled.
It is off unless OPTILENS_LAB_ORDER_AGING_MODE is set to preview or apply.
Configure OPTILENS_LAB_ORDER_AGING_URL to the verified HTTPS hosted receiver,
and secure LAB_ORDER_AGING_SECRET in the service environment. The receiver
has an independent write switch. The worker will not follow redirects.

Run in preview first and require teamReady=true; a failed batch is safe to retry and a partial success
does not duplicate a ticket on retry. Compare the aggregate live result to
the lab view, verify the selected production project and first-run backlog,
then enable writes with the coordinated hosted release. Disable at either end
to halt additional creation. Do not change the existing source connection,
sync key, worker startup, or update mechanism just to enable this feature.
