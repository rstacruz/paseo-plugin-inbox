# Inbox for Paseo

A [Paseo](https://paseo.sh) plugin that replaces the sidebar with an email-style inbox of agents: what needs you stays in the inbox, archive it when you are done, snooze or pin the rest. See [OVERVIEW.md](OVERVIEW.md) for how it behaves.

![Inbox sidebar demo](demo/inbox-demo.png)

*Demo UI ([`demo/inbox-demo.html`](demo/inbox-demo.html)) with illustrative contents.*

## Install

```bash
paseo plugin add git:rstacruz/paseo-plugin-inbox
```

Then pick **Inbox** under Settings → Sidebar view.

Requires Paseo 0.16.2 or later. The plugin uses only libraries Paseo provides, so there is no build step.

## Development

```bash
npm install
npm run typecheck
npm test
```

Regenerate the demo pages with `npm run demo`. Install a local checkout with `paseo plugin install <path>` and reload after edits with `paseo plugin reload paseo-inbox`.

## Credits

Forked from [githubbzxs/paseo-plugin-inbox](https://github.com/githubbzxs/paseo-plugin-inbox), originally by [0xbpsyche](https://github.com/0xbpsyche). The inbox mode is modeled on t3code's inbox.

## License

MIT. See [LICENSE](LICENSE).
