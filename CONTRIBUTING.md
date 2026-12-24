# Contributing

Glad you want to help! For larger changes, please open an issue first so nobody works for nothing.

## Structure

| Path | Contents |
| --- | --- |
| `src/http.ts` | Server, router, request context, CSRF protection, security headers |
| `src/access.ts` | Every permission question: `access.can("reply", forumId)` |
| `src/forum.ts` | Domain logic without HTTP |
| `src/routes/` | Pages and forms |
| `src/views/layout.ts` | Page frame and shared components |
| `src/migrations.ts` | Database schema |
| `server/`, `install.sh` | Installer and updater, run as root |
| `tools/release.ts` | Builds and signs releases, see [docs/RELEASING.md](docs/RELEASING.md) |
| `public/` | CSS and the small browser script |

## Rules

- **No runtime dependencies.** If the platform can do it, we use it directly.
- **HTML only through the `html` template.** It escapes every value. `raw()` is only for markup the code created itself.
- **Check permissions in every route.** Content someone may not see answers with 404, not 403.
- **Never change migrations**, always append a new one.
- **Everything important works without JavaScript.** `public/app.js` is convenience.
- **No third-party code without a compatible license.** Ideas from other forums are welcome, source code from commercial products is not.
- Every change in behaviour needs a test. `npm test` must pass.

By contributing you agree that your work is released under the [MIT License](LICENSE).
