# Checkers AI

Play checkers or international draughts against a built-in engine or your own AI — with compulsory captures, flying kings and the longest-capture rule enforced.

**Live:** https://jctansg.github.io/checkers-ai/

## Features
- Two game variants: standard checkers on 8×8 and international draughts on 10×10
- Full draughts rules: compulsory captures, kings that fly along the diagonal, and the longest-capture rule
- Built-in local engine as a zero-setup fallback — fully playable offline
- Optional AI opponent on any OpenAI-compatible endpoint (BYOK); every AI move is validated against the legal move list and illegal attempts are reversed and re-asked
- Undo (configurable whether it rewinds AI replies too), new game, move list and score display
- Works as a PWA — installable and cached for offline play
- Twelve languages, picked from the language selector in the topbar

## Languages

English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt — pick a language in the topbar.

## Play

- Works instantly against the built-in local engine — no setup needed
- Optional AI opponent: OpenAI-compatible endpoint in settings; every AI move is validated against the legal move list (illegal moves are reversed and the model re-asked)
- Key stays in this browser's localStorage

## Run locally

Any static server from the repo root or this folder:

```bash
python3 -m http.server 8000
# → http://localhost:8000/checkers-ai/index.html
```

## Structure

```
checkers-ai/
├── index.html … vn.html   # one page per language
├── style.css              # all styles
├── app.js                 # game engine + AI logic (ES module)
├── i18n.js                # dictionaries + t()/applyStaticI18n()
├── sw.js                  # service worker (PWA offline cache)
├── manifest.webmanifest   # PWA manifest
└── icon.svg / og-image.png
```

## License

MIT
