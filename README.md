# chaos·text

Type up to 100 characters (or leave the box empty to use your browser's date and time) and watch them peel off the letters and pour into a strange attractor or a fractal. Tap or click anywhere to add chaos.

**Live:** https://eiroacigarman.github.io/chaos-text/

## Shapes

| Shape | Kind |
|---|---|
| Lorenz | chaotic flow |
| Rössler | chaotic flow |
| Halvorsen | chaotic flow |
| Chua multi-scroll (2–5 scrolls) | chaotic flow, sine nonlinearity |
| Sierpinski tetrahedron | iterated function system |
| Barnsley fern | iterated function system |
| Dragon curve | iterated function system |

## What a tap does

- Scatters nearby particles. On a flow, it also kicks their real state, so the attractor has to pull them back.
- Nudges the system's parameters a little (shown in orange in the ∑ panel).
- Spawns a faint twin of the touched particles, offset by about 0.0001, and lets you watch it split away: the butterfly effect.

## Controls

- Drag to rotate, pinch or scroll to zoom.
- **Tour** (on by default) changes shape every 60 seconds. Picking a shape turns it off; the Tour button turns it back on from the current shape.
- Every 5 minutes the particles return to the text for 20 seconds, then go back to the tour or the shape you picked. An empty text box shows a fresh date and time each time.
- **Reform** pulls the particles back into your text and restarts the 5-minute clock.
- ◐ cycles through 3 palettes; colour follows particle speed.
- Links: `?t=your+text` sets the text, `?shape=lorenz|rossler|halvorsen|chua|sierpinski|fern|dragon` opens a shape, `?eq` opens the equations panel.

## Develop

```sh
bun install
bun run dev      # local dev server
bun test         # numerical checks on every shape
bun run build    # production build into dist/
```

Pushing to `main` runs the tests, builds, and deploys to GitHub Pages through `.github/workflows/deploy.yml`.

Built with TypeScript, three.js and Vite.
