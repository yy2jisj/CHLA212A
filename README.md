# CHLA212A

**The Artificial Mind** is a browser presentation on AI, understanding, self-awareness, and the soul. Open `index.html` directly to view the presentation offline.

## Ask the philosophers

1. In this directory, create `.env` from `.env.example` if it is missing. Open `.env` and paste your [OpenAI API key](https://platform.openai.com/api-keys) after `OPENAI_API_KEY=`. Git ignores `.env`. The server picks up changes to this file on the next question.
2. With Node.js 22 or newer installed, open PowerShell in this directory and run `./start-presentation.ps1` or `node server.mjs`. A key already set in `OPENAI_API_KEY` takes precedence over `.env`.
3. Leave the server running and open the URL printed in PowerShell. The default is [Ask the philosophers](http://127.0.0.1:8787/#philosophers). If a preview already uses that address, the live server prints a different local URL.
4. Enter a question to reveal one speech bubble per philosopher. The four illustrated portraits are imagined likenesses, and the answers are modern interpretations of the thinkers’ views.

Each question makes one OpenAI Responses API request. The server sends `philosopher-prompt.txt` as its instructions and the audience’s question as separate input. It displays one or two short sentences per thinker and shows an error if generation fails. The default model is `gpt-5-mini`. Questions require internet access and use your project’s API quota.

The server listens only on this computer. Stop it with `Ctrl+C` after presenting. Run `node server.mjs` with no key to preview the chapter.
