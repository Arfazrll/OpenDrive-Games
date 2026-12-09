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
| Drive on a phone or tablet | Hold the up or down arrow with one thumb and a steering arrow with the other. |
| Drive to a point | Click or tap the ground. Pick another spot to change course. |
| Toggle background music | Use the music button in the upper right. Wind, water and collision sounds stay audible. |

Try lining up with the crate stack and giving yourself room to accelerate. Both the crates and the eight letters react to impact. They stay where they land until another collision moves them. Reload the page to restore the original layout.

Near the courtyard or highway, the car resumes its demo drive after about four seconds without input. Farther into the countryside, it waits where you leave it. If you enable reduced motion in your system settings before opening the game, the car waits for you to drive and collisions skip the camera shake.

## Explore the valley

Leave through the east or west side of the courtyard near the southern edge of the pavers. The two ends of the highway connect through a forest, over two river bridges and across the northern highland. Stay on the marked road for the easiest climb. Cross a bridge for a dry ride, or drive down a riverbank to ford the current. A gap in the rocks just east of the eastern bridge makes a good first ford. The wheels slow in deeper water, and you can keep accelerating to climb the opposite bank. Leave the demo running and the car will take the same circuit after its opening laps.

Beyond the circuit, hills, gravelly banks and forest clearings extend in every direction. A village lies just past the eastern highway bend, and a campfire sits southwest of the courtyard. Dirt paths connect the houses. Sheep graze beside the village and move aside as the car approaches. Birds circle above the trees, and fish dart beneath the water. The game builds terrain in 40-unit tiles around the car, keeps at most 25 loaded and recreates the same landmarks on return.

The drive starts on a clear morning. Morning, daytime, evening and night follow in order, with 32 seconds per phase while the game is visible. Headlights and lanterns brighten as the sun goes down. Independently, clear skies, rain and snow cycle in shuffled groups, with each spell lasting 20–45 seconds. The conditions appear in the upper-left corner.

Rain darkens the asphalt and increases braking distance. Snow reduces grip further, particularly when cornering. The car leans with the terrain and picks up speed downhill. Loose toys can float and drift in the river. Reduced motion keeps the lighting and road conditions while suppressing falling particles and the automatic drive.

### Soundscape

The instrumental score starts enabled. In browsers that require a gesture for audio, click, tap or press a driving key to start playback. The music button fades the score in or out. Wind follows the breeze, the river grows louder near its banks, and splashes respond to the car's speed and immersion. Crate scrapes depend on ground contact and speed, while harder impacts produce louder knocks. The game synthesizes its audio locally and pauses it when the scene is hidden.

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
| Forests, villages, wildlife and rivers | Tile generation, water rendering, animation and cleanup live in the [countryside module](components/ui/toybox-countryside.ts). |
| Music and ambient sounds | The score, environmental mix and contact sounds use the Web Audio API. [Sound module](components/ui/toybox-sound.ts) |
| How the game is embedded | The demo renders the scene and the React entry point mounts it. [Demo](demo.tsx) · [App entry](src/main.tsx) |
| Global styling | Tailwind CSS and shadcn theme tokens live in the global stylesheet. The scene keeps its canvas overlays and controls in the component. [Stylesheet](src/index.css) |
| UI component paths | The `@` alias points to the repository root. The shadcn CLI places reusable UI components in `components/ui/`. [shadcn configuration](components.json) · [Vite configuration](vite.config.ts) |

### Production build

```sh
npm run build
npm run preview
```

The build runs TypeScript checks and writes the static site to `dist/`. The preview command serves those files locally. To publish the game, deploy the contents of `dist/` to a static web host.

Run `npm test` to check the day and weather cycles, bridge crossings, road collision heights and terrain regeneration after distant travel.

### Use the component in another project

For a fresh React, TypeScript, and Tailwind project, run `npx shadcn@latest init --template vite`. In the generated project, install `three` and its type declarations.

```sh
npm install three@~0.184.0
npm install -D @types/three@~0.184.0
```

Copy `toybox-drive-world.tsx`, `toybox-landscape.ts`, `toybox-atmosphere.ts`, `toybox-countryside.ts`, and `toybox-sound.ts` together into the UI directory named by `aliases.ui` in your `components.json`. For example, if `@` resolves to `src/`, use `src/components/ui/`. Use `allowImportingTsExtensions` in your TypeScript configuration with `noEmit` when using the supplied `.ts` import. The import in the example above will then work as written. [shadcn Vite setup](https://ui.shadcn.com/docs/installation/vite) · [Tailwind Vite setup](https://tailwindcss.com/docs/installation/using-vite)

## License

Copyright © 2026 S. A. Almazril. Released under the [MIT License](LICENSE).

[react-badge]: https://img.shields.io/badge/React-19-276B82?style=flat-square&logo=react&logoColor=white
[three-badge]: https://img.shields.io/badge/Three.js-r184-654899?style=flat-square&logo=threedotjs&logoColor=white
[ts-badge]: https://img.shields.io/badge/TypeScript-5.9-28669F?style=flat-square&logo=typescript&logoColor=white
[license-badge]: https://img.shields.io/badge/License-MIT-A73D2F?style=flat-square
