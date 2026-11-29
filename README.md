# reMarkable Sync for Obsidian

Two-way sync between an Obsidian vault and a reMarkable tablet, over the official reMarkable cloud.

Notes you write in Obsidian arrive on the tablet as **real notebooks with editable typed text**, not as
PDFs, so the Type Folio keyboard can edit them. Notes you write on the tablet come back as Markdown.

**Status: early development.** Two-way sync of typed text works and has been tested in Obsidian
against a real reMarkable Paper Pro. Pen strokes are not imported yet, and conflicts are reported in
the developer console rather than in the interface.

### What works today

| | |
|---|---|
| Obsidian note → new notebook with editable typed text | works |
| Tablet edits → back into the note | works |
| Typed notebook written on the tablet → imported as a note | works |
| Headings, bold lines, bullets, nested bullets, checkboxes, numbered lists | mapped to real device styling |
| Tables, code fences, links, inline formatting | travel as literal Markdown characters, editable on the tablet |
| Pen strokes | **not imported.** A notebook with handwriting is reported, not synced |
| Conflicts | detected, and nothing is overwritten — but reported only in the console |
| Pushing to a notebook that has handwriting or several pages | **refused**, because rewriting the text silently mis-places the ink |
| Moves, renames, deletes | not propagated yet |
| Folder scope | the setting exists but has no interface, so the whole vault is in scope |

## Requirements

- Obsidian **1.13.0** or later, **desktop only**. The plugin uses Node APIs and talks directly to
  reMarkable's servers, which the mobile app cannot do.
- A **reMarkable account**. The plugin cannot work without one.
- For unattended syncing, a machine that stays on with Obsidian running.

## What this plugin sends over the network, and where

It talks only to reMarkable's own servers. Nothing is sent anywhere else, and there is no telemetry.

| Host | Used for |
|---|---|
| `webapp-prod.cloud.remarkable.engineering` | exchanging your one-time pairing code for a device token, and renewing the session token |
| `eu.tectonic.remarkable.com` | the sync protocol: reading the account root hash, and reading and writing note data blobs |
| `internal.cloud.remarkable.com` | uploading new documents |

You visit `my.remarkable.com` yourself to get the pairing code; the plugin does not contact it.

Requests carry your note content and file metadata, because that is what syncing is. The reMarkable
cloud API is **not publicly documented**; this plugin uses the same endpoints the official apps use,
via the [`rmapi-js`](https://www.npmjs.com/package/rmapi-js) library. reMarkable may change them
without notice.

## What it stores, and where

- A **device token**, obtained once when you pair. It does not expire. It is kept in Obsidian's
  **secret storage**, not in the plugin's settings file, so it is not in your vault and not in any
  file you might sync or commit elsewhere.
- A short-lived **session token**, held in memory only and never written to disk.

The device token grants full read and write access to your reMarkable account. Unpair in the plugin
settings to discard it.

## Security note if you run Obsidian in a container

A common way to get an always-on Obsidian is a container image with a browser-accessible desktop.
Several such images **expose their web UI with no authentication by default** and include a terminal
with passwordless `sudo`. Anyone who can reach that port can read your vault and your reMarkable
token. Put it behind authentication and do not expose it to an untrusted network.

## Development

```
npm install
npm run dev     # watch build
npm run build   # typecheck + production build
npm test        # unit tests
npm run lint
```

The conversion and decision logic is pure and covered by unit tests with no mocks. Everything that
needs the cloud or the Obsidian app is tested by hand against a scrap vault and a real device.

`npm install` applies a small patch to `rmapi-js` (in `patches/`): newer firmware writes paragraph
styles the released version cannot parse.

## Licence

MIT. See [LICENSE](LICENSE).
