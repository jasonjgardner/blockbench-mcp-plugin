/// <reference types="three" />
/// <reference types="blockbench-types" />

import { tools, prompts, withToolCategory } from "@/lib/factories";

// Import tool registration functions
import { registerCameraTools } from "@/server/tools/camera";
import { registerCapabilityTools } from "@/server/tools/capabilities";
import { registerAnimationTools } from "@/server/tools/animation";
import { registerCubesTools } from "@/server/tools/cubes";
import { registerCubeUvTools } from "@/server/tools/cube-uv";
import { registerDisplayTools } from "@/server/tools/display";
import { registerElementTools } from "@/server/tools/element";
import { registerImportTools } from "@/server/tools/import";
import { registerKnifeTools } from "@/server/tools/knife";
import { registerMeshTools } from "@/server/tools/mesh";
import { registerMeshInspectionTools } from "@/server/tools/mesh-inspection";
import { registerModeTools } from "@/server/tools/modes";
import { registerPaintTools } from "@/server/tools/paint";
import { registerParticleTools } from "@/server/tools/particle";
import { registerPerformanceTools } from "@/server/tools/performance";
import { registerProjectTools } from "@/server/tools/project";
import { registerTextureTools } from "@/server/tools/texture";
import { registerUITools } from "@/server/tools/ui";
import { registerUVTools } from "@/server/tools/uv";
import { registerMaterialInstanceTools } from "@/server/tools/material-instances";
import { registerArmatureTools } from "@/server/tools/armature";
import { registerHistoryTools } from "@/server/tools/history";
import { registerExportTools } from "@/server/tools/export";

// Core resource registrations
import { registerValidatorResources } from "@/server/resources/validator";

// Optional plugin integrations (tool availability is checked by native conditions)
import { registerGeckolibTools } from "@/server/tools/geckolib";
import { registerHytaleTools } from "@/server/tools/hytale";
import { registerHytaleResources } from "@/server/resources/hytale";
import { registerLegacyPrompts } from "@/server/prompts";

/**
 * Every tool module with the category its tools are listed under in the tool
 * manager. Categories come from here at runtime, so a new tool in an existing
 * module needs no entry. Entries MUST be used to prevent tree-shaking.
 */
const toolModules: ReadonlyArray<readonly [category: string, register: () => void]> = [
  ["Animation", registerAnimationTools],
  ["Armature", registerArmatureTools],
  ["Camera & Screenshots", registerCameraTools],
  ["Capabilities", registerCapabilityTools],
  ["Cubes", registerCubesTools],
  ["UV Mapping", registerCubeUvTools],
  ["Display Settings", registerDisplayTools],
  ["Elements", registerElementTools],
  ["Export", registerExportTools],
  ["History", registerHistoryTools],
  ["Import", registerImportTools],
  ["Cubes", registerKnifeTools],
  ["Material Instances", registerMaterialInstanceTools],
  ["Mesh Editing", registerMeshTools],
  ["Mesh Editing", registerMeshInspectionTools],
  ["UI Interaction", registerModeTools],
  ["Paint Tools", registerPaintTools],
  ["Particles", registerParticleTools],
  ["Performance", registerPerformanceTools],
  ["Project", registerProjectTools],
  ["Textures", registerTextureTools],
  ["UI Interaction", registerUITools],
  ["UV Mapping", registerUVTools],
  // Optional integrations always register definitions so availability can
  // follow later plugin load/unload.
  ["GeckoLib Integration", registerGeckolibTools],
  ["Hytale Integration", registerHytaleTools],
];

// Register everything immediately when this module loads
toolModules.forEach(([category, register]) => withToolCategory(category, register));
registerValidatorResources();
registerHytaleResources();
registerLegacyPrompts();

/**
 * Counts registered MCP tools. Call at runtime, after this module's
 * import-time registration has run, so optional integrations are included.
 *
 * @returns Number of tool entries in the shared registry, including disabled tools.
 */
export function getToolCount(): number {
  return Object.keys(tools).length;
}

// Re-export tools and prompts for use by other modules
export { tools, prompts };
