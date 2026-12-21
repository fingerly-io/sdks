# fingerly

Adds the right [Fingerly](https://fingerly.io) SDK to your project.

```bash
npx fingerly
```

It looks at the current directory, names the stack it found, and asks before it installs the packages that stack needs with your own package manager. Then it helps with the rest: a prompt for your coding agent, or the guide for your framework. It changes nothing else in your project, never reads `.env` files, and sends nothing about it anywhere. In an Android project it looks up the newest SDK version.

Next.js, React, Nuxt, Vue, Svelte, SvelteKit, Angular, React Native, Expo, Flutter, plain JavaScript and Node.js servers are installed. For native Android and iOS apps it shows the lines to add, and for Python, Go, Java, .NET, PHP, Ruby and Rust the guide to follow.

| Option | |
| --- | --- |
| `-y`, `--yes` | Install without asking |
| `--dry-run` | Show what would be installed, and stop |
| `-v`, `--version` | Print the version |
| `-h`, `--help` | Print the help |

Using a coding agent? `npx skills add fingerly.io` installs the Fingerly skill, or paste this:

```text
Add Fingerly to my app: https://fingerly.io/get-started.md
```
