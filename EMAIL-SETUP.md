# YARI email setup

YARI sends email only for important account events. Routine activity such as
messages, likes, follows, announcements and pins never creates an email.
The sender identity shown to users is **YARI**.

## 1. Firebase password reset and verification

In Firebase Console, open **Authentication → Templates**.

### Password reset

- Sender name: `YARI`
- Subject: `Reset your YARI password`
- Message:

> Hello,
>
> We received a request to reset the password for your YARI account.
>
> Use the secure link below to choose a new password:
>
> %LINK%
>
> If you did not request this, you can safely ignore this email. Your password will not change.
>
> Warm regards,  
> YARI Team

### Email verification

- Sender name: `YARI`
- Subject: `Verify your email for YARI`
- Message:

> Hello,
>
> Please verify this email address for your YARI account using the secure link below:
>
> %LINK%
>
> If you did not create or update a YARI account, you can safely ignore this email.
>
> Warm regards,  
> YARI Team

Firebase controls the actual sending address on the free Spark plan. A fully
custom sending domain requires a verified custom domain/email provider.

## 2. Important account emails

Firebase Spark cannot send arbitrary account emails from a static web app,
and the Firebase Trigger Email extension requires a billing-enabled project.
YARI therefore uses an admin-only Firestore outbox plus the EmailJS free tier.

1. Create a free EmailJS account using a mailbox intended for YARI.
2. Add that mailbox as an EmailJS service and name the sender **YARI**.
3. Create one template with:
   - To email: `{{to_email}}`
   - From name: `{{from_name}}`
   - Subject: `{{subject}}`
   - Content: `{{{message_html}}}`
4. Restrict the EmailJS public key to the YARI website origin if available.
5. Put only the public key, service ID and template ID in
   `js/email-config.js`. Never add a mailbox password or private key.
6. Open YARI Admin Panel → Powers → **Pending YARI emails** to send anything
   queued before setup.

Until step 5 is complete, important emails remain in `emailOutbox` with
`pending_setup` status. The app does not claim they were delivered.
EmailJS free-plan limits and mailbox-provider limits still apply.
