# fold-work

A Claude Code mod that keeps the transcript clean. While Claude works, you see every step as usual. When the turn ends, its tool calls, their output and the text between them fold into one dim line above the final answer:

```
Ход работы · 5 действий ▸
```

Click it to unfold the whole turn; click again to fold it back.

Мод для Claude Code. Пока Claude работает, видно все как обычно. Когда ответ закончен, команды, их вывод и промежуточный текст сворачиваются в одну строку над финальным ответом. Клик раскрывает обратно.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install fold-work --marketplace Tylerye/claude-fold-work
```

Answer `y` to add the marketplace, then pick a scope (user scope makes it work in every session, the desktop app's Code tab included).

From a shell:

```
claude plugin install fold-work --marketplace Tylerye/claude-fold-work
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Tylerye/claude-fold-work`, then Add plugin.

## What stays visible

- the task list (`update_plan`) and the wrap-up card
- `AskUserQuestion`, `SendUserFile`, `Artifact`
- subagent turns, and anything in the ctrl+o / verbose transcript

## Known limits

- Summary rows (`Ran 2 commands ›`) are folded too. A summary that also holds a call from the list above stays visible.
- Paraphrases of intermediate text are matched by message id while the turn runs. After an app restart or a mod reload some of them may show again in earlier turns.
- **Spacing.** The desktop app keeps its own margin around every transcript row, so hidden rows leave a small gap under the fold line.
- Thinking rows that the surface draws without a render hook are not folded.
- Turns from before the mod loaded, or before a `--resume`, are not folded.

## License

MIT
