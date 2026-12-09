# OpenDrive Games

[![React 19][react-badge]](package.json)
[![Three.js r184][three-badge]](package-lock.json)
[![TypeScript 5.9][ts-badge]](tsconfig.json)
[![MIT license][license-badge]](LICENSE)

**Toybox Drive World** is a full-screen browser game set in a miniature red-paved yard. Steer the yellow toy car through the freestanding letters of **arfazrll**. A gentle nudge can tip a letter over. A faster hit sets off a cartoon fireball, scatters nearby toys, and leaves a scorch mark on the ground.

[Play locally](#play-locally) · [Controls](#controls) · [Explore the valley](#explore-the-valley) · [Embed the scene](#embed-the-scene) · [Project guide](#project-guide)

![A yellow toy car faces eight freestanding letters spelling arfazrll, with wooden crates on either side of the red courtyard.](.github/media/toybox-drive-world.jpg)

## Play locally

Use Node.js 22.12 or later, npm, and a browser with WebGL 2 enabled. From the repository root, run

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The car starts circling the yard on its own. Press <kbd>Tab</kbd> to focus the scene and take the wheel, or tap a spot on the ground to drive there.

## Controls

| Action | Input |
| --- | --- |
| Accelerate | Hold <kbd>W</kbd> or <kbd>Up</kbd> |
| Brake, then reverse | Hold <kbd>S</kbd> or <kbd>Down</kbd> while driving forward |
| Steer | Press <kbd>A</kbd> / <kbd>D</kbd> or <kbd>Left</kbd> / <kbd>Right</kbd> while moving |
| Drive to a point | Click or tap the ground. Pick another spot to change course. |

Try lining up with the crate stack and giving yourself room to accelerate. Both the crates and the eight letters react to impact. They stay where they land until another collision moves them. Reload the page to restore the original layout.

After about four seconds without driving input, the car resumes its demo loop. If you enable reduced motion in your system settings before opening the game, the car waits for you to drive and collisions skip the camera shake.

## Explore the valley

Leave through the east or west side of the courtyard near the southern edge of the pavers. The two ends of the highway connect through a forest, over two river bridges and across the northern highland. Stay on the marked road for the easiest climb. Off-road grass slows the car, and the river is crossable by car at the bridges. Leave the demo running and the car will take the same circuit after its opening laps.

The drive starts on a clear morning. Morning, daytime, evening and night follow in order, with 32 seconds per phase while the game is visible. Headlights and lanterns brighten as the sun goes down. Independently, clear skies, rain and snow cycle in shuffled groups, with each spell lasting 20–45 seconds. The conditions appear in the upper-left corner.

Rain darkens the asphalt and increases braking distance. Snow reduces grip further, particularly when cornering. The car leans with the terrain and picks up speed downhill. Loose toys can float and drift in the river. Reduced motion keeps the lighting and road conditions while suppressing falling particles and the automatic drive.

## Embed the scene

Import the same component that powers the full-screen game. It fills the viewport by default. Give it a height to fit it inside another page.

```tsx
import { ToyboxDriveWorld } from "@/components/ui/toybox-drive-world"

export default function Playground() {
  return <ToyboxDriveWorld height="min(70dvh, 640px)" />
}
```

| Prop | Type | Default | Purpose |
| --- | --- | --- | --- |
| `height` | `number \| string` | `"100dvh"` | Frame height in pixels or a CSS length |
| `className` | `string` | None | Adds classes to the outer frame |

## Project guide

| To change | Where to look |
| --- | --- |
| The 3D word, car, or collisions | `WORD` sets the lettering, `TB_CAR` controls handling, and `TB` configures the fixed 120 Hz physics step. [Scene component](components/ui/toybox-drive-world.tsx) |
| The road, bridges, or hills | The highway and both bridges use the same surface heights for drawing and vehicle contact. [Landscape](components/ui/toybox-landscape.ts) |
| The weather or daylight cycle | The weather scheduler controls rain, snowfall, and traction. The daylight cycle controls sky color and lighting. [Atmosphere](components/ui/toybox-atmosphere.ts) |
| How the game is embedded | The demo renders the scene and the React entry point mounts it. [Demo](demo.tsx) · [App entry](src/main.tsx) |
| Global styling | Tailwind CSS and shadcn theme tokens live in the global stylesheet. The scene keeps its canvas overlays and controls in the component. [Stylesheet](src/index.css) |
| UI component paths | The `@` alias points to the repository root. The shadcn CLI places reusable UI components in `components/ui/`. [shadcn configuration](components.json) · [Vite configuration](vite.config.ts) |

### Production build

```sh
npm run build
npm run preview
```

The build runs TypeScript checks and writes the static site to `dist/`. The preview command serves those files locally. To publish the game, deploy the contents of `dist/` to a static web host.

Run `npm test` to check the day and weather cycles, bridge crossings, and the alignment of the road mesh with its collision surface.

### Use the component in another project

For a fresh React, TypeScript, and Tailwind project, run `npx shadcn@latest init --template vite`. In the generated project, install `three` and its type declarations.

```sh
npm install three@~0.184.0
npm install -D @types/three@~0.184.0
```

Copy `toybox-drive-world.tsx`, `toybox-landscape.ts`, and `toybox-atmosphere.ts` together into the UI directory named by `aliases.ui` in your `components.json`. For example, if `@` resolves to `src/`, use `src/components/ui/`. The import in the example above will then work as written. [shadcn Vite setup](https://ui.shadcn.com/docs/installation/vite) · [Tailwind Vite setup](https://tailwindcss.com/docs/installation/using-vite)

## License

Copyright © 2026 S. A. Almazril. Released under the [MIT License](LICENSE).

[react-badge]: https://img.shields.io/badge/React-19-276B82?style=flat-square&logo=react&logoColor=white
[three-badge]: https://img.shields.io/badge/Three.js-r184-654899?style=flat-square&logo=threedotjs&logoColor=white
[ts-badge]: https://img.shields.io/badge/TypeScript-5.9-28669F?style=flat-square&logo=typescript&logoColor=white
[license-badge]: https://img.shields.io/badge/License-MIT-A73D2F?style=flat-square
