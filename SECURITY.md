# Security

Please do **not** report vulnerabilities in a public issue. Use "Security > Report a vulnerability" in the GitHub repository instead. Describe how to reproduce the problem and what it makes possible.

Only the latest version is supported.

## Reviews

In December 2026 we read all code of the forum looking for security holes and fixed what we found. The [changes](CHANGELOG.md) list it, and `tests/security.test.ts` checks that it stays fixed. We wrote this software ourselves, so this doesn't replace a review by somebody independent. That one is still open.

## What to know

- Extensions can do everything the server can. Only enable code you trust. Themes can't run code.
- Pictures that members include from other sites are loaded from there, so those sites see the addresses of your readers. Uploaded pictures come from the forum.
- The sign-up form says when an email address already has an account. "Forgot your password?" doesn't.
- Limits are kept in memory and start again when the server does.
