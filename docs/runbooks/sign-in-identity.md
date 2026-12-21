# Sign-in identity: how accounts are found, and what to set up

This runbook is for the instance operator. It covers how a sign-in finds an
account, what to configure before deploying, and the one admin action that goes
with it.

## How a sign-in finds an account

- **Google** binds an account to the Google subject (`sub`). The address finds
  an account only on its first Google sign-in, and only when Google marks it
  verified.
- **Microsoft** binds an account to the Entra tenant id and object id. The
  address finds or creates an account on a first Microsoft sign-in only when
  Microsoft vouches for it:
  - the `email` claim, when the `xms_edov` claim says the domain's owner is
    verified. On its own, `email` is the directory `mail` attribute, which any
    tenant admin can set to any address, so it never counts alone (pinned tenant
    or not);
  - a member account's sign-in name (`preferred_username`), when its domain is
    a trusted email domain: listed in Admin → Sign-in providers, or in
    `MICROSOFT_TRUSTED_DOMAINS` (the two lists add up). Guests and personal
    Microsoft accounts never count.
  Microsoft never links by address onto an account that already has Google, or
  onto a platform admin's address. Those people connect Microsoft from their
  profile.
- **An organization's single sign-on (SSO)** binds an account to the connection
  and the IdP's subject. Its address counts only when the IdP marks it verified
  AND its domain is in the org's allowed domains (Settings → Security). An org
  that lists no domains is trusted for no address: a new account gets a
  placeholder address. SSO links an existing account only when the org already
  holds it (a member) or has invited that address.
- **Connect from the profile.** Profile → Sign-in methods → Connect Google or
  Connect Microsoft binds that provider identity to the signed-in account,
  whatever address the provider has. It needs a session that vouches for the
  account's address, on every account: one signed in through the account's bound
  Google or Microsoft identity, or with a password no SSO session could have
  set. Never an SSO session. A session from before sessions recorded their
  sign-in method is asked to sign in again first. A password set during an SSO
  session is asked to reset it from the sign-in page, or to sign in with Google
  or Microsoft.

## What a session can open

- A session from an org's SSO opens that org only. Every other org refuses it
  and asks the person to sign in another way.
- A GOV org whose SSO connection is enabled and enforced opens only to its own
  SSO sessions. Google, Microsoft and password sessions still sign in, and still
  open the person's other orgs. A platform admin's own first-party session is the
  break-glass.

## Before deploying

1. **Microsoft.** Choose one, or both:
   - In the Entra app registration, Token configuration, add the optional claims
     `email` and `xms_edov` to the ID token.
   - Pin the tenant in Admin → Sign-in providers (its directory ID or domain),
     and list your own verified domains under Trusted email domains there.
   Without either, a first Microsoft sign-in can't find an existing account. The
   person sees "Your administrator needs to finish setting up Microsoft sign-in",
   and can still sign in another way and connect Microsoft from their profile.
   This covers returning users too: an account that has never signed in with
   Microsoft since this server started recording Microsoft identities takes the
   first-sign-in path once. While no trusted domain is set, Sign-in providers
   shows a warning, and the server says at start that
   linking rests on `xms_edov`. It can't see the app registration, so it can't
   tell whether the claim is sent: a refused sign-in logs
   `[auth:microsoft] sign-in refused: ms_setup_incomplete` when it isn't. The
   server also warns at start while the tenant accepts any Microsoft tenant.
2. **SSO.** Each org that uses SSO should list its domains in Settings →
   Security → allowed domains. Without them the IdP can still sign people in,
   but it can't link to an existing account or give a new one a real address.

## Partner companies (Microsoft)

A pinned Microsoft tenant can admit other companies' directories ("partner
directories"), so their people sign in with their own work accounts without
being added as guests. Admin → Sign-in providers holds two lists: **Partner
directories (tenant IDs)** and **Partner email domains**.

What a partner sign-in can do:
- Create a NEW account, only for an address on a partner email domain that has
  a current invitation (unexpired, from an org whose allowed domains admit it).
- Never link to an existing account by address. Someone who already has an
  account signs in their usual way and connects Microsoft from Profile → Sign-in
  methods. Never reach a platform admin's address, by sign-in or Connect.
- Tokens from your own (pinned) directory follow the same rules as without
  partners. Every directory on neither list is refused.
- A partner Microsoft session counts as MFA for an org's Require-MFA, as every
  Google and Microsoft session does. That rests on the partner's own MFA policy,
  which this server can't see: ask the partner's IT to require MFA for everyone.

