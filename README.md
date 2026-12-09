# reMarkable Two-Way Sync

Two-way sync between an Obsidian vault and a reMarkable tablet, over the official reMarkable cloud.

Notes you write in Obsidian arrive on the tablet as **real notebooks with editable typed text**, not as
PDFs, so you can keep editing them with the Type Folio keyboard. Notes you write on the tablet come back
as Markdown. Handwriting comes into Obsidian as SVG images, and highlights sync both ways.

**Status: early release (0.1.5).** Tested against a reMarkable Paper Pro. Desktop only.

## How it works

- **Each note is one notebook.** The plugin links them with a `remarkable-id` field in the note's
  frontmatter, and writes the time of the last sync in `remarkable-synced-at`. Don't edit or copy these
  fields: a copied id links two notes to the same notebook.
- **A sync runs** on a timer, a few seconds after you stop editing a note, or when you run
  **Sync now**. Each sync compares both sides with what they were at the last sync:
  - changed on one side only: the change is copied to the other side;
  - changed on both sides: nothing is overwritten. The note gets both versions between conflict
    markers, and the side panel lists it. Delete the markers, keep what you want, and the next sync
    pushes it;
  - deleted on one side: the other side goes to its trash, **only if it is unchanged** since the last
    sync. Otherwise it is kept and listed in the panel;
  - renamed or moved: the other side follows. If both sides renamed or moved it, the vault wins;
  - can't be synced (an unexpected error on one note or notebook): it is skipped, the side panel and
    the sync log note name it and say why, and the rest of the sync carries on. The next sync tries
    it again, so once the cause is gone it catches up by itself.
- **Folders mirror each other.** `Projects/Ideas.md` in the vault is the notebook `Ideas` in the tablet
  folder `Projects`. Notebooks at the tablet's root live in the import folder (`reMarkable/` by default).
- **New notebooks written on the tablet** are imported as new notes.

```mermaid
flowchart LR
    V["Obsidian note<br/>(Markdown)"] -- "push: Markdown → typed paragraphs,<br/>==highlights==" --> C(("reMarkable<br/>cloud"))
    C <--> T["reMarkable tablet<br/>(notebook)"]
    C -- "pull: typed text → Markdown,<br/>ink → SVG, highlights → ==…==" --> V
    V -.-> D{"What changed<br/>since the last sync?"}
    C -.-> D
    D -- "one side" --> CP["copy it across"]
    D -- "both sides" --> CF["conflict markers<br/>+ side panel"]
    D -- "deleted" --> TR["trash on the other side,<br/>only if unchanged"]
    D -- "renamed / moved" --> MV["mirror it<br/>(vault wins a tie)"]
```

### What syncs

| | |
|---|---|
| Typed text | both ways. Headings, bold lines, bullets, nested bullets, checkboxes and numbered lists use the tablet's own styles |
| Tables, code fences, links, inline formatting | travel as literal Markdown characters, editable on the tablet |
| Pen strokes | tablet → Obsidian only, **as SVG images** placed after the line they were written next to, in `<import folder>/ink/`. Images of ink erased on the tablet go to the trash. A handwriting-only notebook imports as a note of images |
| Highlights over typed text | **both ways as `==highlight==`**, with colours as emoji (`==🟢text==`). The tablet has no red or purple, so both become pink, which comes back as 🟣; yellow and gray come back as a plain highlight. Only highlights snapped to text sync; with "Snap to text" off the tablet stores a pen stroke, imported like handwriting |
| Notebooks with handwriting or several pages | pulled into Obsidian, but **never pushed to**: rewriting their text would misplace the ink. An Obsidian edit to one of them is refused and reported |
| Renames, moves, deletes | both ways, as described above. More than 5 deletes in one unattended sync are held back until you sync by hand |
| PDFs and EPUBs | ignored |

## Setup

