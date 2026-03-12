# DumpGPT Desktop

Desktop migration tool for moving ChatGPT conversation archives into Claude Projects through dedicated external Chrome popups.

## What It Supports

- Dedicated external Chrome popups for ChatGPT and Claude
- Live ChatGPT scraping of conversations and custom instructions
- ChatGPT ZIP import fallback
- Local transformation of conversations into markdown archives
- Claude project creation, file upload, and memory import automation
- Manual export kit when automation is partial or fails

## Current Scope

- Supported source data:
  - ChatGPT conversation transcripts
  - ChatGPT custom instructions
- Destination modes:
  - Claude: automated in a dedicated Chrome popup with manual fallback
- Partially supported:
  - Attachment and image references are preserved in conversation markdown and manual-kit reports, but binary attachments are not uploaded to the destination automatically.
  - Conversations from custom GPTs are archived, but custom GPT definitions are not recreated in Claude.
- Not supported:
  - Embedded provider sign-in. DumpGPT now uses dedicated external Chrome popup profiles for supported providers. No Chrome extension is required.
  - Separate ChatGPT Memory export/import. Claude memory text is derived from custom instructions and conversation patterns instead.

## V2 Roadmap

- Gemini migration is deferred to v2 while the Claude-first flow is stabilized.
- Planned v2 scope:
  - Gemini destination support
  - Gem creation and knowledge upload automation
  - Gemini-specific saved-info/personalization guidance

## Development

```bash
npm install
npm run dev
npm test
npm run build
```

## Distribution

```bash
npm run dist
```

The build expects icons in `resources/` and bundles the inject scripts from `scripts/inject/`.
