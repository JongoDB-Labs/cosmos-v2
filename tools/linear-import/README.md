# Import a Linear team into Cosmos

Two small scripts (Python 3.9+, nothing to install) copy a Linear team into a
Cosmos project of its own. Nothing is changed in Linear, and no one in Cosmos is
notified.

## 1. Export

Make a **read-only** personal API key in Linear (Settings → Security & access)
and save it in a file only you can read:

```sh
LINEAR_API_KEY_FILE=~/.config/linear/key python3 export.py --out ./export ENG OPS
```

Each team becomes one JSON file, with every issue, comment, relation and
project. Treat the files as you would the team's own data.

## 2. Look before you write

You need to be an owner or admin of the organization. Make an API key in
**Settings → API keys** with the `items:write` scope, not limited to projects,
with a short expiry, and save it in a file too.

```sh
COSMOS_API_KEY_FILE=~/.config/cosmos/key python3 send.py export/ENG.json \
  --url https://cosmos.example.com --org <org-uuid> \
  --key ENG --name "Linear: Engineering" --people people.json
```

This writes nothing. It prints what would be created, who has no Cosmos account
(`unmappedPeople`) and which issues embed files stored at Linear
(`linearUploads`), which stop opening once that workspace closes.

`people.json` is for people whose two addresses differ:

```json
{ "sam@personal.example": "sam@company.example" }
```

## 3. Import

Run the same command with `--commit`. Delete the key when you are done.

Run it again at any time to bring over what changed in Linear. An item that was
also edited in Cosmos is listed under `conflicts` and left as it is, and a
comment or link deleted in Cosmos stays deleted. If the project's visibility was
changed since, the run stops until `--visibility` agrees with it. Your
organization's access policies apply as they would in the app, to every row.

## What goes where

| Linear | Cosmos |
|---|---|
| Team | A new project. A private team's is members-only (`--visibility` overrides). Never an existing project |
| Issue number | The same ticket number, unless an item made in Cosmos has it |
| Status | A status and board column of the same name |
| Priority | Urgent → Critical; "No priority" → Medium, with a note on the item |
| Estimate | Story points |
| Labels | Labels, or the project's "Linear labels" field when it is members-only, since the whole organization sees label names |
| Project, milestone | The project's "Linear project" and "Linear milestone" fields, which queries can filter on |
| Project pages, documents, updates | Markdown files in the project's Files. Written once, not updated |
| Comments | Comments, with author, time and thread. Someone with no account is named in the text |
| Parent, blocks, related, duplicate | The same, inside one team. To another team: a note with the issue's number |
| Attachments, original link, earlier numbers, cycle | Listed under the description |

Not copied: reactions, issue history, subscribers, SLAs, views and the files
Linear hosts.
