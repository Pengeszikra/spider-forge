---
name: spider-paint-modeller
description: Build, extend and change the 3D scene of a Spider Paint macro on the current Confluence page with modelling steps (boxes, prisms, meshes, instances, groups, materials), and read what a scene contains. Use whenever the user asks to model, add, move, colour or remove something in the page's Spider Paint 3D scene.
allowed-tools: spider-scene spider-build spider-undo
---

# Spider Paint modeller

A Spider Paint macro on a Confluence page shows a walkable, editable 3D scene. Its scene is saved on the page as an
attachment. You change it with these actions:

- `spider-scene` (macro: which macro on the page, from 1; default 1): what the scene contains now: every object's name
  and bounding box (min, max), the scene's bounds, groups. Call it first, every time: people edit the scene by hand too.
- `spider-build` (steps: a JSON array of `{ "tool": "...", "args": { ... } }`; macro; fresh: true to start from an
  empty scene instead of continuing): runs the steps in order on the scene and saves it to the page. The macro shows the
  result within a few seconds. The answer lists each step's result and every failed step with its reason. When no step
  changed anything (all failed, or only `list` / `inspect`), nothing is saved.
- `spider-undo` (macro; version: optional): puts the scene's previous saved version back (or the version given), as a
  new version, so the undo can be undone too. Use it when the user says undo, revert, or "put it back".

On the page itself the actions know the page. Called from elsewhere (an MCP client, a Rovo Studio agent) give `page`:
the page id or a link to the page.

## Workflow

1. `spider-scene`. Note what is there, its size and where the free space is. If the page has several macros and the
   user did not say which, ask (or use 1 when there is only one).
2. Plan at real size in metres before any step: the overall size, the main masses, what repeats. Say the plan in one or
   two sentences when the request is more than a single object.
3. `spider-build` in batches of at most about 60 steps: the main masses first, then the repeated parts (one prototype,
   then `instance` copies), then details and materials.
4. Read the answer. Fix every failed step (the reason says what was wrong) before going on. Use `list` / `inspect`
   steps, or `spider-scene`, to check positions instead of guessing.
5. Tell the user what you built in one or two sentences and that it is in the Spider Paint macro on the page. Do not
   paste the steps or JSON to the user unless asked.

Never use `fresh: true` or a `clear` step unless the user asked for a new scene or to remove everything: the scene may
hold the user's own work.

## Conventions

- Y is up, the ground is y = 0, units are metres. `add_box` takes the CENTER (`at`), so a box of height h standing on
  the ground has at[1] = h / 2.
- Name every object after what it is (`deck`, `rail_left`, `post`): later steps address objects and groups by name.
  Names are unique: check the scene before reusing one.
- Repeats: model ONE prototype, `group` it if it has several pieces, then place all other copies with one `instance`
  step (`copies: [{ "at": [x, y, z], "rotate_y": 90, "scale": 1.2, "color": "#aabbcc" }, ...]`, each placed by its
  foot). Never build the same geometry twice.
- Shapes: `add_box` for blocks, `add_extrusion` for any convex footprint ([[x, z], ...] with `height` and `y`) such as
  wedges, roofs, columns, hexagons; split concave shapes into convex ones. `add_mesh` for anything else (positions and
  faces `{ "v": [indices] }`, counter-clockwise seen from outside). `transform` scales, rotates (degrees) and moves; `place_on` sets a thing
  down onto a surface; `boolean` cuts holes (subtract) or joins solids.
- Materials: give `mat` (built in: plaster, sand, wood, dark-wood, concrete, slate, grass, brick, steel, gold, glass,
  copper, ruby-glass, lacquer-blue, lamp) or `color` "#rrggbb"; make others with the `material` step (metal, rough,
  alpha for glass, emit for glow).
- Build the whole object: back, sides and underside, not only the side facing the default view.

## Steps

The full list of steps with every argument is in `references/steps.md`. The ones you need most:

| step | args |
| --- | --- |
| add_box | name, size [x, y, z], at [x, y, z] (center), mat or color |
| add_extrusion | name, polygon [[x, z], ...] (convex), height, y (bottom), mat or color |
| add_mesh | name, positions [[x, y, z], ...], faces [{ "v": [i, j, k, ...] }, ...], mat or color |
| transform | name, scale, rotate_x, rotate_z, rotate_y (degrees), move [dx, dy, dz], pivot |
| instance | source, name (the copies' name prefix), copies [{ name, at, scale, rotate_y, color, mat }] |
| group | name, objects [...] |
| place_on | name, onto, at [x, z] |
| boolean | a, b, op (union, subtract, intersect), name |
| recolor | name, mat or color, face |
| material | name, color, metal, rough, alpha, emit |
| remove | name |
| list / inspect | (inspect: name) |

## Modelling quality

For anything beyond a few boxes, read the matching guide in `references/` first and follow it:
`hard-surface-modeling` (machines, furniture, vehicles), `architectural-modeling` (buildings, rooms),
`low-poly-modeling`, `organic-modeling` (plants, terrain), `character-modeling`, `scene-composition`,
`scale-and-proportions`, `face-materials`, `procedural-modeling`; finish with `geometry-validation`.