Add a partner:
1. Get the partner's directory (tenant) ID from its IT. Check it: the issuer at
   `https://login.microsoftonline.com/<their-domain>/v2.0/.well-known/openid-configuration`
   names that ID.
2. Add the ID to Partner directories, and the domain(s) its people sign in with
   to Partner email domains. NEVER add those domains to Trusted email domains or
   `MICROSOFT_TRUSTED_DOMAINS`; the save refuses an overlap, and the page warns
   if the env var gains one later.
3. Ask the partner's IT whether this app needs their admin approval (Entra often
   blocks user consent for apps from unverified publishers), and whether app
   assignment is required (then they assign the people who should use it).
4. BEFORE the first save with a partner listed: in Entra, set the app
   registration's "Supported account types" to accounts in any organizational
   directory (multi-tenant). With any partner listed, EVERY Microsoft sign-in,
   your own people's too, starts at Microsoft's `organizations` endpoint. A
   single-tenant registration refuses that endpoint (AADSTS50194), so all
   Microsoft sign-in stops until you change it or clear the partner list. The
   pinned tenant and the partner list still decide who gets in.
5. With a partner listed, everyone signs in at their HOME directory. A guest in
   your own directory whose home directory is not on the partner list is
   refused on a normal sign-in (the token comes from their home directory).
   They get in only by picking your directory ("Sign in to an organization"),
   under your directory's rules. Remove guest objects this app doesn't need.

Invite partner users:
- Before inviting, check they don't already have an account under another
  address (search by name). If they do, they connect Microsoft from Profile.
- Invite with "Google / Microsoft / SSO". Existing partner password users
  connect Microsoft from Profile.
- A new Microsoft-only partner user should set a password (Account security)
  within 10 minutes of the first sign-in, so removing the partner later doesn't
  strand them. Missed it? Sign in with Microsoft again (while the partner is
  listed) for a new 10 minutes.
- If an invitation expired before the first sign-in, re-invite.
- Someone whose Microsoft sign-in name isn't the invited address can't sign up
  with Microsoft (they see "No invitation found" or an unverified-address
  message). Invite them with "Email & password"; after their first sign-in they
  connect Microsoft from Profile.
- Never add a partner user's address to `INTERNAL_ADMINS`.

Remove a partner:
1. Clear its domains from Partner email domains (one save): no new partner
   accounts; already-connected partner users can still sign in.
2. List partner-bound accounts with no password (`microsoft_identities` rows with
   that `tenant_id`, joined to `users.password_hash IS NULL`). Each signs in with
   Microsoft and sets a password, if they should keep access.
3. Remove the ID from Partner directories (one save). New sign-ins from that
   directory are refused from then on; one already past its last check may
   finish.
4. This does not end existing sessions or remove passwords. To cut people off:
   remove them from the org(s), revoke their pending invitations in every org,
   and remove their addresses from the allowlist.

Every Microsoft settings save writes one `[audit:auth-provider]` server log line
with the admin's user id and the tenant and partner lists before and after.

Older code ignores both lists (sign-in stays pinned to your directory), and drops
them if an admin saves the settings while it runs: after a code rollback and
redeploy, re-check the lists.

## Accounts made by single sign-on

`User.ssoProvisioned` marks an account an org's SSO created. Such an account is
never a platform admin, and Google or Microsoft never sign in to it by address.

The migration that added the mark flagged older accounts by evidence: an SSO
binding made within a minute of the account, and no Google identity, Microsoft
identity or password. It can't see invitations that were accepted, because
accepting one deletes it and leaves no record. So an account someone made by
accepting an email invitation, and then linked to SSO within that minute with no
other credential, is flagged. To clear the mark when you know the person made
the account: Admin → Sign-in providers → Accounts made by single sign-on →
Clear mark. Each clear is written to the audit log of every org the account
belongs to (and of the IdP's org).

## Known limits

- An org with no allowed domains gives every new SSO account a placeholder
  address, so those people can't be emailed at their real address. Listing the
  domain later does not change accounts already made.
- Sessions from before sessions recorded their sign-in method are not ended by
  this change, because ending them would sign everyone out. They can't connect a
  sign-in method, add a first password or count as a platform admin, and they
  expire as usual. On a deployment that had Microsoft sign-in turned on before
  this change, one of them could have come from the old sign-in that matched an
  address. There, end them yourself: delete the rows in `sessions` whose
  `auth_method` is empty, and those people sign in again.
