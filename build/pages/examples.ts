import type { Pose } from "./viewport";

export interface Run {
  /** Optional model/version when the file only identifies the MCP client. */
  label?: string;
  file: string;
}

export interface Example {
  id: string;
  name: string;
  subject: string;
  description: string;
  pose?: Pose;
  comparison?: {
    prompt: string;
    runs?: [Run, Run];
  };
}

// A fresh brief for future runs. Finishes in the gallery never change the brief.
function prompt(subject: string): string {
  return [
    "Use Blockbench MCP to create a new Generic Model project. " + subject,
    "Use Y up. Work at a maximum length of 16 Blockbench units. Use orange enamel, charcoal rubber, ivory details and brushed metal. Give the model a distinct silhouette and finish all sides. Do not include a background, pedestal, logos or external assets.",
    "Use editable cubes and meshes with named groups and at most 256 elements. Apply UVs and embed the PNG textures. Check the model from front, side and back for gaps or overlapping faces. Save one uncompressed .bbmodel with the AI disclosure intact. Return the file.",
  ].join("\n\n");
}

export const examples: Example[] = [
  {
    id: "camera",
    name: "M-35",
    subject: "Camera",
    description: "A 35 mm camera with a ribbed grip, a metal lens barrel and twin winding dials.",
    comparison: {
      prompt: prompt("Model a compact 35 mm rangefinder camera facing +Z. Include a stepped lens barrel with a dark glass element, a ribbed grip, viewfinder, flash, shutter button, two knurled dials and a rear film door."),
    },
  },
  {
    id: "radio",
    name: "AM-72",
    subject: "Radio",
    description: "A portable shortwave radio with a slatted grille, a tuning scale and a folding handle.",
    comparison: {
      prompt: prompt("Model a portable 1970s shortwave radio facing +Z. Include a large round speaker with a horizontal grille, a tuning scale with a red needle, two metal knobs, a row of preset keys, a carry handle and a rear battery door."),
    },
  },
  {
    id: "racer",
    name: "GP-7",
    subject: "Racer",
    pose: { yaw: -.66, pitch: .47, scale: 1 },
    description: "An open-wheel Grand Prix car with a tapered nose, exposed exhaust and spoked wheels.",
    comparison: {
      prompt: prompt("Model a mid-century open-wheel Grand Prix car pointing toward -X. Include a tapered nose, front grille, exposed suspension, four spoked wheels with black tires, an open cockpit, a side exhaust, an ivory racing stripe and a number 7 roundel."),
    },
  },
];
