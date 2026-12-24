# Command line

Run `npm run denofy` without a command for the list. If you used the [installer](INSTALL.md#with-the-installer), write `sudo denofy` instead of `npm run denofy --`, from any folder. Most commands work while the forum is running. What changes something is noted in the log under the first administrator.

| Command | What it does |
| --- | --- |
| `status`, `check` | Numbers about the forum; look for damage in the database |
| `members [search] [--group name]` | List members |
| `member:add <name> <email> [--group name]` | Create an account. The first one administers the forum |
| `member:rename <name> <new name>` | Give a member another name. The old one stays reserved |
| `member:password <name>` | Set a new password |
| `member:group <name> <group>` | Change the main group |
| `member:logout <name>` | Log out everywhere and delete API keys |
| `member:reset-2fa <name>`, `member:unban <name>` | Help somebody who is locked out |
| `settings [name] [value]` | Show or change settings |
| `maintenance on\|off [text]` | Maintenance mode |
| `backup` | Make a backup now |
| `update` | Install the newest version, or say how, see [BACKUPS.md](BACKUPS.md#updating) |
| `rebuild [counters\|search\|posts]` | Calculate stored values again |
| `language <code> [name]` | Create or update a translation, see [TRANSLATING.md](TRANSLATING.md) |
| `extensions` | List all extensions |
| `extension <folder> on\|off` | Switch an extension on or off with the next start |
| `extension:new <folder>` | Create an extension, see [EXTENSIONS.md](EXTENSIONS.md) |
| `theme [name]` | List all themes, or choose one |
| `theme:new <folder> [name]` | Copy the theme in use or another one, see [THEMES.md](THEMES.md) |
| `keys` | List API keys |
| `import …` | See [IMPORT.md](IMPORT.md) |

```bash
npm run denofy -- member:password Mara
```

Passwords are asked for, never given in the command, because the history of your shell would keep them. In scripts, send them through standard input.

With the installer, there are also `sudo denofy restore [file]`, `log`, `start`, `stop` and `restart`.
