# Making releases

For the owner of the project. Forums only install what is signed with a key they know. **There is no key yet**, so until the first two steps are done, no forum can update from the administration.

## Once: the key

1. Make a key pair. The file must be outside of the source code:

   ```bash
   node tools/release.ts keys ~/denofy-release.key
   ```

   This writes the public key into `src/release-key.ts` and `install.sh`. Commit both.

2. On GitHub, under Settings → Environments, create the environment `release`. Allow only tags that match `v*`, and add yourself as a required reviewer. Then nobody can publish without your consent, even with write access. Store the private key there:

   ```bash
   gh secret set RELEASE_KEY --env release < ~/denofy-release.key
   ```

3. Keep one copy of the file offline, for example on a USB stick in a drawer. Then delete it from your computer.

Whoever has the private key can put programs on every forum that updates. If you lose it, forums can't update any more, and every administrator has to run the installer from new source code once.

**A new key:** run `keys` again with another file. The new public key is added, the old one stays. Sign the next release still with the old key, because the forums out there only know that one. Use the new key from the release after it, and remove the old one from both files later.

## Every release

1. In `CHANGELOG.md`, give the section its number without “in the works”: `## 1.1`, which also counts for 1.1.0, or `## 1.1.1`.
   - Only lines that start with `- ` below headings such as `**New**` are shown to administrators.
   - A heading `**Security**` makes it a security release, which stands out everywhere. Use it only if holes were closed.
2. Set the same version in `package.json`, always with three numbers: `1.1.0`.
3. Merge this into `main`, then:

   ```bash
   git tag v1.1.0
   ```

   ```bash
   git push origin v1.1.0
   ```

The workflow runs all tests, builds the archive, signs its description and publishes it. Forums find it as soon as it is the “latest” release on GitHub. It stops if tag, version and changes don't belong together, or if the secret doesn't fit to the public key.

Never replace the files of a release. If something is wrong with it, make a new one with a higher number: forums never go back to a lower one.

## What is in a release

| File | |
| --- | --- |
| `denofy-1.1.0.tar.gz` | The program. The list of files is `FILES` in `install.sh` |
| `release.json` | Version, date, checksum and size of the archive, the Node.js it needs, the changes, whether it is a security release |
| `release.json.sig` | The Ed25519 signature of `release.json` |
| `install.sh` | The installer, to download alone |

The description also names the newest Node.js 24 with its checksums. Forums that use the Node.js of the installer get it together with the release.

The same source code always gives the same archive with the same Node.js and time, so anyone can check a release. In the folder with the source code of the tag:

```bash
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) node tools/release.ts build /tmp/denofy-release
```

The checksum it prints must be the one in the published `release.json`.

`node tools/release.ts check <folder>` does with downloaded files what a forum does before it installs them.

## Your own version of Denofy

If you changed Denofy and make releases yourself, use your own key and address. In `/etc/denofy.env`:

```ini
RELEASES_URL=https://github.com/you/your-forum/releases
RELEASE_KEY=the public key, as in src/release-key.ts
```

Or change both in the source code: `RELEASES_URL` is in `src/release.ts`, `REPO` in `install.sh`.

## Trying the installer

`npm test` runs install, update, a broken update and removal in a folder of its own, with a stand-in for systemd. The workflow does the same with a real systemd, using `tests/server.sh`. That one changes the whole machine, so only run it on one you can throw away.
