# Icarus Diary

A local-first diary that keeps your entries in a plain `.ics` file. No account,
no server, no sync service.

Runs on desktop (Windows, macOS, Linux), Android, and in the browser at
<https://icarus.4oli.com/app/>. Downloads are at
<https://icarus.4oli.com/download>.

- Calendar view, Markdown editor, and instant search across years of entries, with filters (day score, habits, length, location, dates) and sorting.
- A score for each day and daily habits with streaks, kept in the same `.ics`.
- Your diary stays on your device, and imports from and exports to `.ics`.
- Optional password protection with a recovery key.
- In English, Spanish, Italian, French and German, with an offline spell checker for each ([docs/i18n.md](docs/i18n.md)).

See [docs/privacy.md](docs/privacy.md) for where data lives and what
encryption does and doesn't protect.

## Development

Needs Node.js, pnpm, and Rust (pinned in `rust-toolchain.toml`). Linux desktop
builds also need the WebKitGTK 4.1 development libraries.

```bash
pnpm install
pnpm dev:seed     # browser app with a sample diary
pnpm tauri:dev    # desktop app
pnpm test         # unit tests
```

More in [docs/development.md](docs/development.md). Releasing is covered in
[docs/releases.md](docs/releases.md).

Built with Tauri 2, Svelte 5, and TypeScript.

## License

[GPL-3.0-or-later](LICENSE)
