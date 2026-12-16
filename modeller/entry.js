// The headless modeller of Spider Paint (its MCP server's scene: the build_model steps), for the Rovo actions.
// Bundled by scripts/build.mjs into src/modeller.js, so the Forge function needs no file access.
import { createScene } from 'spider-paint/mcp/scene.js';
import { setCharacterLibrary } from 'spider-paint/mcp/characters.js';
import library from 'spider-paint/src/modular-characters/library.json';
import cast from 'spider-paint/src/modular-characters/cast.json';

setCharacterLibrary(library, cast);

// the steps a build may run (as Spider Paint's public build_model: no file, no live viewer)
export const MODEL_TOOLS = ['add_box', 'add_extrusion', 'add_mesh', 'add_character', 'sketch', 'vv_fill', 'transform', 'instance', 'place_on', 'sense', 'sensing', 'group', 'ungroup', 'connect', 'disconnect', 'joints', 'move_joint', 'get_mesh', 'extrude_face', 'move_vertices', 'boolean', 'recolor', 'material', 'remove', 'clear', 'list', 'inspect', 'pick'];

export { createScene };
