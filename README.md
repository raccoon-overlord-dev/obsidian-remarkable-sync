# reMarkable Sync for Obsidian

Two-way sync between an Obsidian vault and a reMarkable tablet, over the official reMarkable cloud.

Notes you write in Obsidian arrive on the tablet as **real notebooks with editable typed text**, not as
PDFs, so the Type Folio keyboard can edit them. Notes you write on the tablet come back as Markdown.

**Status: early development.** Two-way sync of typed text works and has been tested in Obsidian
against a real reMarkable Paper Pro. Handwriting comes into Obsidian as images. Renames, moves and
deletes sync both ways, and conflicts are shown in a side panel.

### What works today

| | |
|---|---|
| Obsidian note → new notebook with editable typed text | works |
| Tablet edits → back into the note | works |
| Typed notebook written on the tablet → imported as a note | works |
| Headings, bold lines, bullets, nested bullets, checkboxes, numbered lists | mapped to real device styling |
| Tables, code fences, links, inline formatting | travel as literal Markdown characters, editable on the tablet |
| Pen strokes | **imported as SVG images**, placed after the line they were written next to, in `<import folder>/ink/`. Images of ink later erased on the tablet are moved to the trash. Handwriting-only notebooks import as a note of images |
| Highlights over typed text | **synced both ways as `==highlight==`**, with colours as Obsidian's emoji (`==🟢text==`). The tablet has no red or purple, so both become pink, which comes back as 🟣; yellow and gray come back as a plain highlight. Only highlights snapped to text sync; with "Snap to text" off the tablet stores a pen stroke, imported like handwriting |
| Conflicts | a text note edited on both sides gets both versions between conflict markers; delete the markers and the next sync pushes what you kept. Everything that needs attention is listed in the reMarkable sync side panel |
| Pushing to a notebook that has handwriting or several pages | **refused**, because rewriting the text silently mis-places the ink |
| Renames and moves | **both ways**. Vault folders mirror tablet folders; notebooks at the tablet root live in the import folder. If both sides moved or renamed a note, the vault wins |
| Deletes | a note or notebook deleted on one side goes to the trash on the other, **only if unchanged since the last sync**; otherwise it is kept and reported. More than 5 deletes in one unattended sync are held back until you sync by hand |
| Folder scope | choose folders in the settings (the import folder always syncs). Moving a note out of scope stops syncing it; it is not a delete |

### Known limits

- Ink placement uses estimated line heights, so an image can land one line off, and strokes written
  close to two lines may be drawn as one image.
- Each stroke is drawn at its average width, so pressure variation along a pencil stroke is lost.
- A highlight that crosses a line break comes back to the tablet as two highlights, one per line.
- On a line with bold or italic text, a highlight written from Obsidian may land a few characters off.
- A gray highlight whose text is edited in Obsidian turns yellow, because Obsidian has no gray.
- Renaming a notebook that has handwriting makes one extra pull, because image names start with the
  notebook name. The old images go to the trash.
- Empty folders left behind by a move are not deleted, on either side.
- The highlight format was decoded from a reMarkable Paper Pro only; other models and firmware
  versions are untested.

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
