# claude-browser-completion-chime

A lightweight Tampermonkey userscript that plays an audio notification when Claude.ai finishes generating a response. Features customizable volume control and a minimum response time threshold to prevent unnecessary chimes on short replies.

## Why

Claude can take a while on longer answers, and it's easy to switch to another tab and forget to check back. In the browser there's no built-in sound when a response is done. This script adds one.

## How it works

While Claude is generating a response, Claude.ai shows a **stop button**. The script watches for that button:

1. The stop button appears → Claude is working → a pulsing red dot is shown on the tab, so you can see it's busy without looking at the tab.
2. The stop button disappears and stays gone for 2 seconds (`DONE_DELAY_MS`) → Claude is done → the chime plays (and optionally a browser notification).

The short wait prevents false chimes when the stop button blinks out for a moment in the middle of a response. If it comes back within the wait, it's treated as the same response.

When Claude pauses to ask for your approval (e.g. a tool permission), the stop button stays gone, so you get a chime then too: Claude is waiting for you.

If the stop button was only visible for a short moment (shorter than `MIN_DURATION_MS`), no chime is played.

The chime is embedded in the script, so nothing is fetched from the network.

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) extension in your browser.
2. In Chromium-based browsers, open the extension's details page and turn on **Allow User Scripts**. Without it, no userscripts run.
3. Open [`claude-browser-completion-chime.user.js`](https://raw.githubusercontent.com/lytken-de/claude-browser-completion-chime/main/claude-browser-completion-chime.user.js). Tampermonkey offers to install it.
4. Reload Claude.ai and **click once anywhere on the page**. Browsers only allow audio after you've interacted with the page.

Tampermonkey checks this repository for updates automatically.

## Settings

Edit the `CONFIG` block at the top of the script:

| Setting | Default | What it does |
|---|---|---|
| `SHOW_NOTIFICATION` | `true` | Also shows a browser notification when the tab isn't focused. Clicking it brings you to the tab. You're asked for permission on your first click on the page. |
| `TAB_DOT` | `'favicon'` | Tab icon while Claude works. `'favicon'` draws a red dot on Claude's own icon. `'spinner'` replaces Claude's icon with an orange spinning ring on a transparent background. Both fall back to 🔴 in the title if the icon can't be drawn. `'title'` puts 🔴 in front of the tab title, `'off'` disables it. |
| `TAB_DOT_ANIMATION` | `'pulse'` | How the tab icon moves. `'pulse'` = the spinner turns (`'spinner'`), or the red dot grows and fades smoothly once every 1.6 s (`'favicon'`; it has a white ring and a dark edge, so it stands out on Claude's orange icon). `'blink'` = the red dot is 1 s on, 1 s off. `'off'` = no movement. |
| `ONLY_IN_BACKGROUND` | `false` | `true` = only chime when the tab isn't focused. |
| `MIN_DURATION_MS` | `1500` | How long the stop button must have been visible before a chime is played. This does **not** delay the chime; it filters out quick replies. Use e.g. `10000` to only be notified about long waits. |
| `DONE_DELAY_MS` | `2000` | How long the stop button must stay gone before the response counts as done. Prevents false chimes when the button blinks out mid-response. The chime comes this long after Claude finishes. |
| `VOLUME` | `1.0` | `1.0` = the sound file's own volume, `0.5` = half. |
| `KEEP_AWAKE` | `false` | Plays a very faint noise while Claude works, so Bluetooth headphones/speakers don't fall asleep and swallow the chime. Only needed if the chime goes missing on Bluetooth. |
| `SILENCE_BEFORE_MS` | `0` | Extra silence before the chime. |
| `SHOW_USAGE` | `true` | Shows a line at the top of the chat input box with your usage limits: the 5-hour limit and when it resets, the weekly limit, **Ctx** (how full the context window is, in Claude Code) and a **Warm/Cold** badge for the prompt cache. The percentages turn orange at 75 % and red at 90 %. Hover for details, click to refresh. If the line doesn't show, run `claudeChimeUsage()` in the console. |
| *(Ctx)* | – | How full the context window is in Claude Code, measured against your own limit (the auto-compact setting, e.g. 400K) – the same number as Claude Code's **Context** pop-up. There's no API for it, so it's worked out from the tokens of Claude's last reply (read from the session events the page already fetches) and from the session's `context_usage` where the page fetches it. The limit is taken from the session data or from the pop-up: if neither has been seen, Ctx shows tokens (e.g. `Ctx 188K`) instead of a percentage – open the pop-up once and the limit is remembered. While the pop-up is open, its own value is used. Hover the line to see the numbers and where they came from. |
| `CACHE_TTL_MIN` | `'auto'` | Prompt cache lifetime for the Warm/Cold badge, in minutes. `'auto'` = 60 in Claude Code (claude.ai/code), 5 elsewhere. The badge is an **estimate**: there's no API for the cache, so it shows *Warm* (with minutes left) while less than this time has passed since Claude last worked in the chat, and *Cold* after. Nothing is shown for a chat the script hasn't seen Claude work in. |
| `USAGE_REFRESH_MS` | `120000` | How often the usage is fetched. It's also fetched right after each response and when you come back to the tab. |
| `ENTER_NEWLINE` | `false` | `false` = Claude.ai's normal keys. `true` = **Enter** makes a new line (like Shift+Enter), **Ctrl+Enter** (Cmd+Enter on Mac) sends; Shift+Enter still makes a new line, and when a suggestion list is open (e.g. `/` commands), Enter still picks from it. |
| `DEBUG` | `false` | `true` = logs `[Claude-chime]` state changes to the browser console. |

## Testing

Click once on the Claude.ai page, then open the browser console and run:

```js
claudeChimeTest()
```

## Troubleshooting

| Problem | Likely cause / fix |
|---|---|
| No `[Claude-chime] … loaded` line in the console | The script isn't running. Check that it's enabled in Tampermonkey and that **Allow User Scripts** is on. |
| `claudeChimeTest()` is silent | You haven't clicked on the page since it loaded (typing in the console doesn't count), or the tab/site is muted. |
| Works with speakers, not with Bluetooth | The Bluetooth device is asleep when the chime starts. Set `KEEP_AWAKE: true`. |
| No chime on quick replies | Expected: the reply was shorter than `MIN_DURATION_MS`. Turn on `DEBUG` to see `Too short – … ms`. |
| Chime in the middle of a response | The stop button was gone longer than `DONE_DELAY_MS` (e.g. Claude was waiting for your approval). Increase `DONE_DELAY_MS` if it happens without a reason. |
| 🔴 in the tab title instead of a dot on the icon | The icon couldn't be drawn, e.g. because an anti-fingerprinting tool blocks canvas. The title is used as a fallback. |
| `Usage unavailable` in the chat input | The usage endpoint failed or changed. Hover the line to see the error; set `SHOW_USAGE: false` to hide it. |
| No chime when switching chats in the same tab | By design: switching away would otherwise look like "done". Keep long-running chats in their own tab. |

### Note on anti-fingerprinting tools

Some privacy/anti-fingerprinting tools (e.g. AdGuard) block or neutralize parts of the Web Audio API. To avoid that, the chime is decoded once and played directly as an audio buffer, without oscillators or gain automation.

## Limitations

- The usage line uses the same internal endpoint as Claude.ai's usage page (`/api/organizations/{org}/usage`). It's undocumented and may change; the line then shows `Usage unavailable`.
- Relies on Claude.ai's stop button (`data-testid="chat-input-stop"`). If Claude.ai changes its page structure, the script may need an update.
- The context percentage relies on undocumented parts of Claude Code's page: the session data and events it fetches (`/v1/code/sessions/…`, `…/events` and `…/stream`), and the Context pop-up's `data-rail-context-pct` and `data-rail-context-summary` attributes. To see the events, the script starts as the page starts loading (`@run-at document-start`) and listens to the page's own requests; it never sends any of its own.
- Unofficial; not affiliated with Anthropic.

## Credits

Chime: "announcement sound" by freesound_community via [Pixabay](https://pixabay.com/), used under the Pixabay Content License.

## License

[MIT](LICENSE)