1. **Install.** In Obsidian, open **Settings → Community plugins**, search for "reMarkable Two-Way Sync" and
   install it. To install by hand instead, download `main.js` and `manifest.json` from the latest
   [release](https://github.com/raccoon-overlord-dev/obsidian-remarkable-sync/releases) into
   `<vault>/.obsidian/plugins/remarkable-two-way-sync/`, then enable the plugin.
2. **Pair.** Open the plugin's settings. Follow the link to
   [my.remarkable.com/device/desktop/connect](https://my.remarkable.com/device/desktop/connect), copy
   the 8-character one-time code, paste it and select **Pair**. Codes are single-use.
3. **Choose what syncs.** List your folders under **Folders to sync**, or leave it empty for the
   whole vault.
4. **Sync.** Run **reMarkable Two-Way Sync: Sync now** from the command palette. The first sync creates a
   notebook for every note in scope and imports the notebooks already on the tablet.

Try it on a few notes first, or back up the vault: the first sync writes the two frontmatter fields into
every note in scope.

## Settings

| Setting | Default | What it does |
|---|---|---|
| View only on this device | off | This device never syncs; its side panel shows the sync log note instead. Stored on this device only, not in the plugin's settings file |
| reMarkable account | | Shows that the plugin is paired. **Unpair** discards the device token |
| Connection | | **Test** checks that the stored token still works |
| Folders to sync | empty (whole vault) | One vault folder per line. The import folder always syncs. Moving a note out of these folders stops syncing it; it is not a delete |
| Import folder | `reMarkable` | Where notebooks from the tablet's root are imported to, and where ink images go. A notebook in a tablet folder that isn't synced lands in a matching folder here |
| Sync every (minutes) | 15 | How often to sync in the background. 0 turns the timer off |
| Push on save | on | Sync a few seconds after a note stops changing |
| Open the panel on new notifications | off | Opens the side panel by itself when a sync has something new to report |
| Sync log note | `reMarkable/Sync log.md` | The syncing device writes what its side panel shows to this note, so other devices can read it. Never synced to the tablet. Empty turns it off |
| Time zone | this computer's | The zone for the time written into `remarkable-synced-at`, e.g. `Europe/Rome` |

**Commands:** *Sync now*, *Show sync conflicts* and *Test reMarkable connection*.

**Side panel:** the tablet icon in the ribbon opens it. It shows the time of the last sync with a
**Sync now** button, how many notes in the sync folders are synced, a progress bar while a sync runs,
the notes that need attention now, and a history of past notifications, which **Clear** empties. The
history is kept across restarts.

**More than one device:** let only one device sync, for example an Obsidian that is always on, and
turn on **View only on this device** everywhere else. If you sync your plugins with Obsidian Sync,
the plugin will already be enabled on the other devices. A view-only device's panel shows the
syncing device's log note and refreshes when a new version arrives. **Clear** there works too: it
takes effect once the syncing device has received the change through Obsidian Sync.

**Command line:** the plugin registers a `remarkable-two-way-sync` command for Obsidian's command-line
interface, so an external scheduler can trigger a sync.

## Known limits

- Ink placement uses estimated line heights, so an image can land one line off, and strokes written
  close to two lines may be drawn as one image.
- Each stroke is drawn at its average width, so pressure variation along a pencil stroke is lost.
- A highlight that crosses a line break comes back to the tablet as two highlights, one per line.
- On a line with bold or italic text, a highlight written from Obsidian may land a few characters off.
- A gray highlight whose text is edited in Obsidian turns yellow, because Obsidian has no gray.
- Renaming a notebook that has handwriting makes one extra pull, because image names start with the
  notebook name. The old images go to the trash.
- The reMarkable cloud limits how fast it accepts requests, so a first sync of a large vault is slow
  on purpose. The plugin pauses briefly after each note it sends, and when the cloud still says "too
  many requests" it waits (1, then 2, then 4 minutes) and carries on where it stopped; the panel shows
  when it will resume. Only if that fails too does it stop and try again 15 minutes later.
- Obsidian does not allow a file or folder name ending with a dot or a space, so a notebook or folder
  named like that on the tablet is imported without them (`Meeting.` becomes `Meeting.md`); the
  tablet keeps its name.
- Empty folders left behind by a move or delete are not removed, on either side.
- The notebook format was decoded from a reMarkable Paper Pro only; other models and firmware
  versions are untested.

## Roadmap

- Support for [rmfakecloud](https://github.com/ddvk/rmfakecloud), the self-hosted reMarkable cloud, is
  planned after the first release.

## Missing a feature?

[Open an issue](https://github.com/raccoon-overlord-dev/obsidian-remarkable-sync/issues) describing
what you need and how you would use it. I'll evaluate whether it's possible to implement.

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

## What it reads in your vault

To find the notes in the folders you chose, and to notice a note that was deleted or moved out of
them, the plugin lists the vault's Markdown files. It reads the content of notes inside the sync
folders; for notes outside them it reads only the sync id in their frontmatter, to tell a note that
moved away from one that was deleted. It never reads or lists non-Markdown files.

## Security note if you run Obsidian in a container

A common way to get an always-on Obsidian is a container image with a browser-accessible desktop.
Several such images **expose their web UI with no authentication by default** and include a terminal
with passwordless `sudo`. Anyone who can reach that port can read your vault and your reMarkable
token. Put it behind authentication and do not expose it to an untrusted network.

Such images also usually have **no OS keyring**, so Obsidian keeps secrets **unencrypted** and says so
("Secrets are stored without encryption because no secret store is available on this system"). The
device token then sits in plain text in Obsidian's config folder (`/config` in most of these images).
Treat that folder like a password file:

- do not put it in a backup, sync folder or repository that others can read;
- make sure only you can read it on the host (`chmod 700` on the bind-mounted folder);
- if it may have leaked, unpair in the plugin settings, then remove this desktop connection from
  your account at my.remarkable.com, which revokes the token.

Adding a keyring to the container does not help much on an always-on box: the keyring must be
unlocked at startup without you, so its password would sit on the same disk as the token.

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

The build swaps two polyfills that `jszip` bundles (`lie`, `setimmediate`) for one-line shims in
`src/shims/`: the originals inject `<script>` elements and call `new Function`, which Electron does not
need and Obsidian's review flags.

Releases are built by GitHub Actions (`.github/workflows/release.yml`) when a version tag is pushed,
with a [build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds)
for `main.js`. Check one with `gh attestation verify main.js --repo <owner>/<repo>`.

## Licence

MIT. See [LICENSE](LICENSE).
