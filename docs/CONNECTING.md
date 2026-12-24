# Connecting other software

## API

Every forum has its own documentation at `/developers`, and a description for tools at `/developers/openapi.json`. Members make keys under Settings, API keys, and choose what each may do. Keys act as their member, never reach the admin area, and only moderate if that is ticked.

The API has a version, which is part of its address: `/api/v1`. As long as it stays at 1, no call, field or answer goes away or changes its type. New ones can be added at any time, so ignore what you don't know. The same holds for the events and contents of webhooks. A test compares both with [the list of promises](../tests/contract.json) at every change.

## Webhooks

Admin, Webhooks. Denofy calls an address when something happens, as JSON or as a message for Discord and Slack. Every call is signed:

```
Denofy-Signature: t=1735000000,v1=<HMAC-SHA256 of "t.body" with the secret, in hex>
```

Compare the signature and refuse old times. Failed calls are repeated five times within about fifteen hours. A webhook only hears about public forums unless you choose otherwise.

## Logging in here with other accounts

Admin, Logins. Works with any OpenID Connect service: enter its issuer, client ID and secret, and give the service the address shown afterwards. An existing account is never joined just because the email address is the same. Members connect it themselves, with their password.

## Logging in elsewhere with this forum

Also under Admin, Logins. Denofy is a complete OpenID Connect provider: issuer is the address of the forum, everything else is found at `/.well-known/openid-configuration`. It supports the code flow, with PKCE (S256), which is required for apps without a secret. Scopes are `openid`, `profile`, `email` and `groups`. Members agree once per site and can take it back under Settings, Security.

## Own network

Webhooks, login services and feeds can't reach addresses on your internal network, so that nobody can use the forum to look around there. If your Keycloak or chat runs next to the forum, start it with `PRIVATE_NETWORK=1`.
