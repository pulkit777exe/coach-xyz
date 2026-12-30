# Privacy requests operations

The Settings Privacy section records requests for further access, correction,
deletion and review of processing permissions. It provides a limited personal
record download. Requests are stored against the primary verified account,
including linked sign-in providers. Submitting an existing open request
returns its existing reference.

The operator queue is available from the server directory:

```bash
bun scripts/privacyRequests.ts list
bun scripts/privacyRequests.ts detail REQUEST_ID
PRIVACY_REVIEW_OPERATOR=operator-id bun scripts/privacyRequests.ts review REQUEST_ID in_review --apply
```

The list omits contact details. Detail displays the account reference and
verified email flag for an authorized reviewer. Use the intended environment's
database connection. Review and document each action and confirm identity,
scope and third-party rights before supplying records or removing data.

After the reviewed action and confirmation are complete, record its outcome:

```bash
PRIVACY_REVIEW_OPERATOR=operator-id bun scripts/privacyRequests.ts review REQUEST_ID completed --apply
PRIVACY_REVIEW_OPERATOR=operator-id bun scripts/privacyRequests.ts review REQUEST_ID declined --apply
```

The status change does not delete data, change model processing, or send
email. The reviewer performs those approved actions separately. A complete
data copy can require organization and storage records, backups and provider
data beyond the limited self-service export.

The draft privacy policy still requires product and counsel review before
publication. The retention period for completed privacy requests is an open
review decision.
