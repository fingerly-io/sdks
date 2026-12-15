# fingerly

Adds the right [Fingerly](https://fingerly.io) SDK to your project.

```bash
npx fingerly
```

It looks at the current directory, names the stack it found, and asks before it installs the packages that stack needs with your own package manager. Then it points to the guide for the rest. It changes nothing else, never reads `.env` files, and sends nothing to Fingerly.

Next.js, React, Nuxt, Vue, Svelte, SvelteKit, Angular, React Native, plain JavaScript and Node.js servers are installed. For Python, Go, Java, PHP, Ruby, Rust, Swift and Flutter it names the guide to follow.

| Option | |
| --- | --- |
| `-y`, `--yes` | Install without asking |
| `--dry-run` | Show what would be installed, and stop |

Using a coding agent? `npx skills add fingerly.io` installs the Fingerly skill, or paste this:

```text
Add Fingerly to my app: https://fingerly.io/get-started.md
```
