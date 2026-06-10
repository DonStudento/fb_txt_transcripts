# Messenger / Facebook → Markdown transcript

A browser-console script (F12) that exports a **selected range** of a Messenger /
Facebook conversation to a clean `.md` file — instead of taking dozens of
screenshots.

You mark the range (click START + click END); the script auto-scrolls, loads
every message in between and saves them in this format:

```markdown
**Me** _(piątek 16:04)_
Message text

**Marzenka** _(piątek 16:42)_
Reply
```

## How it works

Messenger uses a **virtualized** message list (only the currently visible messages
exist in the DOM) and **randomized CSS class names**. So the parser does not rely
on classes — it reads each message's **hidden accessibility label** and extracts
the author, time and text from it. This removes duplicates and gives correct
authorship.

Order is established by scrolling down one direction and recording messages in the
order they appear (robust against very long messages).

## Language note

The label-matching patterns target the **Polish** Messenger UI (`Wiadomość wysłana
<time> przez <author>: <text>`, where `Ty`/`Ja` means *you*). For another UI
language, adjust `LABEL_RE` / `LABEL_HINT` / `ME_RE` near the top of the script.
The UI, comments and output are in English.

## Files

| File | Description |
|---|---|
| [`messenger-dump.js`](messenger-dump.js) | Base version (fixed delays, well-tested). |
| [`messenger-dump-fast.js`](messenger-dump-fast.js) | Speed variant (adaptive wait + larger scroll step). |

## Usage

1. Open a **specific conversation** on [messenger.com](https://www.messenger.com)
   (or `facebook.com/messages`).
2. Press **F12** → **Console** tab.
3. Paste the entire contents of one of the files and press Enter — a panel appears
   in the top-right corner.
4. **1) Pick START** → click the oldest message of the range.
5. **2) Pick END** → scroll down and click the newest message.
6. **▶ Export to .md** → the script scrolls, collects the messages, downloads the
   `.md` file and copies the text to the clipboard.

The **🔍 Diagnostics** button prints what the script detects (useful if Facebook
changes its layout and the patterns need tuning).

## Notes / limitations

- Built for the **Polish** Messenger UI (see the language note above).
- Facebook's layout changes over time — if it stops matching, use Diagnostics.
- Intended for exporting **your own** conversations for analysis / archiving.
  Respect the other party's privacy and the platform's terms of service.

## License

[MIT](LICENSE)
