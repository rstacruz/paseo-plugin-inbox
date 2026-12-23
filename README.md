# Inbox Panel for Paseo

A [Paseo](https://paseo.sh) plugin that replaces the sidebar with an email-style inbox of agents: what needs you stays in the inbox, archive it when you are done, snooze or pin the rest. See [OVERVIEW.md](OVERVIEW.md) for how it behaves.

![Inbox Panel sidebar demo](demo/inbox-panel-demo.png)

*Demo UI ([`demo/inbox-panel-demo.html`](demo/inbox-panel-demo.html)) with illustrative contents.*

## Install

```bash
paseo plugin add git:rstacruz/paseo-plugin-inbox-panel
```

Then pick **Inbox Panel** under Settings → Sidebar view.

Requires Paseo 0.16.2 or later. The plugin uses only libraries Paseo provides, so there is no build step.

## Development

```bash
npm install
npm run typecheck
npm test
```

Regenerate the demo pages with `npm run demo`. Install a local checkout with `paseo plugin install <path>` and reload after edits with `paseo plugin reload paseo-inbox-panel`.

## Credits

Forked from [githubbzxs/paseo-plugin-inbox](https://github.com/githubbzxs/paseo-plugin-inbox), originally by [0xbpsyche](https://github.com/0xbpsyche). The inbox mode is modeled on t3code's inbox.

## License

MIT. See [LICENSE](LICENSE).
