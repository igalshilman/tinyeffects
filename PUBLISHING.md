# Publishing

Quick checklist for publishing to npm. The toolchain is already set up;
this file just lists the manual steps before the first publish.

## Before publishing

1. **Pick a package name.** `effects` is almost certainly taken on npm. Check:
   ```sh
   npm view effects
   ```
   Pick a free name or use a scope (e.g. `@yourname/effects`). Update `name`
   in `package.json`.

2. **Fill in the TODOs in `package.json`:**
   - `author` — your name / handle
   - `repository.url` — git URL of the source repo
   - `bugs.url` — issues URL
   - `homepage` — readme URL

3. **Verify metadata.** Confirm `version` (`0.1.0` is fine for a first release),
   `description`, and `keywords` are what you want.

4. **Optional: update LICENSE.** The current LICENSE says
   "Copyright (c) 2026 the effects contributors". Personalize if desired.

## Publishing

```sh
# Lint, typecheck, test, build (this runs automatically via prepublishOnly):
npm run check
npm test
npm run build

# Preview what will be in the tarball:
npm pack --dry-run

# Actually publish (will run prepublishOnly first):
npm publish
```

For scoped packages, the first publish also needs `--access public`:

```sh
npm publish --access public
```

## After publishing

- Tag the commit: `git tag v0.1.0 && git push --tags`
- Bump `version` for the next release. Semver: patch for bug fixes,
  minor for backward-compatible additions, major for breaking changes.

## Verifying the published package

```sh
# Install fresh in an empty directory:
mkdir /tmp/verify && cd /tmp/verify
npm init -y
npm install <your-package-name>

# Run a smoke test:
cat > smoke.ts <<'EOF'
import { effect, handlers, run } from "<your-package-name>";

const Greet = effect<{ name: string }, string>();
const r = await run(
  function* () {
    return yield* Greet({ name: "world" });
  },
  handlers({ Greet }, {
    Greet: ({ name }, resume) => resume(`hello, ${name}`),
  }),
);
console.log(r);
EOF
npx tsx smoke.ts
# Expected: hello, world
```
