# prompt-bar

A single bar above the Claude Code prompt box with three parts:

- **Usage meter**: how full the chat's context window is, plus your 5-hour and 7-day (weekly) usage limits, turning yellow at 70% and red at 90%.
- **Prompt cache**: how long the prompt cache stays warm after your last prompt ("cache warm 53m"). Once it goes cold, the next prompt has to re-read the whole chat, which is slower and uses more of your limits.
- **Master prompt**: press it with a draft in the box and it rewrites your prompt to be more ambitious and specific (real goal, context first, definition of done, how to verify). Press **Undo** to get your draft back.

Switch parts on or off with `/prompt-bar master`, `/prompt-bar usage` or `/prompt-bar cache`.

The same numbers also show in the status line, and `/prompt-bar` prints them in any app. If your app shows no Master prompt button, type `/prompt-bar rewrite <your draft>`: it fills the prompt box, or prints the rewritten prompt to copy where the app has no box a mod can reach.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install prompt-bar --marketplace maverickd10/prompt-bar
```

Answer `y` to add the marketplace, then pick the user scope so it loads in every session.

From a shell:

```
claude plugin install prompt-bar --marketplace maverickd10/prompt-bar
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `maverickd10/prompt-bar`, then Add plugin.
